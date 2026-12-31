package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"sync/atomic"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
	"github.com/liaozzzzzz/necto/core/transfer"
)

type lanTransfer struct {
	client    lanFileClient
	cancelled atomic.Bool
}

type lanFileClient interface {
	SendEnvelope([]byte) error
	SendChunkFrame([]byte) error
	ReadMessage() (frame.Message, error)
	SetReadDeadline(time.Time) error
	Close() error
}

// LanPeerCapabilities is the capability set advertised when dialling a paired
// LAN peer directly. Every direct dialer (envelopes, file drops) must present
// the same set so the peer's negotiation does not depend on which path
// connected first.
const LanPeerCapabilities = uint64(protocol.CapText | protocol.CapFileDrop | protocol.CapManifest |
	protocol.CapLazyFile | protocol.CapNotify | protocol.CapContentPolicy)

// dialLANFileClient is replaceable in tests. It performs the same pinned QUIC
// handshake as a normal member connection, but the endpoint is a LAN peer.
type lanFileDialer func(ctx context.Context, id *identity.Identity, peer localstore.Peer, endpoint string) (lanFileClient, error)

var dialLANFileClient lanFileDialer = func(ctx context.Context, id *identity.Identity, peer localstore.Peer, endpoint string) (lanFileClient, error) {
	return quictransport.Dial(ctx, "quic://"+endpoint, quictransport.ClientConfig{
		Identity: id,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, peer.DeviceID) {
				return ed25519.PublicKey(append([]byte(nil), peer.IDPub...)), nil
			}
			return nil, errors.New("service: unexpected LAN file peer identity")
		},
		ExpectedServerID: append([]byte(nil), peer.DeviceID...),
		Capabilities:     LanPeerCapabilities,
		HandshakeTimeout: 2 * time.Second,
	})
}

// SendFileToLAN sends one file directly to a discovered LAN peer (no NAS in
// the path). It sends the FileOffer, waits for FileAccept, pushes the already
// prepared chunks over the direct QUIC connection, and waits for FileDone.
// It deliberately does not change the hub outbox/deliveries ledger; this is an
// explicit LAN fallback path rather than a replacement hub queue entry.
func (s *Service) SendFileToLAN(ctx context.Context, path string, peerID []byte, endpoint string) (transferID []byte, retErr error) {
	if endpoint == "" {
		return nil, fmt.Errorf("%w: LAN peer id and endpoint are required", ErrInvalidConfig)
	}
	if err := s.refreshGroups(ctx); err != nil {
		return nil, err
	}
	gc := s.groupForPeer(peerID, true, false)
	if gc == nil {
		return nil, errors.New("service: LAN peer shares no active group")
	}
	return s.sendFileToPeer(ctx, path, peerID, gc, endpoint, dialLANFileClient)
}

// SendFileToRelay sends a file over an authenticated NAS relay circuit. The
// protocol/ledger semantics match SendFileToLAN: it is a transient direct-peer
// fallback and does not create or mutate hub outbox/deliveries rows.
func (s *Service) SendFileToRelay(ctx context.Context, path string, peerID []byte) (transferID []byte, retErr error) {
	if s.hub.QUICURL == "" {
		return nil, errors.New("service: hub QUIC endpoint is required for relay")
	}
	if err := s.refreshGroups(ctx); err != nil {
		return nil, err
	}
	gc := s.groupForPeer(peerID, false, true)
	if gc == nil || gc.Kind != localstore.GroupShared {
		return nil, errors.New("service: relay requires a shared group")
	}
	return s.sendFileToPeer(ctx, path, peerID, gc, "", func(ctx context.Context, _ *identity.Identity, peer localstore.Peer, _ string) (lanFileClient, error) {
		return s.DialRelayPeer(ctx, peer.DeviceID)
	})
}

func (s *Service) sendFileToPeer(ctx context.Context, path string, peerID []byte, gc *GroupContext, endpoint string, dial lanFileDialer) (transferID []byte, retErr error) {
	if s.chunks == nil {
		return nil, fmt.Errorf("%w: chunk store is not configured", ErrInvalidConfig)
	}
	if len(peerID) != ids.DeviceIDSize || dial == nil {
		return nil, fmt.Errorf("%w: peer id and dialer are required", ErrInvalidConfig)
	}
	peer, err := s.store.GetPeer(ctx, peerID)
	if err != nil {
		return nil, fmt.Errorf("service: load LAN peer: %w", err)
	}
	if peer.State != localstore.PeerActive {
		return nil, errors.New("service: LAN peer is not active")
	}
	epoch, key, err := s.keyForGroupSend(gc)
	if err != nil {
		return nil, err
	}
	defer corecrypto.Wipe(key)
	prepared, err := transfer.PrepareFile(ctx, path, transfer.DropOptions{
		GroupKey: key, Name: filepath.Base(path), Epoch: epoch,
		CreatedAtMs: s.now().UnixMilli(), KeepSeed: true,
	}, s.chunks)
	if err != nil {
		return nil, err
	}
	if len(prepared.Offer.OriginID) == 0 {
		originID, idErr := ids.RandomID(ids.GroupIDSize)
		if idErr != nil {
			return nil, idErr
		}
		prepared.Offer.OriginID = originID
	}
	prepared.Offer.ContentID = append([]byte(nil), prepared.BlobID...)
	offerBody, err := prepared.Offer.Encode()
	if err != nil {
		return nil, err
	}
	storedOffer, err := persistedOfferBody(prepared.Offer)
	if err != nil {
		return nil, err
	}
	nowMs := s.now().UnixMilli()
	record := localstore.Transfer{
		TransferID: append([]byte(nil), prepared.Offer.TransferID...), Direction: localstore.TransferOut,
		State: localstore.TransferActive, Name: prepared.Offer.Name, Size: prepared.Offer.Size,
		Mime: prepared.Offer.Mime, BlobID: append([]byte(nil), prepared.BlobID...),
		ManifestDigest: append([]byte(nil), prepared.Offer.ManifestDigest...),
		Manifest:       append([]byte(nil), prepared.ManifestBytes...), Offer: storedOffer,
		CreatedAtMs: nowMs, UpdatedAtMs: nowMs, UploadPolicy: "lazy",
		GroupID: append([]byte(nil), gc.ID...), OriginDevice: append([]byte(nil), s.identity.DeviceID...),
		OriginID: append([]byte(nil), prepared.Offer.OriginID...),
	}
	if len(prepared.Offer.FileKey) > 0 {
		if err := s.rememberFileKey(ctx, record.TransferID, prepared.Offer.FileKey); err != nil {
			return nil, fmt.Errorf("service: persist LAN file key: %w", err)
		}
	}
	chunkRefs := make([]localstore.ChunkRef, 0, len(prepared.Manifest.Chunks))
	for _, ref := range prepared.Manifest.Chunks {
		chunkRefs = append(chunkRefs, localstore.ChunkRef{
			TransferID: record.TransferID, ChunkID: append([]byte(nil), ref.ChunkID...),
			SizeBytes:   int64(ref.Len) + corecrypto.TagSize,
			CreatedAtMs: nowMs, LastProgressAtMs: nowMs,
		})
	}
	if err := s.store.AddChunkRefs(ctx, chunkRefs); err != nil {
		return nil, fmt.Errorf("service: persist LAN chunk refs: %w", err)
	}
	if err := s.saveTransfer(ctx, record); err != nil {
		return nil, fmt.Errorf("service: persist LAN transfer: %w", err)
	}
	if err := s.recordFileItem(ctx, gc.ID, prepared.Offer.OriginID, record.BlobID, record.TransferID); err != nil {
		return nil, fmt.Errorf("service: record LAN file item: %w", err)
	}
	keyID := hex.EncodeToString(record.TransferID)
	activeLAN := &lanTransfer{}
	s.filesMu.Lock()
	if s.lanTransfers == nil {
		s.lanTransfers = make(map[string]*lanTransfer)
	}
	s.lanTransfers[keyID] = activeLAN
	s.filesMu.Unlock()
	defer func() {
		s.filesMu.Lock()
		if s.lanTransfers[keyID] == activeLAN {
			delete(s.lanTransfers, keyID)
		}
		s.filesMu.Unlock()
	}()
	persisted := true
	defer func() {
		if !persisted || retErr == nil {
			return
		}
		if activeLAN.cancelled.Load() {
			record.State = localstore.TransferCancelled
			record.Error = transfer.CancelCancelled.String()
		} else {
			record.State = localstore.TransferFailed
			record.Error = retErr.Error()
		}
		record.UpdatedAtMs = s.now().UnixMilli()
		_ = s.saveTransfer(context.Background(), record)
	}()
	client, err := dial(ctx, s.identity, peer, endpoint)
	if err != nil {
		return nil, fmt.Errorf("service: dial LAN file peer: %w", err)
	}
	s.filesMu.Lock()
	activeLAN.client = client
	cancelled := activeLAN.cancelled.Load()
	s.filesMu.Unlock()
	if cancelled {
		_ = client.Close()
		return nil, errors.New("service: LAN file cancelled")
	}
	defer func() { _ = client.Close() }()
	if err := s.lanSendFileEnvelope(ctx, client, peer, gc.ID, epoch, key, protocol.MsgFileOffer, offerBody, prepared.Offer.TransferID); err != nil {
		return nil, err
	}
	accept, err := s.lanWaitFileAccept(ctx, client, peer, key, prepared.Offer.TransferID)
	if err != nil {
		return nil, err
	}
	if accept.NeedManifest {
		follow, err := prepared.ManifestOffer()
		if err != nil {
			return nil, err
		}
		followBody, err := follow.Encode()
		if err != nil {
			return nil, err
		}
		if err := s.lanSendFileEnvelope(ctx, client, peer, gc.ID, epoch, key, protocol.MsgFileOffer, followBody, follow.TransferID); err != nil {
			return nil, err
		}
		accept, err = s.lanWaitFileAccept(ctx, client, peer, key, follow.TransferID)
		if err != nil {
			return nil, err
		}
		if accept.NeedManifest {
			return nil, errors.New("service: LAN peer requested the manifest twice")
		}
	}
	if !accept.Accept {
		reason := "rejected"
		if accept.Reason != nil && *accept.Reason != "" {
			reason = *accept.Reason
		}
		return nil, fmt.Errorf("service: LAN file offer rejected: %s", reason)
	}
	record.AcceptedAtMs = s.now().UnixMilli()
	record.UpdatedAtMs = record.AcceptedAtMs
	if err := s.saveTransfer(ctx, record); err != nil {
		return nil, fmt.Errorf("service: persist LAN acceptance: %w", err)
	}
	// FileAccept.have is the receiver's durable prefix. A reconnect or a
	// re-offer may arrive after some chunks were already verified; do not send
	// (or account for) those again.
	have := make(map[string]bool, len(accept.Have))
	for _, chunkID := range accept.Have {
		have[string(chunkID)] = true
	}
	for i, ref := range prepared.Manifest.Chunks {
		if have[string(ref.ChunkID)] {
			record.BytesDone += int64(ref.PlainLen)
			continue
		}
		chunk, err := s.chunks.Get(ref.ChunkID)
		if err != nil {
			return nil, fmt.Errorf("service: read chunk %d for LAN upload: %w", i, err)
		}
		cf := transfer.ChunkFrame{
			TransferID: append([]byte(nil), prepared.Offer.TransferID...), Index: uint32(i),
			Offset: ref.Offset, ChunkLen: uint32(len(chunk)), Chunk: chunk,
		}
		body, err := cf.Encode()
		if err != nil {
			return nil, err
		}
		if err := client.SendChunkFrame(body); err != nil {
			return nil, fmt.Errorf("service: send LAN chunk %d: %w", i, err)
		}
		record.BytesDone += int64(ref.PlainLen)
		record.UpdatedAtMs = s.now().UnixMilli()
		changed, err := s.store.UpdateTransferProgress(ctx, record.TransferID, record.BytesDone, record.UpdatedAtMs)
		if err != nil {
			return nil, fmt.Errorf("service: persist LAN chunk progress: %w", err)
		}
		if changed && s.onTransferChanged != nil {
			s.onTransferChanged()
		}
	}
	done, err := s.lanWaitFileDone(ctx, client, peer, key, prepared.Offer.TransferID)
	if err != nil {
		return nil, err
	}
	if !done.OK {
		return nil, fmt.Errorf("service: LAN file transfer failed%s", optionalReason(done.Reason))
	}
	record.State = localstore.TransferDone
	record.BlobID = append([]byte(nil), done.BlobID...)
	record.BytesDone = int64(record.Size)
	record.Error = ""
	record.UpdatedAtMs = s.now().UnixMilli()
	if err := s.saveTransfer(ctx, record); err != nil {
		return nil, fmt.Errorf("service: persist completed LAN transfer: %w", err)
	}
	return append([]byte(nil), prepared.Offer.TransferID...), nil
}

func optionalReason(reason *string) string {
	if reason == nil || *reason == "" {
		return ""
	}
	return ": " + *reason
}

func lanDeadline(ctx context.Context) time.Time {
	if deadline, ok := ctx.Deadline(); ok {
		return deadline
	}
	return time.Now().Add(30 * time.Second)
}

func (s *Service) lanSendFileEnvelope(ctx context.Context, client lanFileClient, peer localstore.Peer, groupID []byte, epoch uint32, key []byte, typ protocol.MessageType, body, threadID []byte) error {
	gc, ok := s.groupContext(groupID)
	if !ok {
		return fmt.Errorf("service: unknown group %x", groupID)
	}
	env, err := s.sealForGroup(gc, groupSealSpec{
		Epoch: epoch, Key: key, TTLMs: uint64(clipDeliveryTTLMs),
		Recipients: [][]byte{append([]byte(nil), peer.DeviceID...)},
		BodyType:   typ, ThreadID: threadID, Body: body,
	})
	if err != nil {
		return err
	}
	payload, err := env.Encode()
	if err != nil {
		return err
	}
	if err := client.SendEnvelope(payload); err != nil {
		return fmt.Errorf("service: send LAN %s: %w", typ, err)
	}
	return nil
}

func (s *Service) lanWaitFileAccept(ctx context.Context, client lanFileClient, peer localstore.Peer, key []byte, transferID []byte) (transfer.FileAccept, error) {
	var out transfer.FileAccept
	deadline := lanDeadline(ctx)
	for {
		if err := client.SetReadDeadline(deadline); err != nil {
			return out, err
		}
		message, err := client.ReadMessage()
		if err != nil {
			return out, fmt.Errorf("service: wait for LAN FileAccept: %w", err)
		}
		switch message.Kind {
		case frame.SealedControl:
			control, err := frame.DecodeControl(message.Payload)
			if err == nil && control.Type == protocol.MsgEnvelopeReject {
				reason, _ := codec.GetText(control.Msg, 3)
				return out, fmt.Errorf("service: LAN file envelope rejected: %s", reason)
			}
		case frame.SealedEnvelope:
			env, err := envelope.Decode(message.Payload)
			if err != nil || !bytes.Equal(env.Sender, peer.DeviceID) {
				continue
			}
			body, err := env.Open(key, ed25519.PublicKey(peer.IDPub))
			if err != nil {
				continue
			}
			switch env.BodyType {
			case protocol.MsgFileAccept:
				accept, err := transfer.DecodeFileAccept(body.MsgBytes)
				if err != nil || !bytes.Equal(accept.TransferID, transferID) {
					continue
				}
				return accept, nil
			case protocol.MsgFileCancel:
				cancel, err := transfer.DecodeFileCancel(body.MsgBytes)
				if err == nil && bytes.Equal(cancel.TransferID, transferID) {
					return out, &lanFileCancelError{Reason: cancel.Reason}
				}
			}
		}
	}
}

func (s *Service) lanWaitFileDone(ctx context.Context, client lanFileClient, peer localstore.Peer, key []byte, transferID []byte) (transfer.FileDone, error) {
	var out transfer.FileDone
	deadline := lanDeadline(ctx)
	for {
		if err := client.SetReadDeadline(deadline); err != nil {
			return out, err
		}
		message, err := client.ReadMessage()
		if err != nil {
			return out, fmt.Errorf("service: wait for LAN FileDone: %w", err)
		}
		if message.Kind != frame.SealedEnvelope {
			continue
		}
		env, err := envelope.Decode(message.Payload)
		if err != nil || !bytes.Equal(env.Sender, peer.DeviceID) {
			continue
		}
		body, err := env.Open(key, ed25519.PublicKey(peer.IDPub))
		if err != nil {
			continue
		}
		switch env.BodyType {
		case protocol.MsgFileDone:
			done, err := transfer.DecodeFileDone(body.MsgBytes)
			if err != nil || !bytes.Equal(done.TransferID, transferID) {
				continue
			}
			return done, nil
		case protocol.MsgFileCancel:
			cancel, err := transfer.DecodeFileCancel(body.MsgBytes)
			if err == nil && bytes.Equal(cancel.TransferID, transferID) {
				return out, &lanFileCancelError{Reason: cancel.Reason}
			}
		}
	}
}

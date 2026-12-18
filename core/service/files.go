package service

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"fmt"
	"path/filepath"

	"github.com/liaozzzzzz/necto/core/codec"
	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

type outgoingFile struct {
	prepared transfer.PreparedDrop
	// accepted is informational only for eager drops: chunks are uploaded to
	// the hub before the offer, so FileAccept does not trigger chunk streaming.
	accepted bool
}

type incomingFile struct {
	receiver   *transfer.Receiver
	sender     []byte
	transferID []byte
}

func (s *Service) filesEnabled() bool {
	return s.chunks != nil && s.downloadDir != ""
}

// SendFile prepares a file drop, uploads all encrypted chunks to the hub CAS
// with BLOB_CHUNK frames, then queues a signed FileOffer. It requires a live
// connection because uploads are not persisted in the local outbox; once the
// offer is queued, delivery itself can continue through the hub queue.
func (s *Service) SendFile(ctx context.Context, path string) ([]byte, error) {
	if s.chunks == nil {
		return nil, fmt.Errorf("%w: chunk store is not configured", ErrInvalidConfig)
	}
	s.mu.Lock()
	client := s.client
	s.mu.Unlock()
	if client == nil {
		return nil, ErrNotConnected
	}
	epoch, key, err := s.keyForSend()
	if err != nil {
		return nil, err
	}
	defer corecrypto.Wipe(key)
	prepared, err := transfer.PrepareFile(ctx, path, transfer.DropOptions{
		KnotKey: key, Name: filepath.Base(path), Epoch: epoch,
		CreatedAtMs: s.now().UnixMilli(), KeepSeed: true,
	}, s.chunks)
	if err != nil {
		return nil, err
	}
	frames, err := prepared.FramesFor(transfer.FileAccept{
		TransferID: append([]byte(nil), prepared.Offer.TransferID...), Accept: true, Concurrency: 1,
	})
	if err != nil {
		return nil, err
	}
	for i, cf := range frames {
		body, err := cf.Encode()
		if err != nil {
			return nil, err
		}
		if err := client.SendChunkFrame(body); err != nil {
			return nil, fmt.Errorf("service: upload chunk %d: %w", i, err)
		}
	}
	keyID := hex.EncodeToString(prepared.Offer.TransferID)
	s.filesMu.Lock()
	if s.outgoingFiles == nil {
		s.outgoingFiles = make(map[string]*outgoingFile)
	}
	s.outgoingFiles[keyID] = &outgoingFile{prepared: prepared}
	s.filesMu.Unlock()
	offerBody, err := prepared.Offer.Encode()
	if err != nil {
		return nil, err
	}
	if err := s.sendFileEnvelope(ctx, nil, protocol.MsgFileOffer, offerBody, "file"); err != nil {
		s.filesMu.Lock()
		delete(s.outgoingFiles, keyID)
		s.filesMu.Unlock()
		return nil, err
	}
	return append([]byte(nil), prepared.Offer.TransferID...), nil
}

func (s *Service) sendFileEnvelope(ctx context.Context, recipient []byte, typ protocol.MessageType, body []byte, kind string) error {
	var recipients [][]byte
	if len(recipient) > 0 {
		recipients = [][]byte{append([]byte(nil), recipient...)}
	}
	epoch, key, err := s.keyForSend()
	if err != nil {
		return err
	}
	defer corecrypto.Wipe(key)
	now := s.now().UnixMilli()
	msgID, err := ids.NewMsgID(now)
	if err != nil {
		return err
	}
	env, err := envelope.SealCBOR(envelope.Header{
		Version: envelope.Version, KnotID: append([]byte(nil), s.hub.KnotID...), Epoch: epoch,
		Sender: append([]byte(nil), s.identity.DeviceID...), MsgID: msgID, SentAtMs: now,
		TTLMs: 0, Recipients: recipients, BodyType: typ,
	}, key, s.identity.Ed25519Private, body, s.random)
	if err != nil {
		return err
	}
	payload, err := env.Encode()
	if err != nil {
		return err
	}
	if err := s.store.EnqueueOutbox(ctx, localstore.OutboxEntry{
		MsgID: msgID, Kind: kind, Payload: payload, CreatedAtMs: now,
	}); err != nil {
		return err
	}
	if err := s.flushOutbox(ctx); err != nil {
		s.logger.Debug("file envelope queued; immediate send deferred", "error", err)
	}
	return nil
}

func (s *Service) handleFileEnvelope(ctx context.Context, env envelope.Envelope, key []byte, senderPub ed25519.PublicKey) error {
	body, err := env.Open(key, senderPub)
	if err != nil {
		return err
	}
	switch env.BodyType {
	case protocol.MsgFileOffer:
		offer, err := transfer.DecodeFileOffer(body.MsgBytes)
		if err != nil {
			s.logger.Debug("ignoring malformed FileOffer", "error", err)
			return nil
		}
		return s.handleFileOffer(ctx, env, offer)
	case protocol.MsgFileAccept:
		accept, err := transfer.DecodeFileAccept(body.MsgBytes)
		if err != nil {
			s.logger.Debug("ignoring malformed FileAccept", "error", err)
			return nil
		}
		return s.handleFileAccept(ctx, env, accept)
	case protocol.MsgFileDone:
		done, err := transfer.DecodeFileDone(body.MsgBytes)
		if err != nil {
			s.logger.Debug("ignoring malformed FileDone", "error", err)
			return nil
		}
		return s.handleFileDone(env, done)
	case protocol.MsgFileCancel:
		cancel, err := transfer.DecodeFileCancel(body.MsgBytes)
		if err != nil {
			s.logger.Debug("ignoring malformed FileCancel", "error", err)
			return nil
		}
		return s.handleFileCancel(env, cancel)
	default:
		return nil
	}
}

func (s *Service) handleFileOffer(ctx context.Context, env envelope.Envelope, offer transfer.FileOffer) error {
	if !s.filesEnabled() || !s.autoAcceptFiles {
		reason := "unsupported"
		if s.filesEnabled() && !s.autoAcceptFiles {
			reason = "auto accept disabled"
		}
		reject := transfer.FileAccept{TransferID: append([]byte(nil), offer.TransferID...), Accept: false, Reason: &reason, Concurrency: 1}
		body, err := reject.Encode()
		if err != nil {
			return nil
		}
		return s.sendFileEnvelope(ctx, env.Sender, protocol.MsgFileAccept, body, "file")
	}
	keyID := hex.EncodeToString(offer.TransferID)
	s.filesMu.Lock()
	state := s.incomingFiles[keyID]
	if state != nil && !bytesEqual(state.sender, env.Sender) {
		s.filesMu.Unlock()
		return nil
	}
	if state == nil {
		r, err := transfer.NewReceiver(transfer.ReceiverOptions{
			KnotKey: s.currentEpochKey(env.Epoch), Store: s.chunks,
			ExpectedEpoch: &env.Epoch, Concurrency: 4,
		})
		if err != nil {
			s.filesMu.Unlock()
			s.logger.Debug("cannot create file receiver", "error", err)
			return nil
		}
		state = &incomingFile{
			receiver: r, sender: append([]byte(nil), env.Sender...),
			transferID: append([]byte(nil), offer.TransferID...),
		}
		if s.incomingFiles == nil {
			s.incomingFiles = make(map[string]*incomingFile)
		}
		s.incomingFiles[keyID] = state
	}
	s.filesMu.Unlock()
	accept, err := state.receiver.HandleOffer(offer)
	if err != nil {
		s.logger.Debug("FileOffer rejected by receiver", "error", err)
		return s.cancelIncoming(ctx, state, env.Sender, offer.TransferID, transfer.CancelRejected)
	}
	body, err := accept.Encode()
	if err != nil {
		return nil
	}
	if err := s.sendFileEnvelope(ctx, env.Sender, protocol.MsgFileAccept, body, "file"); err != nil {
		return err
	}
	if !accept.Accept {
		s.dropIncoming(keyID, state)
		return nil
	}
	if accept.NeedManifest {
		return nil
	}
	if err := s.requestMissingChunks(ctx, offer.TransferID, state); err != nil {
		return err
	}
	// Empty files (and transfers whose chunks were already cached) have no
	// missing chunk to trigger handleChunkFrame; finalize them right here.
	return s.finalizeIfComplete(ctx, keyID, state)
}

func (s *Service) currentEpochKey(epoch uint32) []byte {
	key, _ := s.keys.KnotKey(epoch)
	return key
}

func (s *Service) requestMissingChunks(ctx context.Context, transferID []byte, state *incomingFile) error {
	manifest, ok := state.receiver.Manifest()
	if !ok {
		return nil
	}
	var wants []transfer.ChunkWant
	for i, ref := range manifest.Chunks {
		have, err := s.chunks.Has(ref.ChunkID)
		if err != nil {
			return err
		}
		if have {
			continue
		}
		wants = append(wants, transfer.ChunkWant{
			ChunkID: append([]byte(nil), ref.ChunkID...), Index: uint32(i), Offset: ref.Offset,
			ChunkLen: uint32(ref.Len) + uint32(corecrypto.TagSize),
		})
	}
	for len(wants) > 0 {
		n := len(wants)
		if n > 256 {
			n = 256
		}
		batch := append([]transfer.ChunkWant(nil), wants[:n]...)
		fetch := transfer.ChunkFetch{TransferID: append([]byte(nil), transferID...), Want: batch}
		if err := fetch.Validate(); err != nil {
			return err
		}
		body, err := fetch.Encode()
		if err != nil {
			return err
		}
		v, err := codec.Decode(body)
		if err != nil {
			return err
		}
		msg, err := codec.AsMap(v)
		if err != nil {
			return err
		}
		s.mu.Lock()
		client := s.client
		s.mu.Unlock()
		if client == nil {
			return ErrNotConnected
		}
		if err := client.SendControl(protocol.MsgChunkFetch, msg); err != nil {
			return err
		}
		wants = wants[n:]
	}
	return nil
}

func (s *Service) handleFileAccept(ctx context.Context, env envelope.Envelope, accept transfer.FileAccept) error {
	keyID := hex.EncodeToString(accept.TransferID)
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	if out != nil && accept.Accept {
		out.accepted = true
	}
	s.filesMu.Unlock()
	if out == nil {
		return nil
	}
	if !accept.Accept {
		s.dropOutgoing(keyID)
		s.logger.Debug("file offer rejected", "transfer_id", keyID)
		return nil
	}
	if accept.NeedManifest {
		manifestOffer, err := out.prepared.ManifestOffer()
		if err != nil {
			return err
		}
		body, err := manifestOffer.Encode()
		if err != nil {
			return err
		}
		return s.sendFileEnvelope(ctx, env.Sender, protocol.MsgFileOffer, body, "file")
	}
	return nil
}

func (s *Service) handleFileDone(env envelope.Envelope, done transfer.FileDone) error {
	if bytesEqual(done.TransferID, nil) {
		return nil
	}
	s.dropOutgoing(hex.EncodeToString(done.TransferID))
	if !done.OK {
		s.logger.Warn("file transfer finished with ok=false", "transfer_id", fmt.Sprintf("%x", done.TransferID))
	}
	return nil
}

func (s *Service) handleFileCancel(env envelope.Envelope, cancel transfer.FileCancel) error {
	keyID := hex.EncodeToString(cancel.TransferID)
	s.dropOutgoing(keyID)
	s.filesMu.Lock()
	if st := s.incomingFiles[keyID]; st != nil && bytesEqual(st.sender, env.Sender) {
		delete(s.incomingFiles, keyID)
	}
	s.filesMu.Unlock()
	return nil
}

func (s *Service) handleChunkFrame(ctx context.Context, payload []byte) error {
	cf, err := transfer.DecodeChunkFrame(payload)
	if err != nil {
		s.logger.Debug("ignoring malformed ChunkFrame", "error", err)
		return nil
	}
	keyID := hex.EncodeToString(cf.TransferID)
	s.filesMu.Lock()
	state := s.incomingFiles[keyID]
	s.filesMu.Unlock()
	if state == nil {
		return nil
	}
	if err := state.receiver.HandleChunk(cf); err != nil {
		s.logger.Warn("received chunk failed validation", "error", err)
		return s.cancelIncoming(ctx, state, state.sender, cf.TransferID, transfer.CancelReasonFor(err))
	}
	return s.finalizeIfComplete(ctx, keyID, state)
}

func (s *Service) finalizeIfComplete(ctx context.Context, keyID string, state *incomingFile) error {
	missing, err := state.receiver.MissingChunkIDs()
	if err != nil {
		// The manifest may still be requested via the follow-up FileOffer.
		return nil
	}
	if len(missing) > 0 {
		return nil
	}
	path, done, err := state.receiver.Finalize(s.downloadDir)
	if err != nil {
		s.logger.Warn("file finalize failed", "error", err)
		return s.cancelIncoming(ctx, state, state.sender, state.transferID, transfer.CancelReasonFor(err))
	}
	s.logger.Info("file drop stored", "path", path, "bytes", done.Size)
	body, err := done.Encode()
	if err != nil {
		return nil
	}
	if err := s.sendFileEnvelope(ctx, state.sender, protocol.MsgFileDone, body, "file"); err != nil {
		return err
	}
	s.dropIncoming(keyID, state)
	return nil
}

func (s *Service) cancelIncoming(ctx context.Context, state *incomingFile, sender []byte, transferID []byte, reason transfer.CancelReason) error {
	c := transfer.FileCancel{TransferID: append([]byte(nil), transferID...), Reason: reason}
	body, err := c.Encode()
	if err != nil {
		return nil
	}
	keyID := hex.EncodeToString(transferID)
	s.dropIncoming(keyID, state)
	if err := s.sendFileEnvelope(ctx, sender, protocol.MsgFileCancel, body, "file"); err != nil {
		return err
	}
	return nil
}

func (s *Service) dropIncoming(keyID string, state *incomingFile) {
	s.filesMu.Lock()
	if s.incomingFiles[keyID] == state {
		delete(s.incomingFiles, keyID)
	}
	s.filesMu.Unlock()
}

func (s *Service) dropOutgoing(keyID string) {
	s.filesMu.Lock()
	delete(s.outgoingFiles, keyID)
	s.filesMu.Unlock()
}

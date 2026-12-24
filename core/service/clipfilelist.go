package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"os"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/clipboard"
	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/filelist"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	clipsync "github.com/liaozzzzzz/necto/core/sync"
	"github.com/liaozzzzzz/necto/core/transfer"
)

// pendingFileList is one received kind=4 ClipPut waiting for every referenced
// file transfer to finish. Its ClipAck is delayed until the last file applies.
type pendingFileList struct {
	eventKey string
	eventID  string
	clip     clipboard.ClipPut
	env      envelope.Envelope
	key      []byte
	client   hubClient
	entries  []filelist.Entry
	applying bool
	// Lazy file-list clipboard state (P2). A lazy event is acknowledged once
	// its descriptor is on the OS clipboard; bytes are fetched only when the
	// user pastes and MaterializeFileList is called.
	lazy         bool
	started      bool
	materialized bool
	paths        []string
}

// PublishCapturedFileList captures a set of local files as a kind=4 clipboard
// event. Each file goes through the normal SendFile pipeline (so it has
// durable progress, cancellation and lazy/eager upload), then the ClipPut
// carries the transfer manifests as lazy references.
func (s *Service) PublishCapturedFileList(ctx context.Context, paths []string) (localstore.Event, error) {
	var zero localstore.Event
	if len(paths) == 0 {
		return zero, fmt.Errorf("%w: empty file list", ErrInvalidConfig)
	}
	entries := make([]filelist.Entry, 0, len(paths))
	policy := s.uploadPolicy
	if s.lazyFileClipboard {
		policy = "lazy"
	}
	type preparedOffer struct {
		transferID []byte
		body       []byte
	}
	allowed, _, err := s.contentRecipients(ctx, protocol.ContentTypeFile, nil)
	if err != nil {
		return zero, err
	}
	if len(allowed) == 0 {
		return zero, errors.New("service: no active recipient allows this file list")
	}
	offers := make([]preparedOffer, 0, len(paths))
	failAll := func() {
		for _, p := range offers {
			s.finishOutgoingTransfer(ctx, hex.EncodeToString(p.transferID), localstore.TransferFailed, nil, nil, errors.New("file-list clipboard publish failed"))
		}
	}
	for _, path := range paths {
		id, body, err := s.prepareFileTransfer(ctx, path, allowed, policy)
		if err != nil {
			failAll()
			return zero, err
		}
		offers = append(offers, preparedOffer{transferID: id, body: body})
		rec, err := s.store.GetTransfer(ctx, id)
		if err != nil {
			failAll()
			return zero, err
		}
		if len(rec.Manifest) == 0 || len(rec.BlobID) != ids.BlobIDSize {
			failAll()
			return zero, fmt.Errorf("service: transfer %x has no manifest metadata", rec.TransferID)
		}
		entries = append(entries, filelist.Entry{
			Name: rec.Name, Size: rec.Size, Mime: rec.Mime, BlobID: rec.BlobID,
			TransferID: rec.TransferID, ManifestBytes: rec.Manifest,
		})
	}
	list := filelist.List{Version: filelist.Version, Entries: entries}
	encoded, err := list.Encode()
	if err != nil {
		failAll()
		return zero, err
	}
	preview := list.Preview()
	ev, err := s.store.InsertContent(ctx, int(protocol.KindFileList), encoded, preview, s.now().UnixMilli())
	if err != nil {
		failAll()
		return zero, fmt.Errorf("service: store file-list clipboard: %w", err)
	}
	u, err := uuid.Parse(ev.ID)
	if err != nil {
		failAll()
		return zero, err
	}
	clip, err := clipsync.NewFileListClipPut(s.identity.DeviceID, u[:], encoded, ev.CreatedAtMs,
		clipsync.TextClipOptions{Seq: ev.Seq, OriginID: eventOriginID(ev), Preview: &preview})
	if err != nil {
		failAll()
		return zero, err
	}
	if err := s.publishClip(ctx, ev, u[:], clip); err != nil {
		failAll()
		return zero, err
	}
	// Publish the descriptor first. Lazy receivers must see the file-list
	// ClipPut before the companion FileOffer so they can defer acceptance
	// until the user pastes instead of triggering an eager download.
	for _, p := range offers {
		if err := s.sendFileEnvelopeTo(ctx, allowed, protocol.MsgFileOffer, p.body, "file", p.transferID); err != nil {
			s.finishOutgoingTransfer(ctx, hex.EncodeToString(p.transferID), localstore.TransferFailed, nil, nil, err)
			return zero, err
		}
	}
	return ev, nil
}

func (s *Service) handleFileListClip(ctx context.Context, client hubClient, env envelope.Envelope, clip clipboard.ClipPut, key []byte, nowMs int64) error {
	if s.chunks == nil {
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped, "file transfer is not configured", 0)
	}
	if clip.Blob == nil || clip.Blob.Inline == nil || !bytes.Equal(ids.BlobID(clip.Blob.Inline), clip.ContentID) {
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped, "invalid file-list manifest", 0)
	}
	list, err := filelist.Decode(clip.Blob.Inline)
	if err != nil {
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped, "invalid file-list manifest", 0)
	}
	if !s.clipAutoApplyAllowed(clip.CreatedAtMs) {
		return s.completeStaleFileListClip(ctx, client, env, clip, key, nowMs, list)
	}
	if s.lazyFileClipboard && s.onLazyFileList != nil {
		return s.handleLazyFileListClip(ctx, client, env, clip, key, nowMs, list)
	}
	if s.applyFileList == nil {
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped, "no file-list clipboard applier configured", 0)
	}
	eventKey := hex.EncodeToString(clip.EventID)
	s.fileListMu.Lock()
	if _, exists := s.pendingFileLists[eventKey]; exists {
		s.fileListMu.Unlock()
		return nil
	}
	s.fileListMu.Unlock()
	preview := ""
	if clip.Preview != nil {
		preview = *clip.Preview
	}
	ev, err := s.store.InsertRemoteContent(ctx, localstore.RemoteContent{
		EventID: clip.EventID, Origin: clip.Origin, OriginID: clip.OriginID, GroupID: env.GroupID, Seq: clip.Seq, ContentID: clip.ContentID,
		Kind: int(protocol.KindFileList), Payload: clip.Blob.Inline, Preview: preview,
		CreatedAtMs: clip.CreatedAtMs, ReceivedAtMs: nowMs, ApplyState: 0,
		Sensitive: clip.Sensitive, DegradedFrom: degradedKind(clip.DegradedFrom),
	})
	if errors.Is(err, localstore.ErrDuplicateEvent) {
		detail, getErr := s.store.GetEvent(ctx, uuid.MustParse(hexToUUID(clip.EventID)).String())
		ev, err = detail.Event, getErr
	}
	if err != nil {
		return err
	}
	p := &pendingFileList{
		eventKey: eventKey, eventID: ev.ID, clip: clip, env: env,
		key: append([]byte(nil), key...), client: client, entries: list.Entries,
	}
	s.fileListMu.Lock()
	if s.pendingFileLists == nil {
		s.pendingFileLists = make(map[string]*pendingFileList)
	}
	s.pendingFileLists[eventKey] = p
	s.fileListMu.Unlock()

	// Start receivers from the manifest without waiting for the companion
	// FileOffer. When the offer arrives later it reuses the same receiver.
	for _, entry := range list.Entries {
		keyID := hex.EncodeToString(entry.TransferID)
		s.filesMu.Lock()
		state := s.incomingFiles[keyID]
		s.filesMu.Unlock()
		if state == nil {
			offer, err := entry.Offer()
			if err != nil {
				return s.failPendingFileList(ctx, p, "invalid file-list entry")
			}
			groupKey, keyErr := s.keys.GroupKey(env.GroupID, env.Epoch)
			if keyErr != nil {
				return s.failPendingFileList(ctx, p, "group key unavailable")
			}
			defer corecrypto.Wipe(groupKey)
			r, err := transfer.NewReceiver(transfer.ReceiverOptions{
				GroupKey: groupKey, Store: s.chunks,
				ExpectedEpoch: &env.Epoch, Concurrency: 4,
			})
			if err != nil {
				return s.failPendingFileList(ctx, p, "cannot create file-list receiver")
			}
			if _, err := r.HandleOffer(offer); err != nil {
				return s.failPendingFileList(ctx, p, "invalid file-list manifest")
			}
			offerBytes, _ := offer.Encode()
			state = &incomingFile{
				receiver: r, sender: append([]byte(nil), env.Sender...),
				transferID: append([]byte(nil), entry.TransferID...),
				groupID:    append([]byte(nil), env.GroupID...),
				record: localstore.Transfer{
					TransferID: append([]byte(nil), entry.TransferID...), Direction: localstore.TransferIn,
					State: localstore.TransferActive, Name: entry.Name, Size: entry.Size,
					Mime: entry.Mime, ManifestDigest: ids.ManifestID(entry.ManifestBytes),
					Manifest: append([]byte(nil), entry.ManifestBytes...), Offer: offerBytes,
					Sender: append([]byte(nil), env.Sender...), CreatedAtMs: nowMs, UpdatedAtMs: nowMs,
					GroupID: append([]byte(nil), env.GroupID...),
				},
			}
			s.filesMu.Lock()
			s.incomingFiles[keyID] = state
			s.filesMu.Unlock()
			if err := s.saveTransfer(ctx, state.record); err != nil {
				return err
			}
			s.activateIncoming(ctx, keyID, state)
		}
	}
	return s.tryApplyFileList(ctx, eventKey)
}

// completeStaleFileListClip keeps the descriptor in history but neither writes
// it to the clipboard nor starts downloading the old files. The companion
// FileOffers for those transfer ids are ignored later in this connection's
// backlog so stale file-list backlog does not pull file bytes.
func (s *Service) completeStaleFileListClip(ctx context.Context, client hubClient, env envelope.Envelope,
	clip clipboard.ClipPut, key []byte, nowMs int64, list filelist.List) error {
	preview := ""
	if clip.Preview != nil {
		preview = *clip.Preview
	}
	ev, err := s.store.InsertRemoteContent(ctx, localstore.RemoteContent{
		EventID: clip.EventID, Origin: clip.Origin, OriginID: clip.OriginID, GroupID: env.GroupID, Seq: clip.Seq, ContentID: clip.ContentID,
		Kind: int(protocol.KindFileList), Payload: clip.Blob.Inline, Preview: preview,
		CreatedAtMs: clip.CreatedAtMs, ReceivedAtMs: nowMs, ApplyState: 0,
		Sensitive: clip.Sensitive, DegradedFrom: degradedKind(clip.DegradedFrom),
	})
	if errors.Is(err, localstore.ErrDuplicateEvent) {
		detail, getErr := s.store.GetEvent(ctx, uuid.MustParse(hexToUUID(clip.EventID)).String())
		ev, err = detail.Event, getErr
	}
	if err != nil {
		return err
	}
	s.ignoreStaleFileListTransfers(list)
	_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
	if s.onEvent != nil {
		s.onEvent(ev)
	}
	return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckStored, staleClipReason, 0)
}

func (s *Service) ignoreStaleFileListTransfers(list filelist.List) {
	nowMs := s.now().UnixMilli()
	s.fileListMu.Lock()
	defer s.fileListMu.Unlock()
	for id, at := range s.staleFileListTransfers {
		if nowMs-at > 7*24*60*60*1000 {
			delete(s.staleFileListTransfers, id)
		}
	}
	for _, entry := range list.Entries {
		s.staleFileListTransfers[hex.EncodeToString(entry.TransferID)] = nowMs
	}
}

func (s *Service) isStaleFileListTransfer(transferID []byte) bool {
	s.fileListMu.Lock()
	defer s.fileListMu.Unlock()
	_, ok := s.staleFileListTransfers[hex.EncodeToString(transferID)]
	return ok
}

func hexToUUID(id []byte) string {
	u, _ := uuid.FromBytes(id)
	return u.String()
}

func (s *Service) failPendingFileList(ctx context.Context, p *pendingFileList, reason string) error {
	s.fileListMu.Lock()
	delete(s.pendingFileLists, p.eventKey)
	s.fileListMu.Unlock()
	_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
	return s.completeClipEnvelope(ctx, p.client, p.env, p.clip, p.key, clipboard.AckSkipped, reason, 0)
}

// tryApplyFileList applies the clipboard once every transfer record is done
// and points at an existing local file. It is called from the receive path
// and after each completed FileDone.
func (s *Service) tryApplyFileList(ctx context.Context, eventKey string) error {
	s.fileListMu.Lock()
	p := s.pendingFileLists[eventKey]
	if p == nil || p.applying {
		s.fileListMu.Unlock()
		return nil
	}
	if p.lazy {
		// Lazy file lists are applied by MaterializeFileList at paste time.
		// Their completion notifications must not rewrite the clipboard.
		s.fileListMu.Unlock()
		return nil
	}
	paths := make([]string, len(p.entries))
	ready := true
	for i, entry := range p.entries {
		rec, err := s.store.GetTransfer(ctx, entry.TransferID)
		if err != nil || rec.State != localstore.TransferDone || rec.LocalPath == "" {
			ready = false
			break
		}
		if _, err := os.Stat(rec.LocalPath); err != nil {
			ready = false
			break
		}
		paths[i] = rec.LocalPath
	}
	if !ready {
		s.fileListMu.Unlock()
		return nil
	}
	p.applying = true
	s.fileListMu.Unlock()
	err := s.applyFileList(ctx, p.clip, paths)
	if err != nil {
		s.logger.Warn("apply file-list clipboard failed", "error", err)
		_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
		_ = s.completeClipEnvelope(ctx, p.client, p.env, p.clip, p.key, clipboard.AckFailed, "file-list clipboard apply failed", 0)
		s.fileListMu.Lock()
		delete(s.pendingFileLists, eventKey)
		s.fileListMu.Unlock()
		return nil
	}
	appliedAtMs := s.now().UnixMilli()
	if err := s.store.MarkApplied(ctx, p.eventID, appliedAtMs); err != nil {
		return err
	}
	_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
	_ = s.guard.RecordApplied(ctx, p.env.GroupID, p.clip.ContentID)
	client := s.currentHubClient()
	if client == nil {
		client = p.client
	}
	_ = s.completeClipEnvelope(ctx, client, p.env, p.clip, p.key, clipboard.AckApplied, "", appliedAtMs)
	if s.onEvent != nil {
		if u, err := uuid.Parse(p.eventID); err == nil {
			if detail, err := s.store.GetEvent(ctx, u.String()); err == nil {
				ev := detail.Event
				ev.ApplyState = 1
				ev.AppliedAtMs = appliedAtMs
				s.onEvent(ev)
			}
		}
	}
	s.fileListMu.Lock()
	delete(s.pendingFileLists, eventKey)
	s.fileListMu.Unlock()
	return nil
}

func (s *Service) notifyFileLists(ctx context.Context) {
	s.fileListMu.Lock()
	keys := make([]string, 0, len(s.pendingFileLists))
	for key := range s.pendingFileLists {
		keys = append(keys, key)
	}
	s.fileListMu.Unlock()
	for _, key := range keys {
		_ = s.tryApplyFileList(ctx, key)
	}
}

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
	"github.com/liaozzzzzz/necto/core/transfer"
)

type pendingBlobClip struct {
	eventKey string
	eventID  string
	clip     clipboard.ClipPut
	env      envelope.Envelope
	key      []byte
	client   hubClient
	entry    filelist.Entry
	applying bool
	// stale clips are downloaded into history but must not overwrite the
	// system clipboard when a reconnect delivers an old backlog.
	stale bool
}

func blobClipName(kind protocol.ClipKind) string {
	switch kind {
	case protocol.KindHTML:
		return "clipboard.html"
	case protocol.KindRTF:
		return "clipboard.rtf"
	case protocol.KindImagePNG:
		return "clipboard.png"
	default:
		return "clipboard.bin"
	}
}

func blobClipMime(kind protocol.ClipKind) string {
	switch kind {
	case protocol.KindHTML:
		return "text/html;charset=utf-8"
	case protocol.KindRTF:
		return "text/rtf"
	case protocol.KindImagePNG:
		return "image/png"
	default:
		return "application/octet-stream"
	}
}

func (s *Service) publishCapturedBlob(ctx context.Context, ev localstore.Event, in CapturedClip) error {
	if s.chunks == nil {
		return fmt.Errorf("%w: chunk store is not configured", ErrInvalidConfig)
	}
	if s.maxBlobBytes > 0 && int64(len(in.Payload)) > s.maxBlobBytes {
		return fmt.Errorf("service: clipboard blob is %d bytes, limit is %d", len(in.Payload), s.maxBlobBytes)
	}
	// Resolve the permission gate BEFORE preparing/uploading chunks. The old
	// path only checked recipients inside publishClip, after all ciphertext
	// blocks had already been sent to the hub.
	contentType := protocol.ContentTypeForClip(protocol.ClipKind(in.Kind), in.Payload)
	peers, err := s.store.ListPeers(ctx, false)
	if err != nil {
		return err
	}
	allowed := 0
	blocked := make(map[string][][]byte)
	nowMs := s.now().UnixMilli()
	for _, peer := range peers {
		if bytes.Equal(peer.DeviceID, s.identity.DeviceID) {
			continue
		}
		ok, reason, permErr := s.contentSendAllowed(ctx, peer.DeviceID, contentType)
		if permErr != nil {
			return permErr
		}
		if ok {
			allowed++
			continue
		}
		blocked[reason] = append(blocked[reason], append([]byte(nil), peer.DeviceID...))
	}
	if allowed == 0 && len(blocked) > 0 {
		eventUUID, parseErr := uuid.Parse(ev.ID)
		if parseErr != nil {
			return fmt.Errorf("service: parse rejected-blob event id: %w", parseErr)
		}
		rejectMsgID, idErr := ids.NewMsgID(nowMs)
		if idErr != nil {
			return fmt.Errorf("service: generate rejected-blob delivery id: %w", idErr)
		}
		for reason, blockedPeers := range blocked {
			if _, insertErr := s.store.InsertRejectedDeliveries(ctx, eventUUID[:], rejectMsgID, blockedPeers, reason,
				nowMs, nowMs+clipDeliveryRetryTTLMs); insertErr != nil {
				return insertErr
			}
		}
		if s.onDeliveryChanged != nil {
			s.onDeliveryChanged()
		}
		return nil
	}
	mime := blobClipMime(in.Kind)
	if in.Mime != nil && *in.Mime != "" {
		mime = *in.Mime
	}
	if err := s.refreshGroups(ctx); err != nil {
		return err
	}
	// Each group has an independent key, manifest and chunk-address space.
	// Prepare one drop per active group; never upload a local-pair drop to the hub.
	type groupBlob struct {
		gc       *GroupContext
		prepared transfer.PreparedDrop
	}
	preparedGroups := make([]groupBlob, 0, len(s.activeGroupContexts()))
	for _, gc := range s.activeGroupContexts() {
		epoch, key, err := s.keyForGroupSend(gc)
		if err != nil {
			continue
		}
		prepared, prepErr := transfer.PrepareDrop(ctx, bytes.NewReader(in.Payload), transfer.DropOptions{
			GroupKey: key, Name: blobClipName(in.Kind), Mime: &mime,
			Epoch: epoch, CreatedAtMs: ev.CreatedAtMs, KeepSeed: true,
		}, s.chunks)
		corecrypto.Wipe(key)
		if prepErr != nil {
			return prepErr
		}
		preparedGroups = append(preparedGroups, groupBlob{gc: gc, prepared: prepared})
	}
	if len(preparedGroups) == 0 {
		return errors.New("service: no active group has a usable key for clipboard blob")
	}
	u, err := uuid.Parse(ev.ID)
	if err != nil {
		return err
	}
	contentID := ids.ContentID(uint8(in.Kind), in.Payload)
	preview := in.Preview
	if preview == nil && !in.Sensitive {
		p := clipboardPreview(in.Payload, in.Kind)
		preview = &p
	}
	clip := clipboard.ClipPut{
		EventID: append([]byte(nil), u[:]...), Origin: append([]byte(nil), s.identity.DeviceID...),
		OriginID: eventOriginID(ev),
		Seq:      ev.Seq, CreatedAtMs: ev.CreatedAtMs, ContentID: contentID, Kind: in.Kind,
		Payload: clipboard.PayloadRef{BlobID: ids.BlobID(in.Payload), Len: uint64(len(in.Payload)), Mime: &mime},
		Preview: preview, Mime: &mime, Ts: ev.CreatedAtMs, Schema: clipboard.ClipPutSchema,
		Sensitive: in.Sensitive, DegradedFrom: in.DegradedFrom,
	}
	variants := make(map[string]clipboard.ClipPut, len(preparedGroups))
	total := int64(len(in.Payload))
	uploaded := false
	client := s.currentHubClient()
	for _, item := range preparedGroups {
		list := filelist.List{Version: filelist.Version, Entries: []filelist.Entry{filelist.FromPrepared(item.prepared)}}
		listBytes, err := list.Encode()
		if err != nil {
			return err
		}
		variant := clip
		variant.Blob = &clipboard.PayloadRef{Inline: listBytes, Len: uint64(len(listBytes))}
		variants[string(item.gc.ID)] = variant
		if item.gc.Kind != localstore.GroupShared || client == nil {
			continue
		}
		uploaded = true
		var done int64
		for i, ref := range item.prepared.Manifest.Chunks {
			if err := ctx.Err(); err != nil {
				return err
			}
			chunk, err := s.chunks.Get(ref.ChunkID)
			if err != nil {
				return fmt.Errorf("service: read blob chunk %d: %v", i, err)
			}
			cf := transfer.ChunkFrame{
				TransferID: append([]byte(nil), item.prepared.Offer.TransferID...), Index: uint32(i),
				Offset: ref.Offset, ChunkLen: uint32(len(chunk)), Chunk: chunk,
			}
			body, err := cf.Encode()
			if err != nil {
				return err
			}
			if err := client.SendChunkFrame(body); err != nil {
				return fmt.Errorf("service: upload blob chunk %d: %w", i, err)
			}
			done += int64(ref.PlainLen)
			if s.onBlobProgress != nil {
				s.onBlobProgress(done, total)
			}
		}
	}
	if !uploaded && s.onBlobProgress != nil {
		s.onBlobProgress(total, total)
	}
	if len(preparedGroups) > 0 {
		list := filelist.List{Version: filelist.Version, Entries: []filelist.Entry{filelist.FromPrepared(preparedGroups[0].prepared)}}
		listBytes, err := list.Encode()
		if err != nil {
			return err
		}
		clip.Blob = &clipboard.PayloadRef{Inline: listBytes, Len: uint64(len(listBytes))}
	}
	if err := clip.Validate(); err != nil {
		return err
	}
	return s.publishClipVariants(ctx, ev, u[:], clip, variants)
}

func clipboardPreview(payload []byte, kind protocol.ClipKind) string {
	if kind == protocol.KindHTML {
		// Strip tags for a compact history preview without making the
		// content-dependent code depend on the original HTML.
		text := string(payload)
		var out []byte
		inTag := false
		for i := 0; i < len(text) && len(out) < 200; i++ {
			switch text[i] {
			case '<':
				inTag = true
			case '>':
				inTag = false
			default:
				if !inTag && text[i] != '\n' && text[i] != '\r' {
					out = append(out, text[i])
				}
			}
		}
		if len(out) > 0 {
			return string(out)
		}
	}
	switch kind {
	case protocol.KindHTML:
		return "HTML"
	case protocol.KindRTF:
		return "RTF"
	case protocol.KindImagePNG:
		return "PNG 图片"
	default:
		return "剪贴板内容"
	}
}

func (s *Service) handleBlobRichClip(ctx context.Context, client hubClient, env envelope.Envelope, clip clipboard.ClipPut, key []byte, nowMs int64) error {
	hasApplier := s.applyClip != nil || (clip.Kind == protocol.KindText && s.apply != nil)
	if clip.Blob == nil || clip.Blob.Inline == nil || !hasApplier || s.chunks == nil {
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped, "blob clipboard format unsupported", 0)
	}
	if s.maxBlobBytes > 0 && clip.Payload.Len > uint64(s.maxBlobBytes) {
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped, "clipboard blob exceeds quota", 0)
	}
	list, err := filelist.Decode(clip.Blob.Inline)
	if err != nil || len(list.Entries) != 1 {
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped, "invalid blob manifest", 0)
	}
	entry := list.Entries[0]
	eventKey := hex.EncodeToString(clip.EventID)
	s.fileListMu.Lock()
	if _, exists := s.pendingBlobClips[eventKey]; exists {
		s.fileListMu.Unlock()
		return nil
	}
	s.fileListMu.Unlock()
	p := &pendingBlobClip{
		eventKey: eventKey, clip: clip, env: env, key: append([]byte(nil), key...),
		client: client, entry: entry, stale: !s.clipAutoApplyAllowed(clip.CreatedAtMs),
	}
	s.fileListMu.Lock()
	if s.pendingBlobClips == nil {
		s.pendingBlobClips = make(map[string]*pendingBlobClip)
	}
	s.pendingBlobClips[eventKey] = p
	s.fileListMu.Unlock()

	keyID := hex.EncodeToString(entry.TransferID)
	s.filesMu.Lock()
	state := s.incomingFiles[keyID]
	s.filesMu.Unlock()
	if state == nil {
		offer, err := entry.Offer()
		if err != nil {
			return s.failPendingBlobClip(ctx, p, "invalid blob manifest")
		}
		groupKey, keyErr := s.keys.GroupKey(env.GroupID, env.Epoch)
		if keyErr != nil {
			return s.failPendingBlobClip(ctx, p, "group key unavailable")
		}
		defer corecrypto.Wipe(groupKey)
		r, err := transfer.NewReceiver(transfer.ReceiverOptions{
			GroupKey: groupKey, Store: s.chunks,
			ExpectedEpoch: &env.Epoch, Concurrency: 4,
		})
		if err != nil {
			return s.failPendingBlobClip(ctx, p, "cannot create blob receiver")
		}
		if _, err := r.HandleOffer(offer); err != nil {
			return s.failPendingBlobClip(ctx, p, "invalid blob manifest")
		}
		offerBytes, _ := offer.Encode()
		state = &incomingFile{
			receiver: r, sender: append([]byte(nil), env.Sender...),
			transferID: append([]byte(nil), entry.TransferID...),
			groupID:    append([]byte(nil), env.GroupID...),
			record: localstore.Transfer{
				TransferID: append([]byte(nil), entry.TransferID...), Direction: localstore.TransferIn,
				State: localstore.TransferActive, Name: entry.Name, Size: entry.Size, Mime: entry.Mime,
				ManifestDigest: ids.ManifestID(entry.ManifestBytes),
				Manifest:       append([]byte(nil), entry.ManifestBytes...), Offer: offerBytes,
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
	return s.tryApplyBlobClip(ctx, eventKey)
}

func (s *Service) failPendingBlobClip(ctx context.Context, p *pendingBlobClip, reason string) error {
	s.fileListMu.Lock()
	delete(s.pendingBlobClips, p.eventKey)
	s.fileListMu.Unlock()
	_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
	return s.completeClipEnvelope(ctx, p.client, p.env, p.clip, p.key, clipboard.AckSkipped, reason, 0)
}

func (s *Service) tryApplyBlobClip(ctx context.Context, eventKey string) error {
	s.fileListMu.Lock()
	p := s.pendingBlobClips[eventKey]
	if p == nil || p.applying {
		s.fileListMu.Unlock()
		return nil
	}
	rec, err := s.store.GetTransfer(ctx, p.entry.TransferID)
	if err != nil || rec.State != localstore.TransferDone || rec.LocalPath == "" {
		s.fileListMu.Unlock()
		return nil
	}
	p.applying = true
	s.fileListMu.Unlock()
	data, err := os.ReadFile(rec.LocalPath)
	if err != nil {
		return s.failPendingBlobClip(ctx, p, "cannot read downloaded blob")
	}
	if uint64(len(data)) != p.clip.Payload.Len || !bytes.Equal(ids.BlobID(data), p.clip.Payload.BlobID) {
		return s.failPendingBlobClip(ctx, p, "blob checksum mismatch")
	}
	if !bytes.Equal(ids.ContentID(uint8(p.clip.Kind), data), p.clip.ContentID) {
		return s.failPendingBlobClip(ctx, p, "blob content_id mismatch")
	}
	preview := ""
	if p.clip.Preview != nil {
		preview = *p.clip.Preview
	}
	if p.clip.Kind == protocol.KindText {
		ev, err := s.store.InsertRemoteText(ctx, localstore.RemoteText{
			EventID: p.clip.EventID, Origin: p.clip.Origin, OriginID: p.clip.OriginID, GroupID: p.env.GroupID, Seq: p.clip.Seq,
			ContentID: p.clip.ContentID, Text: string(data),
			CreatedAtMs: p.clip.CreatedAtMs, ReceivedAtMs: s.now().UnixMilli(), ApplyState: 0,
			Sensitive: p.clip.Sensitive, DegradedFrom: degradedKind(p.clip.DegradedFrom),
		})
		if errors.Is(err, localstore.ErrDuplicateEvent) {
			detail, getErr := s.store.GetEvent(ctx, uuid.MustParse(hexToUUID(p.clip.EventID)).String())
			ev, err = detail.Event, getErr
		}
		if err != nil {
			return err
		}
		if err := s.applyPendingItemStates(ctx, p.clip.Origin, p.clip.OriginID, s.now().UnixMilli()); err != nil {
			return err
		}
		if st, stErr := s.store.GetItemState(ctx, p.clip.Origin, p.clip.OriginID); stErr == nil && st.Deleted {
			_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
			_ = s.completeClipEnvelope(ctx, p.client, p.env, p.clip, p.key, clipboard.AckSkipped, "item was deleted", 0)
			s.fileListMu.Lock()
			delete(s.pendingBlobClips, eventKey)
			s.fileListMu.Unlock()
			return nil
		}
		p.eventID = ev.ID
		if p.stale {
			s.finishStaleBlobClip(ctx, p, ev)
			return nil
		}
		if s.apply == nil {
			_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
			_ = s.completeClipEnvelope(ctx, p.client, p.env, p.clip, p.key, clipboard.AckSkipped, "no clipboard applier configured", 0)
			s.fileListMu.Lock()
			delete(s.pendingBlobClips, eventKey)
			s.fileListMu.Unlock()
			return nil
		}
		if err := s.apply(ctx, string(data)); err != nil {
			_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
			_ = s.completeClipEnvelope(ctx, p.client, p.env, p.clip, p.key, clipboard.AckFailed, "clipboard apply failed", 0)
			s.fileListMu.Lock()
			delete(s.pendingBlobClips, eventKey)
			s.fileListMu.Unlock()
			return nil
		}
		appliedAtMs := s.now().UnixMilli()
		if err := s.store.MarkApplied(ctx, ev.ID, appliedAtMs); err != nil {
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
			ev.ApplyState = 1
			ev.AppliedAtMs = appliedAtMs
			s.onEvent(ev)
		}
		s.fileListMu.Lock()
		delete(s.pendingBlobClips, eventKey)
		s.fileListMu.Unlock()
		return nil
	}
	ev, err := s.store.InsertRemoteContent(ctx, localstore.RemoteContent{
		EventID: p.clip.EventID, Origin: p.clip.Origin, OriginID: p.clip.OriginID, GroupID: p.env.GroupID, Seq: p.clip.Seq, ContentID: p.clip.ContentID,
		Kind: int(p.clip.Kind), Payload: data, Preview: preview,
		CreatedAtMs: p.clip.CreatedAtMs, ReceivedAtMs: s.now().UnixMilli(), ApplyState: 0,
		Sensitive: p.clip.Sensitive, DegradedFrom: degradedKind(p.clip.DegradedFrom),
	})
	if errors.Is(err, localstore.ErrDuplicateEvent) {
		detail, getErr := s.store.GetEvent(ctx, uuid.MustParse(hexToUUID(p.clip.EventID)).String())
		ev, err = detail.Event, getErr
	}
	if err != nil {
		return err
	}
	if err := s.applyPendingItemStates(ctx, p.clip.Origin, p.clip.OriginID, s.now().UnixMilli()); err != nil {
		return err
	}
	if st, stErr := s.store.GetItemState(ctx, p.clip.Origin, p.clip.OriginID); stErr == nil && st.Deleted {
		_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
		_ = s.completeClipEnvelope(ctx, p.client, p.env, p.clip, p.key, clipboard.AckSkipped, "item was deleted", 0)
		s.fileListMu.Lock()
		delete(s.pendingBlobClips, eventKey)
		s.fileListMu.Unlock()
		return nil
	}
	p.eventID = ev.ID
	if p.stale {
		s.finishStaleBlobClip(ctx, p, ev)
		return nil
	}
	applyClip := p.clip
	// Rebuild an inline view for existing platform writers; localstore keeps
	// the downloaded bytes as the normal content row.
	applyClip.Payload = clipboard.PayloadRef{Inline: append([]byte(nil), data...), Len: uint64(len(data)), Mime: p.clip.Payload.Mime}
	applyClip.Blob = nil
	if err := s.applyClip(ctx, applyClip); err != nil {
		s.logger.Warn("apply blob rich clip failed", "kind", p.clip.Kind, "error", err)
		_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
		_ = s.completeClipEnvelope(ctx, p.client, p.env, p.clip, p.key, clipboard.AckFailed, "clipboard apply failed", 0)
		s.fileListMu.Lock()
		delete(s.pendingBlobClips, eventKey)
		s.fileListMu.Unlock()
		return nil
	}
	appliedAtMs := s.now().UnixMilli()
	if err := s.store.MarkApplied(ctx, ev.ID, appliedAtMs); err != nil {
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
		ev.ApplyState = 1
		ev.AppliedAtMs = appliedAtMs
		s.onEvent(ev)
	}
	s.fileListMu.Lock()
	delete(s.pendingBlobClips, eventKey)
	s.fileListMu.Unlock()
	return nil
}

func (s *Service) finishStaleBlobClip(ctx context.Context, p *pendingBlobClip, ev localstore.Event) {
	client := s.currentHubClient()
	if client == nil {
		client = p.client
	}
	_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
	_ = s.completeClipEnvelope(ctx, client, p.env, p.clip, p.key, clipboard.AckStored, staleClipReason, 0)
	if s.onEvent != nil {
		s.onEvent(ev)
	}
	s.fileListMu.Lock()
	delete(s.pendingBlobClips, p.eventKey)
	s.fileListMu.Unlock()
}

func (s *Service) notifyBlobClips(ctx context.Context) {
	s.fileListMu.Lock()
	keys := make([]string, 0, len(s.pendingBlobClips))
	for key := range s.pendingBlobClips {
		keys = append(keys, key)
	}
	s.fileListMu.Unlock()
	for _, key := range keys {
		_ = s.tryApplyBlobClip(ctx, key)
	}
}

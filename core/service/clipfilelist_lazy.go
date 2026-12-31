package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"time"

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

// LazyFileListEntry is the descriptor handed to a platform clipboard promise.
// It deliberately contains no bytes and no local path: those exist only after
// the user pastes and the transfer completes.
type LazyFileListEntry struct {
	Name string
	Size uint64
}

var errNotLazyFileList = errors.New("service: event is not a lazy file-list clipboard")

// handleLazyFileListClip stores the descriptor, relies on the platform to
// expose a promise on the clipboard, and ACKs the sender without downloading
// any file bytes. The user's later paste calls MaterializeFileList.
func (s *Service) handleLazyFileListClip(ctx context.Context, client hubClient, env envelope.Envelope,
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
	if err != nil && !errors.Is(err, localstore.ErrDuplicateEvent) {
		return err
	}
	eventID := ev.ID
	if eventID == "" {
		// InsertRemoteContent returns ErrDuplicateEvent without the row for an
		// already-known event. The descriptor is still processable from env.
		u, uerr := uuid.FromBytes(clip.EventID)
		if uerr != nil {
			return uerr
		}
		eventID = u.String()
	}
	eventKey := hex.EncodeToString(clip.EventID)
	p := &pendingFileList{
		eventKey: eventKey, eventID: eventID, clip: clip, env: env,
		key: append([]byte(nil), key...), client: client, entries: list.Entries, lazy: true,
	}
	s.fileListMu.Lock()
	if s.pendingFileLists == nil {
		s.pendingFileLists = make(map[string]*pendingFileList)
	}
	s.pendingFileLists[eventKey] = p
	s.fileListMu.Unlock()
	entries := make([]LazyFileListEntry, len(list.Entries))
	for i, e := range list.Entries {
		entries[i] = LazyFileListEntry{Name: e.Name, Size: e.Size}
	}
	if err := s.onLazyFileList(ctx, eventID, entries); err != nil {
		return s.failPendingFileList(ctx, p, "file-list descriptor could not be put on the clipboard")
	}
	appliedAtMs := s.now().UnixMilli()
	if err := s.store.MarkApplied(ctx, eventID, appliedAtMs); err != nil {
		return err
	}
	_ = s.guard.MarkSeen(ctx, p.env.GroupID, p.env.MsgID, p.clip.Origin, p.clip.Seq)
	_ = s.guard.RecordApplied(ctx, p.env.GroupID, p.clip.ContentID)
	if err := s.completeClipEnvelope(ctx, client, p.env, p.clip, p.key, clipboard.AckApplied, "", appliedAtMs); err != nil {
		return err
	}
	if s.onEvent != nil {
		if detail, err := s.store.GetEvent(ctx, eventID); err == nil {
			ev := detail.Event
			ev.ApplyState = 1
			ev.AppliedAtMs = appliedAtMs
			s.onEvent(ev)
		}
	}
	return nil
}

// deferLazyFileListOffer reports whether a companion FileOffer belongs to an
// unmaterialized lazy file-list clipboard. Such offers are accepted only after
// the user pastes (MaterializeFileList sends the FileAccept).
func (s *Service) deferLazyFileListOffer(transferID []byte) bool {
	s.fileListMu.Lock()
	defer s.fileListMu.Unlock()
	for _, p := range s.pendingFileLists {
		if !p.lazy || p.started {
			continue
		}
		for _, e := range p.entries {
			if bytes.Equal(e.TransferID, transferID) {
				return true
			}
		}
	}
	return false
}

// MaterializeFileList downloads all files of a lazy file-list clipboard event
// and returns their local paths in the original list order. It blocks until
// every file transfer is done, ctx expires or timeout elapses. Repeated and
// concurrent calls share one materialization.
func (s *Service) MaterializeFileList(ctx context.Context, eventID string, timeout time.Duration) ([]string, error) {
	if timeout <= 0 {
		timeout = 2 * time.Minute
	}
	s.fileListMu.Lock()
	var p *pendingFileList
	for _, candidate := range s.pendingFileLists {
		if candidate.eventID == eventID {
			p = candidate
			break
		}
	}
	if p == nil {
		s.fileListMu.Unlock()
		return nil, fmt.Errorf("service: file-list clipboard event %q is not pending", eventID)
	}
	if !p.lazy {
		s.fileListMu.Unlock()
		return nil, errNotLazyFileList
	}
	if p.materialized {
		out := append([]string(nil), p.paths...)
		s.fileListMu.Unlock()
		return out, nil
	}
	if p.started {
		s.fileListMu.Unlock()
		return s.waitMaterialized(ctx, p, timeout)
	}
	p.started = true
	entries := append([]filelist.Entry(nil), p.entries...)
	sender := append([]byte(nil), p.env.Sender...)
	epoch := p.env.Epoch
	s.fileListMu.Unlock()

	if err := s.startLazyFileListTransfers(ctx, entries, sender, p.env.GroupID, epoch); err != nil {
		s.fileListMu.Lock()
		p.started = false
		s.fileListMu.Unlock()
		return nil, err
	}
	return s.waitMaterialized(ctx, p, timeout)
}

func (s *Service) startLazyFileListTransfers(ctx context.Context,
	entries []filelist.Entry, sender, groupID []byte, epoch uint32) error {
	nowMs := s.now().UnixMilli()
	for _, entry := range entries {
		keyID := hex.EncodeToString(entry.TransferID)
		s.filesMu.Lock()
		exists := s.incomingFiles[keyID] != nil
		s.filesMu.Unlock()
		if exists {
			continue
		}
		offer, err := entry.Offer()
		if err != nil {
			return err
		}
		offer.ContentID = append([]byte(nil), entry.BlobID...)
		offer, err = s.withStoredFileKey(ctx, entry.TransferID, offer)
		if err != nil {
			return err
		}
		groupKey, keyErr := s.keys.GroupKey(groupID, epoch)
		if keyErr != nil {
			return keyErr
		}
		r, err := transfer.NewReceiver(transfer.ReceiverOptions{
			GroupKey: groupKey, Store: s.chunks,
			ExpectedEpoch: &epoch, Concurrency: 4,
		})
		corecrypto.Wipe(groupKey)
		if err != nil {
			return err
		}
		accept, err := r.HandleOffer(offer)
		if err != nil {
			return err
		}
		offerBytes, _ := persistedOfferBody(offer)
		state := &incomingFile{
			receiver: r, sender: append([]byte(nil), sender...),
			transferID: append([]byte(nil), entry.TransferID...),
			groupID:    append([]byte(nil), groupID...),
			record: localstore.Transfer{
				TransferID: append([]byte(nil), entry.TransferID...), Direction: localstore.TransferIn,
				State: localstore.TransferActive, Name: entry.Name, Size: entry.Size,
				Mime: entry.Mime, ManifestDigest: ids.ManifestID(entry.ManifestBytes),
				Manifest: append([]byte(nil), entry.ManifestBytes...), Offer: offerBytes,
				Sender: append([]byte(nil), sender...), GroupID: append([]byte(nil), groupID...),
				CreatedAtMs: nowMs, UpdatedAtMs: nowMs,
			},
		}
		s.filesMu.Lock()
		s.incomingFiles[keyID] = state
		s.filesMu.Unlock()
		if err := s.saveTransfer(ctx, state.record); err != nil {
			return err
		}
		if accept.Accept {
			body, err := accept.Encode()
			if err != nil {
				return err
			}
			if err := s.sendFileEnvelopeInGroup(ctx, groupID, sender, protocol.MsgFileAccept, body, "file", entry.TransferID); err != nil {
				return err
			}
		}
		s.activateIncoming(ctx, keyID, state)
	}
	return nil
}

func (s *Service) waitMaterialized(ctx context.Context, p *pendingFileList, timeout time.Duration) ([]string, error) {
	deadline := time.Now().Add(timeout)
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	for {
		paths := make([]string, len(p.entries))
		ready := true
		for i, entry := range p.entries {
			rec, err := s.store.GetTransfer(ctx, entry.TransferID)
			if err != nil {
				ready = false
				break
			}
			switch rec.State {
			case localstore.TransferDone:
				if rec.LocalPath == "" {
					ready = false
				} else if _, statErr := os.Stat(rec.LocalPath); statErr != nil {
					ready = false
				} else {
					paths[i] = rec.LocalPath
				}
			case localstore.TransferFailed, localstore.TransferCancelled:
				return nil, fmt.Errorf("service: file-list transfer ended in state %d: %s", rec.State, rec.Error)
			default:
				ready = false
			}
			if !ready {
				break
			}
		}
		if ready {
			s.fileListMu.Lock()
			p.paths = append([]string(nil), paths...)
			p.materialized = true
			p.started = false
			s.fileListMu.Unlock()
			return paths, nil
		}
		if !time.Now().Before(deadline) {
			return nil, fmt.Errorf("service: timed out waiting for lazy file-list clipboard to materialize")
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-ticker.C:
		}
	}
}

package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"fmt"

	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/transfer"
)

var errOutgoingGone = errors.New("service: outgoing file transfer is no longer active")

func (s *Service) currentHubClient() hubClient {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.client == nil || !s.connected {
		return nil
	}
	return s.client
}

// uploadOutgoing serializes one transfer's chunk upload loop. A second caller
// (ticker, FileAccept or eager SendFile) returns immediately when a loop is
// already active for the same transfer.
func (s *Service) uploadOutgoing(ctx context.Context, client hubClient, keyID string) error {
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	if out == nil {
		s.filesMu.Unlock()
		return errOutgoingGone
	}
	if out.uploading {
		s.filesMu.Unlock()
		return nil
	}
	out.uploading = true
	s.filesMu.Unlock()
	err := s.uploadOutgoingChunks(ctx, client, keyID)
	s.filesMu.Lock()
	if cur := s.outgoingFiles[keyID]; cur != nil {
		cur.uploading = false
	}
	s.filesMu.Unlock()
	return err
}

// uploadOutgoingChunks streams the encrypted chunks not yet reflected in the
// durable bytes_done prefix. It ignores receiver Have lists so that a resumed
// upload has a deterministic prefix: progress is always the sum of the first
// N manifest chunks.
func (s *Service) uploadOutgoingChunks(ctx context.Context, client hubClient, keyID string) error {
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	if out == nil {
		s.filesMu.Unlock()
		return errOutgoingGone
	}
	if out.prepared.Offer.Mode == transfer.ModeDrop {
		s.filesMu.Unlock()
		return s.uploadOutgoingDropUnion(ctx, client, keyID)
	}
	chunks := out.prepared.Manifest.Chunks
	transferID := append([]byte(nil), out.prepared.Offer.TransferID...)
	// FileAccept.Have is the receiver's durable, route-independent fact. It
	// applies to every drop mode, including after a LAN -> hub switch: upload
	// only chunks the receiver is missing (and let the server CAS Put be the
	// idempotent cross-target deduplicator).
	skipHave := true
	var have map[string]struct{}
	if skipHave {
		have = make(map[string]struct{}, len(out.have))
		for id := range out.have {
			have[id] = struct{}{}
		}
	}
	start, bytesDone := uploadedChunkPrefix(chunks, out.record.BytesDone)
	s.filesMu.Unlock()

	for i := start; i < len(chunks); i++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		s.filesMu.Lock()
		still := s.outgoingFiles[keyID] == out
		s.filesMu.Unlock()
		if !still {
			return errOutgoingGone
		}
		ref := chunks[i]
		if skipHave {
			if _, ok := have[string(ref.ChunkID)]; ok {
				// The receiver already has this content-addressed chunk. Count
				// it in the durable processed prefix so a restart resumes
				// after it instead of re-uploading it.
				bytesDone += int64(ref.PlainLen)
				if err := s.setOutgoingProgress(ctx, keyID, out, bytesDone); err != nil {
					return err
				}
				continue
			}
		}
		ciphertext, err := s.chunks.Get(ref.ChunkID)
		if err != nil {
			return fmt.Errorf("service: read chunk %d for upload: %w", i, err)
		}
		if len(ciphertext) != int(ref.Len)+corecrypto.TagSize {
			return fmt.Errorf("service: stored chunk %d is %d bytes, want %d", i, len(ciphertext), int(ref.Len)+corecrypto.TagSize)
		}
		cf := transfer.ChunkFrame{
			TransferID: append([]byte(nil), transferID...), Index: uint32(i),
			Offset: ref.Offset, ChunkLen: uint32(len(ciphertext)), Chunk: ciphertext,
		}
		if err := cf.Validate(); err != nil {
			return err
		}
		body, err := cf.Encode()
		if err != nil {
			return err
		}
		if err := client.SendChunkFrame(body); err != nil {
			return fmt.Errorf("service: upload chunk %d: %w", i, err)
		}
		bytesDone += int64(ref.PlainLen)
		if err := s.setOutgoingProgress(ctx, keyID, out, bytesDone); err != nil {
			return err
		}
	}
	return nil
}

// uploadOutgoingDropUnion uploads the union of chunks missing from every
// accepting non-terminal hub target. Each chunk id is sent at most once per
// process lifetime (CAS Put remains the durable idempotency boundary). The
// persisted transfer.bytes_done counts unique ciphertext plaintext bytes that
// were actually uploaded for this union.
func (s *Service) uploadOutgoingDropUnion(ctx context.Context, client hubClient, keyID string) error {
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	if out == nil {
		s.filesMu.Unlock()
		return errOutgoingGone
	}
	chunks := append([]manifest.ChunkRef(nil), out.prepared.Manifest.Chunks...)
	transferID := append([]byte(nil), out.record.TransferID...)
	haveByPeer := make(map[string]map[string]struct{}, len(out.haveByPeer))
	for peer, have := range out.haveByPeer {
		copyHave := make(map[string]struct{}, len(have))
		for id := range have {
			copyHave[id] = struct{}{}
		}
		haveByPeer[peer] = copyHave
	}
	uploaded := out.uploaded
	if uploaded == nil {
		uploaded = make(map[string]struct{})
		out.uploaded = uploaded
	}
	if len(uploaded) == 0 && out.record.BytesDone > 0 {
		// Restore the durable complete-prefix boundary after restart. Later
		// union progress may be non-prefix; CAS Put remains idempotent.
		var prefix int64
		for _, ref := range chunks {
			next := prefix + int64(ref.PlainLen)
			if next > out.record.BytesDone {
				break
			}
			uploaded[string(ref.ChunkID)] = struct{}{}
			prefix = next
		}
	}
	// Hold the map while checking membership but not across network IO.
	already := make(map[string]struct{}, len(uploaded))
	for id := range uploaded {
		already[id] = struct{}{}
	}
	s.filesMu.Unlock()

	targets, err := s.store.ListFileTargets(ctx, transferID)
	if err != nil {
		return err
	}
	accepted := make([]map[string]struct{}, 0, len(targets))
	hasTargets := len(targets) > 0
	refreshAccepted := func() (bool, error) {
		current, listErr := s.store.ListFileTargets(ctx, transferID)
		if listErr != nil {
			return false, listErr
		}
		accepted = accepted[:0]
		nonTerminal := 0
		for _, target := range current {
			if target.State.Terminal() {
				continue
			}
			nonTerminal += 1
			if target.Route != "hub" {
				continue
			}
			if have, ok := haveByPeer[string(target.PeerID)]; ok {
				accepted = append(accepted, have)
			}
		}
		return nonTerminal > 0, nil
	}
	if hasTargets {
		active, refreshErr := refreshAccepted()
		if refreshErr != nil {
			return refreshErr
		}
		if !active {
			// All recipients rejected/cancelled/expired. In particular do not
			// reinterpret an empty accepted set as the eager pre-accept case.
			return nil
		}
	}
	needsUpload := func(ref manifest.ChunkRef) bool {
		if len(accepted) == 0 {
			// Eager pre-Offer upload, or targets that have not accepted yet.
			return true
		}
		// Missing for at least one accepted target (union of missing sets).
		for _, have := range accepted {
			if _, ok := have[string(ref.ChunkID)]; !ok {
				return true
			}
		}
		return false
	}
	for i, ref := range chunks {
		if err := ctx.Err(); err != nil {
			return err
		}
		s.filesMu.Lock()
		stillActive := s.outgoingFiles[keyID] == out
		s.filesMu.Unlock()
		if !stillActive {
			return errOutgoingGone
		}
		if hasTargets {
			active, refreshErr := refreshAccepted()
			if refreshErr != nil {
				return refreshErr
			}
			if !active {
				return nil
			}
		}
		if !needsUpload(ref) {
			continue
		}
		if _, ok := already[string(ref.ChunkID)]; ok {
			continue
		}
		ciphertext, err := s.chunks.Get(ref.ChunkID)
		if err != nil {
			return fmt.Errorf("service: read chunk %d for upload: %w", i, err)
		}
		if len(ciphertext) != int(ref.Len)+corecrypto.TagSize {
			return fmt.Errorf("service: stored chunk %d is %d bytes, want %d", i, len(ciphertext), int(ref.Len)+corecrypto.TagSize)
		}
		cf := transfer.ChunkFrame{
			TransferID: bytes.Clone(transferID), Index: uint32(i),
			Offset: ref.Offset, ChunkLen: uint32(len(ciphertext)), Chunk: ciphertext,
		}
		body, err := cf.Encode()
		if err != nil {
			return err
		}
		if err := client.SendChunkFrame(body); err != nil {
			return fmt.Errorf("service: upload chunk %d: %w", i, err)
		}
		s.filesMu.Lock()
		uploaded[string(ref.ChunkID)] = struct{}{}
		var done int64
		for _, candidate := range chunks {
			if _, ok := uploaded[string(candidate.ChunkID)]; ok {
				done += int64(candidate.PlainLen)
			}
		}
		s.filesMu.Unlock()
		if err := s.setOutgoingProgress(ctx, keyID, out, done); err != nil {
			return err
		}
	}
	return nil
}

// uploadedChunkPrefix maps a persisted bytes_done to the number of manifest
// chunks already uploaded. bytes_done is always the sum of a complete prefix;
// a partial/malformed value resumes at the surrounding chunk boundary.
func uploadedChunkPrefix(chunks []manifest.ChunkRef, done int64) (int, int64) {
	if done <= 0 {
		return 0, 0
	}
	var total int64
	for i, ref := range chunks {
		next := total + int64(ref.PlainLen)
		if next > done {
			return i, total
		}
		total = next
	}
	return len(chunks), total
}

func (s *Service) setOutgoingProgress(ctx context.Context, keyID string, out *outgoingFile, bytesDone int64) error {
	nowMs := s.now().UnixMilli()
	s.filesMu.Lock()
	if bytesDone > int64(out.record.Size) {
		bytesDone = int64(out.record.Size)
	}
	if s.outgoingFiles[keyID] != out || bytesDone <= out.record.BytesDone {
		s.filesMu.Unlock()
		return nil
	}
	out.record.BytesDone = bytesDone
	out.record.UpdatedAtMs = nowMs
	transferID := append([]byte(nil), out.record.TransferID...)
	s.filesMu.Unlock()
	changed, err := s.store.UpdateTransferProgress(ctx, transferID, bytesDone, nowMs)
	if err != nil {
		return err
	}
	if changed && s.onTransferChanged != nil {
		s.onTransferChanged()
	}
	if changed {
		_ = s.store.TouchChunkRefsForTransfer(ctx, transferID, nowMs)
		_, _ = s.store.TouchAllFileTargetsProgress(ctx, transferID, nowMs)
	}
	return nil
}

// setOutgoingFileTargetProgress stores the independent LAN/explicit-progress
// counter for one recipient. Transfer-level bytes_done remains the union
// uploaded byte count for hub copies and cannot describe two LAN recipients
// that advance at different speeds.
func (s *Service) setOutgoingFileTargetProgress(ctx context.Context, transferID, peerID []byte, bytesDone int64) error {
	keyID := hex.EncodeToString(transferID)
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	size := int64(0)
	if out != nil {
		size = int64(out.record.Size)
	}
	s.filesMu.Unlock()
	if out == nil {
		return nil
	}
	if size > 0 && bytesDone > size {
		bytesDone = size
	}
	changed, err := s.store.SetFileTargetProgress(ctx, transferID, peerID, bytesDone, s.now().UnixMilli())
	if err != nil {
		return err
	}
	if changed && s.onTransferChanged != nil {
		s.onTransferChanged()
	}
	return nil
}

// retryFileTransfers is the periodic safety net for lazy uploads (after a
// disconnect/restart) and for receivers waiting for chunks that a lazy sender
// has not uploaded yet. It runs on its own goroutine, never on the read loop.
func (s *Service) retryFileTransfers(ctx context.Context) {
	if s.chunks == nil {
		return
	}
	s.expireStaleFileTargets(ctx)
	// Wake only targets whose durable next_try_ms is due. This is the sole
	// automatic retry path; terminal failed rows are never revived here.
	s.retryDuePreparedFileTargets(ctx, true)
	client := s.currentHubClient()
	s.filesMu.Lock()
	var uploadKeys []string
	for keyID, out := range s.outgoingFiles {
		if !s.isSharedGroupID(out.record.GroupID) {
			continue
		}
		if out.record.UploadPolicy == "lazy" && out.record.AcceptedAtMs > 0 &&
			!out.uploading && out.record.BytesDone < int64(out.record.Size) {
			uploadKeys = append(uploadKeys, keyID)
		}
	}
	states := make([]*incomingFile, 0, len(s.incomingFiles))
	for _, state := range s.incomingFiles {
		states = append(states, state)
	}
	s.filesMu.Unlock()

	if client != nil {
		for _, keyID := range uploadKeys {
			// A LAN accept also advances the shared AcceptedAtMs marker, but a
			// lazy hub upload may only start after a target actually chose the
			// hub route (and reported Have there). During a midstream LAN
			// attempt the target is still route=lan, so the ticker must not
			// race ahead and upload to the server.
			transferID, decodeErr := hex.DecodeString(keyID)
			if decodeErr != nil {
				continue
			}
			targets, listErr := s.store.ListFileTargets(ctx, transferID)
			if listErr != nil {
				continue
			}
			hubTarget := false
			for _, target := range targets {
				if !target.State.Terminal() && target.Route == "hub" {
					hubTarget = true
					break
				}
			}
			if !hubTarget {
				continue
			}
			if err := s.uploadOutgoing(ctx, client, keyID); err != nil && !errors.Is(err, errOutgoingGone) {
				s.logger.Debug("lazy file upload retry failed", "transfer_id", keyID, "error", err)
			}
		}
	}
	nowMs := s.now().UnixMilli()
	for _, state := range states {
		// Only started transfers are eligible; queued ones wait for a free
		// concurrency slot (pumpIncomingQueue starts them). Retries also back
		// off per transfer so a slow link or a lazy sender is not flooded with
		// repeated ChunkFetch requests for the same missing chunks.
		if !s.incomingChunkRetryDue(state, nowMs) {
			continue
		}
		if err := s.requestMissingChunks(ctx, state.transferID, state); err != nil {
			s.logger.Debug("file chunk fetch retry failed", "error", err)
		}
	}
}

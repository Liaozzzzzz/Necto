package service

import (
	"context"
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
	chunks := out.prepared.Manifest.Chunks
	transferID := append([]byte(nil), out.prepared.Offer.TransferID...)
	skipHave := out.prepared.Offer.Mode != transfer.ModeDrop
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
	return nil
}

// retryFileTransfers is the periodic safety net for lazy uploads (after a
// disconnect/restart) and for receivers waiting for chunks that a lazy sender
// has not uploaded yet. It runs on its own goroutine, never on the read loop.
func (s *Service) retryFileTransfers(ctx context.Context) {
	if s.chunks == nil {
		return
	}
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

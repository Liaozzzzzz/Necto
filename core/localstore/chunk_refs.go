package localstore

import (
	"context"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/ids"
)

// ChunkRef is one durable transfer -> ciphertext-chunk reference. SizeBytes is
// the on-disk ciphertext size (including the AEAD tag). References are retained
// after a transfer becomes terminal; the owning transfer's state decides
// whether the reference protects the chunk from spool cleanup.
type ChunkRef struct {
	TransferID       []byte
	ChunkID          []byte
	SizeBytes        int64
	CreatedAtMs      int64
	LastProgressAtMs int64
}

// Validate checks the fixed-size identities and accounting fields.
func (r ChunkRef) Validate() error {
	if len(r.TransferID) != ids.TransferIDSize {
		return fmt.Errorf("localstore: chunk ref transfer_id is %d bytes", len(r.TransferID))
	}
	if len(r.ChunkID) != ids.ChunkIDSize {
		return fmt.Errorf("localstore: chunk ref chunk_id is %d bytes", len(r.ChunkID))
	}
	if r.SizeBytes <= 0 {
		return errors.New("localstore: chunk ref size_bytes must be positive")
	}
	if r.CreatedAtMs <= 0 || r.LastProgressAtMs <= 0 {
		return errors.New("localstore: chunk ref timestamps must be positive")
	}
	return nil
}

// AddChunkRefs records transfer-owned chunks in one transaction. Re-adding the
// same (transfer_id, chunk_id) updates its progress timestamp without changing
// its original creation time or size.
func (s *Store) AddChunkRefs(ctx context.Context, refs []ChunkRef) error {
	if len(refs) == 0 {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("localstore: store is closed")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin chunk refs: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for i, ref := range refs {
		if err := ref.Validate(); err != nil {
			return fmt.Errorf("localstore: chunk ref %d: %w", i, err)
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO chunk_refs(transfer_id, chunk_id, size_bytes, created_at_ms, last_progress_at_ms)
			VALUES (?,?,?,?,?)
			ON CONFLICT(transfer_id, chunk_id) DO UPDATE SET
				size_bytes = excluded.size_bytes,
				last_progress_at_ms = MAX(chunk_refs.last_progress_at_ms, excluded.last_progress_at_ms)`,
			ref.TransferID, ref.ChunkID, ref.SizeBytes, ref.CreatedAtMs, ref.LastProgressAtMs)
		if err != nil {
			return fmt.Errorf("localstore: add chunk ref %d: %w", i, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit chunk refs: %w", err)
	}
	return nil
}

// ListChunkRefs returns all references for transferID in chunk-id order.
func (s *Store) ListChunkRefs(ctx context.Context, transferID []byte) ([]ChunkRef, error) {
	if len(transferID) != ids.TransferIDSize {
		return nil, errors.New("localstore: invalid chunk ref transfer id")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT transfer_id, chunk_id, size_bytes, created_at_ms, last_progress_at_ms
		  FROM chunk_refs WHERE transfer_id = ? ORDER BY chunk_id`, transferID)
	if err != nil {
		return nil, fmt.Errorf("localstore: list chunk refs: %w", err)
	}
	defer rows.Close()
	out := make([]ChunkRef, 0)
	for rows.Next() {
		var ref ChunkRef
		if err := rows.Scan(&ref.TransferID, &ref.ChunkID, &ref.SizeBytes,
			&ref.CreatedAtMs, &ref.LastProgressAtMs); err != nil {
			return nil, fmt.Errorf("localstore: scan chunk ref: %w", err)
		}
		out = append(out, ref)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read chunk refs: %w", err)
	}
	return out, nil
}

// TouchChunkRefs advances the last-progress timestamp for refs owned by a
// non-terminal transfer. It is called on chunk acknowledgements/progress.
func (s *Store) TouchChunkRefs(ctx context.Context, transferID []byte, chunkIDs [][]byte, nowMs int64) error {
	if len(transferID) != ids.TransferIDSize || nowMs <= 0 {
		return errors.New("localstore: invalid chunk ref progress update")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("localstore: store is closed")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin touch chunk refs: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, id := range chunkIDs {
		if len(id) != ids.ChunkIDSize {
			return errors.New("localstore: invalid chunk id")
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE chunk_refs SET last_progress_at_ms = MAX(last_progress_at_ms, ?)
			 WHERE transfer_id = ? AND chunk_id = ?
			   AND EXISTS (SELECT 1 FROM transfers t WHERE t.transfer_id = chunk_refs.transfer_id AND t.state IN (0,1))`,
			nowMs, transferID, id); err != nil {
			return fmt.Errorf("localstore: touch chunk ref: %w", err)
		}
	}
	return tx.Commit()
}

// TouchChunkRefsForTransfer advances the effective-progress timestamp for
// every chunk reference owned by one transfer. It is called on throttled
// transfer-level progress (bytes_done), so a long active upload is not
// mistaken for stale churn by the sliding TTL.
func (s *Store) TouchChunkRefsForTransfer(ctx context.Context, transferID []byte, nowMs int64) error {
	if len(transferID) != ids.TransferIDSize || nowMs <= 0 {
		return errors.New("localstore: invalid chunk ref transfer progress")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("localstore: store is closed")
	}
	if _, err := s.db.ExecContext(ctx, `
		UPDATE chunk_refs SET last_progress_at_ms = MAX(last_progress_at_ms, ?)
		 WHERE transfer_id = ?
		   AND EXISTS (SELECT 1 FROM transfers t WHERE t.transfer_id = chunk_refs.transfer_id AND t.state IN (0,1))`,
		nowMs, transferID); err != nil {
		return fmt.Errorf("localstore: touch transfer chunk refs: %w", err)
	}
	return nil
}

// ChunkSpoolRef is the cleanup view of a chunk reference. Terminal is true
// when the referencing transfer is in delivered/rejected/failed/cancelled.
type ChunkSpoolRef struct {
	ChunkID          []byte
	SizeBytes        int64
	LastProgressAtMs int64
	TransferID       []byte
	Terminal         bool
	// TransferFound is false for an orphaned reference whose transfer row was
	// pruned. Such a reference is reclaimable after the orphan grace period.
	TransferFound bool
}

// ListChunkSpoolRefs returns every ledger reference, including terminal ones,
// ordered by chunk id and transfer id. Callers deduplicate by ChunkID when
// computing unique-spool occupancy and aggregate protection: a chunk is
// protected if any reference is non-terminal.
func (s *Store) ListChunkSpoolRefs(ctx context.Context) ([]ChunkSpoolRef, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT c.chunk_id, c.size_bytes, c.last_progress_at_ms, c.transfer_id,
		       CASE
		         WHEN t.transfer_id IS NULL THEN 1
		         WHEN t.state NOT IN (0,1) THEN 1
		         WHEN EXISTS (SELECT 1 FROM file_targets f WHERE f.transfer_id = c.transfer_id)
		          AND NOT EXISTS (
		            SELECT 1 FROM file_targets f
		             WHERE f.transfer_id = c.transfer_id AND f.state IN (0,1)
		          ) THEN 1
		         ELSE 0
		       END,
		       t.transfer_id IS NOT NULL
		  FROM chunk_refs c LEFT JOIN transfers t ON t.transfer_id = c.transfer_id
		 ORDER BY c.chunk_id, c.transfer_id`)
	if err != nil {
		return nil, fmt.Errorf("localstore: list chunk spool refs: %w", err)
	}
	defer rows.Close()
	out := make([]ChunkSpoolRef, 0)
	for rows.Next() {
		var ref ChunkSpoolRef
		var terminal, found int
		if err := rows.Scan(&ref.ChunkID, &ref.SizeBytes, &ref.LastProgressAtMs,
			&ref.TransferID, &terminal, &found); err != nil {
			return nil, fmt.Errorf("localstore: scan chunk spool ref: %w", err)
		}
		ref.Terminal = terminal != 0
		ref.TransferFound = found != 0
		out = append(out, ref)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read chunk spool refs: %w", err)
	}
	return out, nil
}

// DeleteChunkRefs removes all ledger rows for a chunk after its ciphertext was
// physically deleted from the spool. It deliberately has no transfer-scoped
// variant: a shared chunk must only be removed once no reference remains.
func (s *Store) DeleteChunkRefs(ctx context.Context, chunkID []byte) (int64, error) {
	if len(chunkID) != ids.ChunkIDSize {
		return 0, errors.New("localstore: invalid chunk id")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM chunk_refs WHERE chunk_id = ?`, chunkID)
	if err != nil {
		return 0, fmt.Errorf("localstore: delete chunk refs: %w", err)
	}
	return res.RowsAffected()
}

// ProtectedChunkIDs returns the set of chunks referenced by any non-terminal
// transfer. A missing transfer row is treated as terminal by
// ListChunkSpoolRefs; this method only returns affirmative protection.
func (s *Store) ProtectedChunkIDs(ctx context.Context) (map[string]struct{}, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT DISTINCT c.chunk_id FROM chunk_refs c
		  JOIN transfers t ON t.transfer_id = c.transfer_id
		 WHERE t.state IN (0,1)
		   AND NOT (
		     EXISTS (SELECT 1 FROM file_targets f WHERE f.transfer_id = t.transfer_id)
		     AND NOT EXISTS (
		       SELECT 1 FROM file_targets f
		        WHERE f.transfer_id = t.transfer_id AND f.state IN (0,1)
		     )
		   )`)
	if err != nil {
		return nil, fmt.Errorf("localstore: list protected chunks: %w", err)
	}
	defer rows.Close()
	out := make(map[string]struct{})
	for rows.Next() {
		var id []byte
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("localstore: scan protected chunk: %w", err)
		}
		out[string(id)] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read protected chunks: %w", err)
	}
	return out, nil
}

package localstore

import (
	"context"
	"fmt"
	"time"
)

// DefaultLedgerRetentionDays is how long settled outbox, delivery and
// KeyGrant rows are kept for the history/audit UI after they reach a terminal
// state. The encrypted envelope bodies are the bulk of the database, so
// without this sweep the local store only ever grows.
const DefaultLedgerRetentionDays = 30

// PruneSettledLedgers deletes terminal rows that were settled before
// cutoffMs. Pending rows (still waiting for an ack or retry) are never
// touched, so an in-flight delivery cannot lose its envelope body.
func (s *Store) PruneSettledLedgers(ctx context.Context, cutoffMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, fmt.Errorf("localstore: store is closed")
	}
	var total int64
	res, err := s.db.ExecContext(ctx,
		`DELETE FROM outbox WHERE state IN (2, 3, 4) AND created_at_ms < ?`, cutoffMs)
	if err != nil {
		return total, fmt.Errorf("localstore: prune outbox: %w", err)
	}
	n, _ := res.RowsAffected()
	total += n

	res, err = s.db.ExecContext(ctx, `
		DELETE FROM deliveries
		 WHERE state IN (2, 3, 4, 5, 6, 7) AND updated_at_ms < ?`, cutoffMs)
	if err != nil {
		return total, fmt.Errorf("localstore: prune deliveries: %w", err)
	}
	n, _ = res.RowsAffected()
	total += n

	res, err = s.db.ExecContext(ctx, `
		DELETE FROM key_grants_out
		 WHERE state IN (1, 2) AND created_at_ms < ?`, cutoffMs)
	if err != nil {
		return total, fmt.Errorf("localstore: prune key grants: %w", err)
	}
	n, _ = res.RowsAffected()
	total += n
	return total, nil
}

// LedgerCutoff returns the prune cutoff for a retention window.
func LedgerCutoff(nowMs int64, retentionDays int) int64 {
	if retentionDays <= 0 {
		retentionDays = DefaultLedgerRetentionDays
	}
	return nowMs - int64(time.Duration(retentionDays)*24*time.Hour/time.Millisecond)
}

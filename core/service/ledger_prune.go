package service

import (
	"context"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
)

// ledgerPruneInterval is how often settled outbox/delivery/KeyGrant rows
// are removed from the local store. The rows are only kept for the history
// UI; their encrypted payload bodies dominate database growth.
const ledgerPruneInterval = 24 * time.Hour

// pruneSettledLedgers removes terminal ledger rows older than the retention
// window. It runs at most once per interval per process so the retry sweep
// does not turn into a periodic full-table delete.
func (s *Service) pruneSettledLedgers(ctx context.Context) {
	s.ledgerPruneMu.Lock()
	if s.lastLedgerPruneMs != 0 && s.now().Sub(time.UnixMilli(s.lastLedgerPruneMs)) < ledgerPruneInterval {
		s.ledgerPruneMu.Unlock()
		return
	}
	s.lastLedgerPruneMs = s.now().UnixMilli()
	s.ledgerPruneMu.Unlock()

	cutoff := localstore.LedgerCutoff(s.now().UnixMilli(), 0)
	n, err := s.store.PruneSettledLedgers(ctx, cutoff)
	if err != nil {
		s.logger.Debug("prune settled ledgers failed", "error", err)
		return
	}
	if n > 0 {
		s.logger.Debug("pruned settled ledger rows", "count", n)
	}
	// Item-layer expiry cleanup: tombstones outlive the maximum message TTL,
	// pending states expire with their copy TTL, and action dedupe rows follow
	// the same retention as settled ledgers.
	nowMs := s.now().UnixMilli()
	if _, err := s.store.PruneTombstones(ctx, nowMs); err != nil {
		s.logger.Debug("prune tombstones failed", "error", err)
	}
	if _, err := s.store.PrunePendingItemStates(ctx, nowMs); err != nil {
		s.logger.Debug("prune pending item states failed", "error", err)
	}
	if _, err := s.store.PruneItemActions(ctx, cutoff); err != nil {
		s.logger.Debug("prune item actions failed", "error", err)
	}
}

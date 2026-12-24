package sync

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/localstore"
)

// ErrBadDurableGuard means a durable guard was configured without a store.
var ErrBadDurableGuard = errors.New("sync: invalid durable guard")

// DurableGuardOptions configures DurableGuard. Zero TTLs select the defaults
// from clipboard (60 s applied / 8 days seen).
type DurableGuardOptions struct {
	SelfDeviceID []byte
	Store        *localstore.Store
	Now          func() int64
	AppliedTTLMs int64
	SeenTTLMs    int64
}

// DurableGuard layers the in-memory clipboard.LoopGuard with the persistent
// seen_messages / applied_fingerprints tables in localstore. Evaluate checks
// memory first (fast path, self-origin ordering), then the database.
type DurableGuard struct {
	mu         sync.Mutex
	self       []byte
	mem        map[string]*clipboard.LoopGuard
	opts       DurableGuardOptions
	store      *localstore.Store
	now        func() int64
	appliedTTL int64
	seenTTL    int64
}

// NewDurableGuard creates a guard over an already-open local store.
func NewDurableGuard(opts DurableGuardOptions) (*DurableGuard, error) {
	if opts.Store == nil {
		return nil, fmt.Errorf("%w: nil store", ErrBadDurableGuard)
	}
	now := opts.Now
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	appliedTTL := opts.AppliedTTLMs
	if appliedTTL == 0 {
		appliedTTL = clipboard.DefaultAppliedTTLMs
	}
	seenTTL := opts.SeenTTLMs
	if seenTTL == 0 {
		seenTTL = clipboard.DefaultSeenTTLMs
	}
	self := append([]byte(nil), opts.SelfDeviceID...)
	mem, err := clipboard.NewLoopGuard(clipboard.LoopGuardOptions{
		SelfDeviceID: self, Now: now,
		AppliedTTLMs: appliedTTL, SeenTTLMs: seenTTL,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadDurableGuard, err)
	}
	return &DurableGuard{self: self, mem: map[string]*clipboard.LoopGuard{"": mem},
		opts: opts, store: opts.Store, now: now, appliedTTL: appliedTTL, seenTTL: seenTTL}, nil
}

func (g *DurableGuard) guardFor(groupID []byte) (*clipboard.LoopGuard, error) {
	key := string(groupID)
	g.mu.Lock()
	defer g.mu.Unlock()
	if lg, ok := g.mem[key]; ok {
		return lg, nil
	}
	lg, err := clipboard.NewLoopGuard(clipboard.LoopGuardOptions{
		SelfDeviceID: g.self, Now: g.now, AppliedTTLMs: g.appliedTTL, SeenTTLMs: g.seenTTL,
	})
	if err != nil {
		return nil, err
	}
	g.mem[key] = lg
	return lg, nil
}

// Evaluate applies the anti-loop checks: self origin, in-memory dedupe,
// persistent msg_id dedupe, then persistent applied-fingerprint check.
func (g *DurableGuard) Evaluate(ctx context.Context, groupID, msgID, origin, contentID []byte, seq uint64) (clipboard.Decision, error) {
	mem, err := g.guardFor(groupID)
	if err != nil {
		return clipboard.DecisionAccept, err
	}
	decision, err := mem.Evaluate(msgID, origin, contentID, seq)
	if err != nil || decision != clipboard.DecisionAccept {
		return decision, err
	}
	now := g.now()
	seen, err := g.store.HasGroupSeen(ctx, groupID, msgID, now)
	if err != nil {
		return clipboard.DecisionAccept, err
	}
	if seen {
		return clipboard.DecisionDuplicate, nil
	}
	fp := clipboard.AppliedFingerprint(contentID)
	applied, err := g.store.HasAppliedFingerprint(ctx, fp[:], now)
	if err != nil {
		return clipboard.DecisionAccept, err
	}
	if applied {
		return clipboard.DecisionRecentlyApplied, nil
	}
	return clipboard.DecisionAccept, nil
}

// MarkSeen writes both in-memory keys and the persistent msg_id row.
func (g *DurableGuard) MarkSeen(ctx context.Context, groupID, msgID, origin []byte, seq uint64) error {
	mem, err := g.guardFor(groupID)
	if err != nil {
		return err
	}
	if err := mem.MarkSeen(msgID, origin, seq); err != nil {
		return err
	}
	now := g.now()
	return g.store.RecordGroupSeen(ctx, groupID, msgID, now, now+g.seenTTL)
}

// RecordApplied records a recently applied content fingerprint in memory and
// in localstore.
func (g *DurableGuard) RecordApplied(ctx context.Context, groupID, contentID []byte) error {
	mem, err := g.guardFor(groupID)
	if err != nil {
		return err
	}
	if err := mem.RecordApplied(contentID); err != nil {
		return err
	}
	fp := clipboard.AppliedFingerprint(contentID)
	return g.store.RecordAppliedFingerprint(ctx, fp[:], contentID, g.now()+g.appliedTTL)
}

// Cleanup prunes expired persistent rows and returns how many rows were deleted
// from each table.
func (g *DurableGuard) Cleanup(ctx context.Context) (seen, applied int64, err error) {
	now := g.now()
	seen, err = g.store.PruneSeen(ctx, now)
	if err != nil {
		return 0, 0, err
	}
	applied, err = g.store.PruneAppliedFingerprints(ctx, now)
	if err != nil {
		return seen, 0, err
	}
	return seen, applied, nil
}

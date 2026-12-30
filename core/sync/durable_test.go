package sync

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
)

var testGroup = seq(0x33, 16)

func openSyncStore(t *testing.T) *localstore.Store {
	t.Helper()
	st, err := localstore.Open(context.Background(), filepath.Join(t.TempDir(), "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func newDurable(t *testing.T, st *localstore.Store, now *int64) *DurableGuard {
	t.Helper()
	g, err := NewDurableGuard(DurableGuardOptions{
		SelfDeviceID: seq(0x10, 16), Store: st,
		Now: func() int64 { return *now },
	})
	if err != nil {
		t.Fatal(err)
	}
	return g
}

func TestDurableGuardSeenPersistsAcrossGuards(t *testing.T) {
	ctx := context.Background()
	st := openSyncStore(t)
	var now int64 = 1_000_000
	g := newDurable(t, st, &now)
	msgID := seq(1, 16)
	origin := seq(0x20, 16)
	contentID := ids.ContentID(0, []byte("hello"))

	d, err := g.Evaluate(ctx, testGroup, msgID, origin, contentID, 1)
	if err != nil || d != clipboard.DecisionAccept {
		t.Fatalf("fresh Evaluate = %v, %v", d, err)
	}
	if err := g.MarkSeen(ctx, testGroup, msgID, origin, 1); err != nil {
		t.Fatal(err)
	}
	if d, _ := g.Evaluate(ctx, testGroup, msgID, origin, contentID, 1); d != clipboard.DecisionDuplicate {
		t.Fatalf("in-memory duplicate = %v", d)
	}
	// A new guard with an empty in-memory map still finds the persistent row.
	g2 := newDurable(t, st, &now)
	if d, err := g2.Evaluate(ctx, testGroup, msgID, origin, contentID, 1); err != nil || d != clipboard.DecisionDuplicate {
		t.Fatalf("persistent duplicate = %v, %v", d, err)
	}
	// At TTL expiry the persistent row no longer matches.
	now += clipboard.DefaultSeenTTLMs
	if d, err := g2.Evaluate(ctx, testGroup, msgID, origin, contentID, 1); err != nil || d != clipboard.DecisionAccept {
		t.Fatalf("expired seen row = %v, %v", d, err)
	}
}

func TestDurableGuardAppliedFingerprintPersists(t *testing.T) {
	ctx := context.Background()
	st := openSyncStore(t)
	var now int64 = 2_000_000
	contentID := ids.ContentID(0, []byte("hello"))
	g := newDurable(t, st, &now)
	if err := g.RecordApplied(ctx, testGroup, contentID); err != nil {
		t.Fatal(err)
	}
	g2 := newDurable(t, st, &now)
	if d, err := g2.Evaluate(ctx, testGroup, seq(2, 16), seq(0x20, 16), contentID, 2); err != nil || d != clipboard.DecisionRecentlyApplied {
		t.Fatalf("persistent applied fingerprint = %v, %v", d, err)
	}
	now += clipboard.DefaultAppliedTTLMs
	if d, err := g2.Evaluate(ctx, testGroup, seq(3, 16), seq(0x20, 16), contentID, 3); err != nil || d != clipboard.DecisionAccept {
		t.Fatalf("expired applied fingerprint = %v, %v", d, err)
	}
}

func TestDurableGuardSelfOriginAndCleanup(t *testing.T) {
	ctx := context.Background()
	st := openSyncStore(t)
	var now int64 = 3_000_000
	g := newDurable(t, st, &now)
	// Self origin is rejected before any store lookup, even with junk ids.
	if d, err := g.Evaluate(ctx, testGroup, nil, seq(0x10, 16), nil, 0); err != nil || d != clipboard.DecisionSelfOrigin {
		t.Fatalf("self origin = %v, %v", d, err)
	}
	if err := g.MarkSeen(ctx, testGroup, seq(1, 16), seq(0x20, 16), 1); err != nil {
		t.Fatal(err)
	}
	if err := g.RecordApplied(ctx, testGroup, ids.ContentID(0, []byte("hello"))); err != nil {
		t.Fatal(err)
	}
	now += clipboard.DefaultSeenTTLMs + clipboard.DefaultAppliedTTLMs + 1
	seen, applied, err := g.Cleanup(ctx)
	if err != nil || seen != 1 || applied != 1 {
		t.Fatalf("Cleanup = %d seen, %d applied, %v", seen, applied, err)
	}
	if seen, applied, err := g.Cleanup(ctx); err != nil || seen != 0 || applied != 0 {
		t.Fatalf("second Cleanup = %d, %d, %v", seen, applied, err)
	}
}

func TestNewDurableGuardValidation(t *testing.T) {
	if _, err := NewDurableGuard(DurableGuardOptions{SelfDeviceID: seq(1, 16)}); !errors.Is(err, ErrBadDurableGuard) {
		t.Error("nil store accepted")
	}
	st := openSyncStore(t)
	if _, err := NewDurableGuard(DurableGuardOptions{SelfDeviceID: make([]byte, 15), Store: st}); err == nil {
		t.Error("short self device_id accepted")
	}
	if _, err := NewDurableGuard(DurableGuardOptions{SelfDeviceID: seq(1, 16), Store: st, SeenTTLMs: -1}); err == nil {
		t.Error("negative TTL accepted")
	}
	// The default-clock variant constructs successfully when Now is nil.
	if _, err := NewDurableGuard(DurableGuardOptions{SelfDeviceID: seq(1, 16), Store: st}); err != nil {
		t.Fatalf("default clock: %v", err)
	}
}

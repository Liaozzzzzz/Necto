package clipboard

import (
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
)

func newTestGuard(t *testing.T, now *int64) *LoopGuard {
	t.Helper()
	g, err := NewLoopGuard(LoopGuardOptions{
		SelfDeviceID: seq(0x10, 16),
		Now:          func() int64 { return *now },
	})
	if err != nil {
		t.Fatal(err)
	}
	return g
}

func TestNewLoopGuardValidation(t *testing.T) {
	if _, err := NewLoopGuard(LoopGuardOptions{SelfDeviceID: make([]byte, 15)}); !errors.Is(err, ErrBadLoopGuard) {
		t.Error("short self id accepted")
	}
	if _, err := NewLoopGuard(LoopGuardOptions{SelfDeviceID: seq(1, 16), AppliedTTLMs: -1}); !errors.Is(err, ErrBadLoopGuard) {
		t.Error("negative TTL accepted")
	}
	g, err := NewLoopGuard(LoopGuardOptions{SelfDeviceID: seq(1, 16)})
	if err != nil || g.appliedTTL != DefaultAppliedTTLMs || g.seenTTL != DefaultSeenTTLMs {
		t.Fatalf("defaults not applied: %+v, %v", g, err)
	}
}

func TestLoopGuardSelfOriginIsCheckedFirst(t *testing.T) {
	var now int64 = 1_000_000
	g := newTestGuard(t, &now)
	// Even malformed message/content ids must be dropped by the origin check.
	got, err := g.Evaluate(nil, seq(0x10, 16), nil, 0)
	if err != nil || got != DecisionSelfOrigin {
		t.Fatalf("Evaluate(self origin) = %v, %v; want self_origin", got, err)
	}
	if _, err := g.Evaluate(nil, seq(0x11, 16), nil, 0); !errors.Is(err, ErrBadLoopGuard) {
		t.Errorf("malformed non-self message error = %v, want ErrBadLoopGuard", err)
	}
	if got, err := g.Evaluate(seq(1, 16), seq(0x11, 16), make([]byte, 31), 0); !errors.Is(err, ErrBadLoopGuard) {
		t.Errorf("short content id error = %v (decision %v)", err, got)
	}
	if DecisionAccept.String() != "accept" || DecisionSelfOrigin.String() != "self_origin" {
		t.Error("unexpected Decision.String")
	}
}

func TestLoopGuardDedupeAndTTL(t *testing.T) {
	var now int64 = 1_000_000
	g := newTestGuard(t, &now)
	origin := seq(0x20, 16)
	msgID := seq(0x30, 16)
	contentID := ids.ContentID(0, []byte("hello"))
	if got, err := g.Evaluate(msgID, origin, contentID, 1); err != nil || got != DecisionAccept {
		t.Fatalf("fresh Evaluate = %v, %v", got, err)
	}
	if err := g.MarkSeen(msgID, origin, 1); err != nil {
		t.Fatal(err)
	}
	if got, _ := g.Evaluate(msgID, seq(0x21, 16), contentID, 99); got != DecisionDuplicate {
		t.Errorf("same msg_id = %v, want duplicate", got)
	}
	if got, _ := g.Evaluate(seq(0x31, 16), origin, contentID, 1); got != DecisionDuplicate {
		t.Errorf("same origin+seq = %v, want duplicate", got)
	}
	// Different origin with the same seq is not a duplicate.
	if got, _ := g.Evaluate(seq(0x32, 16), seq(0x21, 16), contentID, 1); got != DecisionAccept {
		t.Errorf("different origin+seq = %v, want accept", got)
	}
	// Exactly at expiry the entry no longer matches.
	now += DefaultSeenTTLMs
	if got, _ := g.Evaluate(msgID, origin, contentID, 1); got != DecisionAccept {
		t.Errorf("expired seen entry = %v, want accept", got)
	}
	if err := g.MarkSeen(msgID[:15], origin, 1); !errors.Is(err, ErrBadLoopGuard) {
		t.Error("short msg_id accepted by MarkSeen")
	}
}

func TestLoopGuardAppliedFingerprint(t *testing.T) {
	var now int64 = 1_000_000
	g := newTestGuard(t, &now)
	contentID := ids.ContentID(0, []byte("hello"))
	fp := AppliedFingerprint(contentID)
	if want := crypto.Hash([]byte("necto/1/applied"), contentID); fp != want {
		t.Fatal("AppliedFingerprint does not match documented formula")
	}
	if err := g.RecordApplied(contentID); err != nil {
		t.Fatal(err)
	}
	if got, _ := g.Evaluate(seq(1, 16), seq(0x20, 16), contentID, 1); got != DecisionRecentlyApplied {
		t.Errorf("recently applied content = %v, want recently_applied", got)
	}
	otherKind := ids.ContentID(1, []byte("hello"))
	if got, _ := g.Evaluate(seq(2, 16), seq(0x20, 16), otherKind, 2); got != DecisionAccept {
		t.Errorf("same bytes with a different kind = %v, want accept", got)
	}
	now += DefaultAppliedTTLMs
	if got, _ := g.Evaluate(seq(3, 16), seq(0x20, 16), contentID, 3); got != DecisionAccept {
		t.Errorf("expired applied fingerprint = %v, want accept", got)
	}
}

func TestLoopGuardSeenBeatsAppliedFingerprint(t *testing.T) {
	var now int64 = 1_000_000
	g := newTestGuard(t, &now)
	origin := seq(0x20, 16)
	msgID := seq(0x30, 16)
	contentID := ids.ContentID(0, []byte("hello"))
	if err := g.MarkSeen(msgID, origin, 7); err != nil {
		t.Fatal(err)
	}
	if err := g.RecordApplied(contentID); err != nil {
		t.Fatal(err)
	}
	if got, _ := g.Evaluate(msgID, origin, contentID, 7); got != DecisionDuplicate {
		t.Errorf("seen+applied decision = %v, want duplicate (seen checked first)", got)
	}
}

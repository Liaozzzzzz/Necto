package clipboard

import (
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
)

// ErrBadLoopGuard means a loop-guard input has the wrong length.
var ErrBadLoopGuard = errors.New("clipboard: invalid loop guard input")

const (
	// DefaultAppliedTTLMs is the in-memory "recently applied" fingerprint TTL.
	DefaultAppliedTTLMs = 60_000
	// DefaultSeenTTLMs is at least the 7-day clip queue TTL plus 24 hours.
	DefaultSeenTTLMs = 8 * 24 * 60 * 60 * 1000
)

// Decision is the result of the anti-loop/idempotence checks for one incoming
// ClipPut. The rules are applied in this order: self origin, seen (msg_id or
// origin+seq), recently applied fingerprint.
type Decision int

const (
	DecisionAccept Decision = iota
	DecisionSelfOrigin
	DecisionDuplicate
	DecisionRecentlyApplied
)

func (d Decision) String() string {
	switch d {
	case DecisionAccept:
		return "accept"
	case DecisionSelfOrigin:
		return "self_origin"
	case DecisionDuplicate:
		return "duplicate"
	case DecisionRecentlyApplied:
		return "recently_applied"
	default:
		return fmt.Sprintf("unknown(%d)", int(d))
	}
}

// AppliedFingerprint is BLAKE3("necto/1/applied" ‖ content_id).
func AppliedFingerprint(contentID []byte) [32]byte {
	return crypto.Hash([]byte("necto/1/applied"), contentID)
}

type originSeqKey struct {
	origin [ids.DeviceIDSize]byte
	seq    uint64
}

// LoopGuardOptions configures an in-memory LoopGuard. Zero TTLs select the
// documented defaults; a zero Now uses the wall clock in Unix milliseconds.
type LoopGuardOptions struct {
	SelfDeviceID []byte
	Now          func() int64
	AppliedTTLMs int64
	SeenTTLMs    int64
}

// LoopGuard tracks the in-memory parts of clipboard anti-loop protection:
// recently applied content fingerprints (60 s) and seen message/origin-sequence
// keys (8 days by default). It does not perform IO; callers persist the
// long-lived seen table separately if needed.
type LoopGuard struct {
	self       [ids.DeviceIDSize]byte
	now        func() int64
	appliedTTL int64
	seenTTL    int64

	mu        sync.Mutex
	applied   map[[32]byte]int64
	seenMsg   map[[16]byte]int64
	seenSeq   map[originSeqKey]int64
	lastSweep int64
}

// NewLoopGuard creates a guard for one local device.
func NewLoopGuard(opts LoopGuardOptions) (*LoopGuard, error) {
	if len(opts.SelfDeviceID) != ids.DeviceIDSize {
		return nil, fmt.Errorf("%w: self device_id is %d bytes, want %d", ErrBadLoopGuard, len(opts.SelfDeviceID), ids.DeviceIDSize)
	}
	g := &LoopGuard{
		now:        opts.Now,
		appliedTTL: opts.AppliedTTLMs,
		seenTTL:    opts.SeenTTLMs,
		applied:    make(map[[32]byte]int64),
		seenMsg:    make(map[[16]byte]int64),
		seenSeq:    make(map[originSeqKey]int64),
	}
	copy(g.self[:], opts.SelfDeviceID)
	if g.now == nil {
		g.now = func() int64 { return time.Now().UnixMilli() }
	}
	if g.appliedTTL == 0 {
		g.appliedTTL = DefaultAppliedTTLMs
	}
	if g.seenTTL == 0 {
		g.seenTTL = DefaultSeenTTLMs
	}
	if g.appliedTTL < 0 || g.seenTTL < 0 {
		return nil, fmt.Errorf("%w: negative TTL", ErrBadLoopGuard)
	}
	return g, nil
}

// Evaluate runs the anti-loop checks without mutating state. The caller should
// persist/mark a message seen once it decides to process it.
//
// origin == self is checked before message/content parsing, matching the
// "first look at origin, before content" rule in protocol.md §7.1.
func (g *LoopGuard) Evaluate(msgID, origin, contentID []byte, seq uint64) (Decision, error) {
	if len(origin) != ids.DeviceIDSize {
		return DecisionAccept, fmt.Errorf("%w: origin is %d bytes, want %d", ErrBadLoopGuard, len(origin), ids.DeviceIDSize)
	}
	if string(origin) == string(g.self[:]) {
		return DecisionSelfOrigin, nil
	}
	if len(msgID) != ids.MsgIDSize {
		return DecisionAccept, fmt.Errorf("%w: msg_id is %d bytes, want %d", ErrBadLoopGuard, len(msgID), ids.MsgIDSize)
	}
	if len(contentID) != ids.ContentIDSize {
		return DecisionAccept, fmt.Errorf("%w: content_id is %d bytes, want %d", ErrBadLoopGuard, len(contentID), ids.ContentIDSize)
	}
	var msgKey [16]byte
	copy(msgKey[:], msgID)
	var seqKey originSeqKey
	copy(seqKey.origin[:], origin)
	seqKey.seq = seq

	now := g.now()
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sweepLocked(now)
	if exp, ok := g.seenMsg[msgKey]; ok && exp > now {
		return DecisionDuplicate, nil
	}
	if exp, ok := g.seenSeq[seqKey]; ok && exp > now {
		return DecisionDuplicate, nil
	}
	fp := AppliedFingerprint(contentID)
	if exp, ok := g.applied[fp]; ok && exp > now {
		return DecisionRecentlyApplied, nil
	}
	return DecisionAccept, nil
}

// MarkSeen records both dedupe keys: msg_id and (origin, seq).
func (g *LoopGuard) MarkSeen(msgID, origin []byte, seq uint64) error {
	if len(msgID) != ids.MsgIDSize || len(origin) != ids.DeviceIDSize {
		return fmt.Errorf("%w: bad msg_id or origin length", ErrBadLoopGuard)
	}
	var msgKey [16]byte
	copy(msgKey[:], msgID)
	var seqKey originSeqKey
	copy(seqKey.origin[:], origin)
	seqKey.seq = seq
	now := g.now()
	exp := now + g.seenTTL
	g.mu.Lock()
	g.seenMsg[msgKey] = exp
	g.seenSeq[seqKey] = exp
	g.mu.Unlock()
	return nil
}

// RecordApplied adds a content fingerprint to the recent-applied table.
func (g *LoopGuard) RecordApplied(contentID []byte) error {
	if len(contentID) != ids.ContentIDSize {
		return fmt.Errorf("%w: content_id is %d bytes, want %d", ErrBadLoopGuard, len(contentID), ids.ContentIDSize)
	}
	fp := AppliedFingerprint(contentID)
	now := g.now()
	g.mu.Lock()
	g.applied[fp] = now + g.appliedTTL
	g.mu.Unlock()
	return nil
}

// sweepLocked removes expired map entries at most once per minute. Lazy checks
// on read remain authoritative, so a sweep is only about memory retention.
func (g *LoopGuard) sweepLocked(now int64) {
	if now-g.lastSweep < 60_000 && now >= g.lastSweep {
		return
	}
	g.lastSweep = now
	for k, exp := range g.applied {
		if exp <= now {
			delete(g.applied, k)
		}
	}
	for k, exp := range g.seenMsg {
		if exp <= now {
			delete(g.seenMsg, k)
		}
	}
	for k, exp := range g.seenSeq {
		if exp <= now {
			delete(g.seenSeq, k)
		}
	}
}

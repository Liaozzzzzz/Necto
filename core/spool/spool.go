// Package spool manages the local, reference-aware ciphertext chunk spool.
//
// It deliberately operates only on chunks registered in the localstore chunk
// reference ledger. A CAS file that was never registered is outside this
// package's ownership and is never swept here. The hub's own CAS TTL sweep
// remains a separate, mtime-based concern.
package spool

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sort"
	"strconv"
	"time"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/localstore"
)

const (
	DefaultMaxBytes    int64 = 1024 << 20
	DefaultTTL               = 24 * time.Hour
	DefaultOrphanGrace       = time.Hour
	minMaxBytes        int64 = 64 << 20
	maxMaxBytes        int64 = 8 << 30
	stepMaxBytes       int64 = 64 << 20
	minTTLHours              = 1
	maxTTLHours              = 720
	lastCleanupMeta          = "spool.last_cleanup_ms"
)

var (
	ErrBadSettings = errors.New("spool: invalid settings")
	ErrUnavailable = errors.New("spool: local ledger or CAS is unavailable")
)

// Settings is the local storage-management policy. Values are validated with
// the same ranges on desktop and mobile: 64 MiB..8 GiB in 64 MiB steps and
// 1..720 whole hours.
type Settings struct {
	MaxBytes    int64         `json:"spool_max_bytes"`
	TTLHours    int           `json:"spool_ttl_hours"`
	OrphanGrace time.Duration `json:"-"`
}

func DefaultSettings() Settings {
	return Settings{MaxBytes: DefaultMaxBytes, TTLHours: 24, OrphanGrace: DefaultOrphanGrace}
}

// Validate normalizes omitted values to defaults and rejects values outside
// the desktop/mobile shared range.
func (s Settings) Validate() (Settings, error) {
	if s.MaxBytes == 0 && s.TTLHours == 0 && s.OrphanGrace == 0 {
		return DefaultSettings(), nil
	}
	if s.OrphanGrace == 0 {
		s.OrphanGrace = DefaultOrphanGrace
	}
	if s.MaxBytes < minMaxBytes || s.MaxBytes > maxMaxBytes || s.MaxBytes%stepMaxBytes != 0 {
		return s, fmt.Errorf("%w: spool_max_bytes must be 64 MiB..8 GiB in 64 MiB steps", ErrBadSettings)
	}
	if s.TTLHours < minTTLHours || s.TTLHours > maxTTLHours {
		return s, fmt.Errorf("%w: spool_ttl_hours must be 1..720", ErrBadSettings)
	}
	if s.OrphanGrace < 0 {
		return s, fmt.Errorf("%w: orphan grace cannot be negative", ErrBadSettings)
	}
	return s, nil
}

// Report is the storage-management view shared by the desktop and mobile UI.
type Report struct {
	UsedBytes        int64 `json:"used_bytes"`
	MaxBytes         int64 `json:"max_bytes"`
	ReclaimableBytes int64 `json:"reclaimable_bytes"`
	LastCleanupMs    int64 `json:"last_cleanup_ms"`
	FreedBytes       int64 `json:"freed_bytes,omitempty"`
	DeletedChunks    int   `json:"deleted_chunks,omitempty"`
	OverLimit        bool  `json:"over_limit"`
	ExpiredChunks    int   `json:"expired_chunks,omitempty"`
	TerminalChunks   int   `json:"terminal_chunks,omitempty"`
	OrphanChunks     int   `json:"orphan_chunks,omitempty"`
}

// Manager owns reference-aware cleanup over one local CAS and ledger pair.
type Manager struct {
	cas    *cas.Store
	ledger *localstore.Store
}

func New(chunks *cas.Store, ledger *localstore.Store) (*Manager, error) {
	if chunks == nil || ledger == nil {
		return nil, ErrUnavailable
	}
	return &Manager{cas: chunks, ledger: ledger}, nil
}

type aggregate struct {
	id        string
	chunkID   []byte
	used      int64
	last      int64
	protected bool
	orphan    bool
	terminal  bool
	exists    bool
}

func (m *Manager) load(ctx context.Context) ([]*aggregate, error) {
	refs, err := m.ledger.ListChunkSpoolRefs(ctx)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]*aggregate)
	for _, ref := range refs {
		key := string(ref.ChunkID)
		a := byID[key]
		if a == nil {
			a = &aggregate{id: key, chunkID: append([]byte(nil), ref.ChunkID...), last: ref.LastProgressAtMs}
			byID[key] = a
		}
		if ref.LastProgressAtMs > a.last {
			a.last = ref.LastProgressAtMs
		}
		if !ref.Terminal {
			a.protected = true
		}
	}
	// A reference is terminal only when every reference to the chunk is
	// terminal (or orphaned). Refs protected by a live transfer never become
	// cleanup candidates even under capacity pressure.
	for _, a := range byID {
		a.terminal = !a.protected
	}
	for _, ref := range refs {
		if !ref.TransferFound {
			byID[string(ref.ChunkID)].orphan = true
		}
	}
	// Stat every managed chunk once. Ledger size_bytes is authoritative for
	// the accounting view if a concurrently removed file has already vanished.
	for _, a := range byID {
		path, err := m.cas.Path(a.chunkID)
		if err != nil {
			return nil, err
		}
		info, statErr := os.Stat(path)
		if statErr == nil {
			a.exists = true
			a.used = info.Size()
		} else if errors.Is(statErr, os.ErrNotExist) {
			a.exists = false
		} else {
			return nil, fmt.Errorf("spool: stat chunk %x: %w", a.chunkID, statErr)
		}
	}
	out := make([]*aggregate, 0, len(byID))
	for _, a := range byID {
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].last != out[j].last {
			return out[i].last < out[j].last
		}
		return out[i].id < out[j].id
	})
	return out, nil
}

func (m *Manager) report(ctx context.Context, now time.Time, settings Settings, all []*aggregate) Report {
	report := Report{
		MaxBytes:      settings.MaxBytes,
		LastCleanupMs: m.lastCleanupMs(ctx),
	}
	ttlCutoff := now.Add(-time.Duration(settings.TTLHours) * time.Hour).UnixMilli()
	orphanCutoff := now.Add(-settings.OrphanGrace).UnixMilli()
	for _, a := range all {
		report.UsedBytes += a.used
		if a.protected || a.last > ttlCutoff {
			if !a.protected && a.last <= orphanCutoff && a.orphan {
				report.OrphanChunks++
				report.ReclaimableBytes += a.used
			}
			continue
		}
		if a.last <= ttlCutoff {
			report.ExpiredChunks++
		}
		if a.terminal {
			report.TerminalChunks++
		}
		if a.orphan && a.last <= orphanCutoff {
			report.OrphanChunks++
		}
		report.ReclaimableBytes += a.used
	}
	// A terminal residual inside TTL is reclaimable under capacity pressure.
	for _, a := range all {
		if a.terminal && a.last > ttlCutoff {
			report.TerminalChunks++
			report.ReclaimableBytes += a.used
		}
	}
	report.OverLimit = settings.MaxBytes > 0 && report.UsedBytes > settings.MaxBytes
	return report
}

func (m *Manager) lastCleanupMs(ctx context.Context) int64 {
	value, ok, err := m.ledger.GetMeta(ctx, lastCleanupMeta)
	if err != nil || !ok {
		return 0
	}
	n, _ := strconv.ParseInt(value, 10, 64)
	return n
}

// Stats reports current usage and reclaimable space without deleting data.
func (m *Manager) Stats(ctx context.Context, now time.Time, settings Settings) (Report, error) {
	normalized, err := settings.Validate()
	if err != nil {
		return Report{}, err
	}
	all, err := m.load(ctx)
	if err != nil {
		return Report{}, err
	}
	return m.report(ctx, now, normalized, all), nil
}

// Sweep expires stale targets, deletes TTL/orphan candidates, and—if still
// over the configured limit—deletes terminal residuals oldest-first. It never
// deletes a chunk referenced by a non-terminal transfer. A chunk is removed
// from CAS before its reference rows so a crash leaves a retryable cleanup,
// never an unreferenced orphan file treated as user data.
func (m *Manager) Sweep(ctx context.Context, now time.Time, settings Settings) (Report, error) {
	normalized, err := settings.Validate()
	if err != nil {
		return Report{}, err
	}
	ttlCutoff := now.Add(-time.Duration(normalized.TTLHours) * time.Hour).UnixMilli()
	if _, err := m.ledger.ExpireFileTargets(ctx, ttlCutoff, now.UnixMilli()); err != nil {
		return Report{}, err
	}
	all, err := m.load(ctx)
	if err != nil {
		return Report{}, err
	}
	report := m.report(ctx, now, normalized, all)
	orphanCutoff := now.Add(-normalized.OrphanGrace).UnixMilli()
	remaining := report.UsedBytes
	deleted := make(map[string]struct{})
	remove := func(a *aggregate) error {
		if _, done := deleted[a.id]; done {
			return nil
		}
		if err := m.cas.Delete(a.chunkID); err != nil {
			return err
		}
		if _, err := m.ledger.DeleteChunkRefs(ctx, a.chunkID); err != nil {
			return err
		}
		deleted[a.id] = struct{}{}
		report.FreedBytes += a.used
		report.DeletedChunks++
		remaining -= a.used
		return nil
	}
	// TTL and orphan cleanup are unconditional for unprotected chunks.
	for _, a := range all {
		if a.protected {
			continue
		}
		if a.last <= ttlCutoff || (a.orphan && a.last <= orphanCutoff) {
			if err := remove(a); err != nil {
				return report, err
			}
		}
	}
	// Capacity recovery: terminal residuals inside TTL are next (oldest first).
	if remaining > normalized.MaxBytes {
		for _, a := range all {
			if _, done := deleted[a.id]; done || a.protected || !a.terminal {
				continue
			}
			if err := remove(a); err != nil {
				return report, err
			}
			if remaining <= normalized.MaxBytes {
				break
			}
		}
	}
	report.UsedBytes = remaining
	report.OverLimit = normalized.MaxBytes > 0 && remaining > normalized.MaxBytes
	report.ReclaimableBytes = 0
	for _, a := range all {
		if _, done := deleted[a.id]; done || a.protected {
			continue
		}
		report.ReclaimableBytes += a.used
	}
	report.LastCleanupMs = now.UnixMilli()
	if err := m.ledger.SetMeta(ctx, lastCleanupMeta, strconv.FormatInt(report.LastCleanupMs, 10)); err != nil {
		return report, err
	}
	return report, nil
}

package localstore

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/ids"
)

// ErrDuplicateEvent means a remote event was already stored by event_id or
// (origin, seq). Callers may treat it as an idempotent redelivery.
var ErrDuplicateEvent = errors.New("localstore: event already exists")

// RemoteText is one authenticated ClipPut text event received from a peer.
// EventID, Origin and ContentID are protocol byte strings, not hex text.
type RemoteText struct {
	EventID      []byte
	Origin       []byte
	Seq          uint64
	ContentID    []byte
	Text         string
	CreatedAtMs  int64
	ReceivedAtMs int64
	ApplyState   int
	AppliedAtMs  *int64
}

// InsertRemoteText stores a peer text event without advancing the local
// sequence. The ContentId must equal necto/1's text derivation; duplicate
// event ids or duplicate (origin, seq) return ErrDuplicateEvent before any row
// changes. ApplyState is persisted as supplied (0=new, 1=applied, 2=skipped,
// 3=failed); the sync engine updates it after actually applying the text.
func (s *Store) InsertRemoteText(ctx context.Context, in RemoteText) (Event, error) {
	var out Event
	if len(in.EventID) != ids.MsgIDSize {
		return out, fmt.Errorf("localstore: remote event_id is %d bytes, want %d", len(in.EventID), ids.MsgIDSize)
	}
	if len(in.Origin) != ids.DeviceIDSize {
		return out, fmt.Errorf("localstore: remote origin is %d bytes, want %d", len(in.Origin), ids.DeviceIDSize)
	}
	if len(in.ContentID) != ids.ContentIDSize {
		return out, fmt.Errorf("localstore: remote content_id is %d bytes, want %d", len(in.ContentID), ids.ContentIDSize)
	}
	wantID := TextContentID(in.Text)
	if !bytes.Equal(in.ContentID, wantID) {
		return out, errors.New("localstore: remote content_id does not match text")
	}
	if in.Text == "" {
		return out, errors.New("localstore: empty remote clipboard text")
	}
	if in.ApplyState < 0 || in.ApplyState > 3 {
		return out, fmt.Errorf("localstore: invalid apply state %d", in.ApplyState)
	}
	if in.ReceivedAtMs <= 0 {
		in.ReceivedAtMs = time.Now().UnixMilli()
	}
	eventUUID, err := uuid.FromBytes(in.EventID)
	if err != nil {
		return out, fmt.Errorf("localstore: remote event_id: %w", err)
	}
	inline := []byte(in.Text)
	preview := Preview(in.Text, 180)

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return out, errors.New("localstore: store is closed")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return out, fmt.Errorf("localstore: begin remote insert: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var existing []byte
	err = tx.QueryRowContext(ctx, `
		SELECT event_id FROM clip_events
		 WHERE event_id = ? OR (origin = ? AND seq = ?)
		 LIMIT 1`, in.EventID, in.Origin, in.Seq).Scan(&existing)
	if err == nil {
		return out, ErrDuplicateEvent
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return out, fmt.Errorf("localstore: check remote event duplicate: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO clip_contents(content_id, kind, size_bytes, inline, preview, created_at_ms, last_used_ms)
		VALUES (?,?,?,?,?,?,?)
		ON CONFLICT(content_id) DO UPDATE SET
		  kind=excluded.kind, size_bytes=excluded.size_bytes, inline=excluded.inline,
		  preview=excluded.preview, last_used_ms=excluded.last_used_ms`,
		in.ContentID, 0, int64(len(inline)), inline, preview, in.CreatedAtMs, in.ReceivedAtMs); err != nil {
		return out, fmt.Errorf("localstore: upsert remote content: %w", err)
	}
	var appliedAt any
	if in.AppliedAtMs != nil {
		appliedAt = *in.AppliedAtMs
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO clip_events(event_id, origin, seq, content_id, kind, created_at_ms,
		                        received_at_ms, pinned, apply_state, applied_at_ms, preview)
		VALUES (?,?,?,?,0,?,?,0,?,?,?)`,
		in.EventID, in.Origin, in.Seq, in.ContentID, in.CreatedAtMs, in.ReceivedAtMs,
		in.ApplyState, appliedAt, preview); err != nil {
		return out, fmt.Errorf("localstore: insert remote event: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return out, fmt.Errorf("localstore: commit remote insert: %w", err)
	}
	out = Event{
		ID: eventUUID.String(), Kind: 0, Preview: preview, SizeBytes: int64(len(inline)),
		CreatedAtMs: in.CreatedAtMs, ReceivedAtMs: in.ReceivedAtMs, Pinned: false,
		ApplyState: in.ApplyState,
		Origin:     fmt.Sprintf("%x", in.Origin), Seq: in.Seq,
	}
	if in.AppliedAtMs != nil {
		out.AppliedAtMs = *in.AppliedAtMs
	}
	return out, nil
}

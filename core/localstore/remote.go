package localstore

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/filelist"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// ErrDuplicateEvent means a remote event was already stored by event_id or
// (origin, seq). Callers may treat it as an idempotent redelivery.
var ErrDuplicateEvent = errors.New("localstore: event already exists")

// ErrItemTombstoned means the item was deleted; a late content copy must not
// recreate it. Callers only add the group id and resend the delete state.
var ErrItemTombstoned = errors.New("localstore: item is tombstoned")

// RemoteText is one authenticated ClipPut text event received from a peer.
// EventID, Origin and ContentID are protocol byte strings, not hex text.
type RemoteText struct {
	EventID       []byte
	Origin        []byte
	OriginID      []byte
	GroupID       []byte
	Seq           uint64
	ContentID     []byte
	Text          string
	CreatedAtMs   int64
	ReceivedAtMs  int64
	ApplyState    int
	AppliedAtMs   *int64
	Sensitive     bool
	SensitiveRule string
	DegradedFrom  int
}

// RemoteContent is one authenticated ClipPut of any inline kind (text, HTML,
// RTF, PNG) received from a peer. Payload is the canonical inline bytes for
// Kind; ContentID must be ids.ContentID(Kind, Payload).
type RemoteContent struct {
	EventID       []byte
	Origin        []byte
	OriginID      []byte
	GroupID       []byte
	Seq           uint64
	ContentID     []byte
	Kind          int
	Payload       []byte
	Preview       string
	CreatedAtMs   int64
	ReceivedAtMs  int64
	ApplyState    int
	AppliedAtMs   *int64
	Sensitive     bool
	SensitiveRule string
	DegradedFrom  int
}

// InsertRemoteText stores a peer text event without advancing the local
// sequence. The ContentId must equal necto/1's text derivation; duplicate
// event ids or duplicate (origin, seq) return ErrDuplicateEvent before any row
// changes. ApplyState is persisted as supplied (0=new, 1=applied, 2=skipped,
// 3=failed); the sync engine updates it after actually applying the text.
func (s *Store) InsertRemoteText(ctx context.Context, in RemoteText) (Event, error) {
	if in.Text == "" {
		return Event{}, errors.New("localstore: empty remote clipboard text")
	}
	return s.InsertRemoteContent(ctx, RemoteContent{
		EventID: in.EventID, Origin: in.Origin, OriginID: in.OriginID, GroupID: in.GroupID,
		Seq: in.Seq, ContentID: in.ContentID,
		Kind: int(protocol.KindText), Payload: []byte(in.Text), Preview: Preview(in.Text, 180),
		CreatedAtMs: in.CreatedAtMs, ReceivedAtMs: in.ReceivedAtMs,
		ApplyState: in.ApplyState, AppliedAtMs: in.AppliedAtMs,
		Sensitive: in.Sensitive, SensitiveRule: in.SensitiveRule, DegradedFrom: in.DegradedFrom,
	})
}

// InsertRemoteContent stores a peer ClipPut without advancing the local
// sequence. Duplicate event ids or (origin, seq) pairs return
// ErrDuplicateEvent before any row changes. ApplyState is persisted as
// supplied (0=new, 1=applied, 2=skipped, 3=failed).
func (s *Store) InsertRemoteContent(ctx context.Context, in RemoteContent) (Event, error) {
	var out Event
	if len(in.EventID) != ids.MsgIDSize {
		return out, fmt.Errorf("localstore: remote event_id is %d bytes, want %d", len(in.EventID), ids.MsgIDSize)
	}
	if len(in.Origin) != ids.DeviceIDSize {
		return out, fmt.Errorf("localstore: remote origin is %d bytes, want %d", len(in.Origin), ids.DeviceIDSize)
	}
	legacy := len(in.OriginID) == 0
	if legacy {
		// Compatibility for callers/tests that predate origin_id: use the
		// local event id as the item identity.
		in.OriginID = append([]byte(nil), in.EventID...)
	}
	if len(in.OriginID) != ids.GroupIDSize {
		return out, fmt.Errorf("localstore: remote origin_id is %d bytes, want %d", len(in.OriginID), ids.GroupIDSize)
	}
	if len(in.GroupID) != 0 && len(in.GroupID) != ids.GroupIDSize {
		return out, fmt.Errorf("localstore: remote group_id is %d bytes, want %d", len(in.GroupID), ids.GroupIDSize)
	}
	if len(in.ContentID) != ids.ContentIDSize {
		return out, fmt.Errorf("localstore: remote content_id is %d bytes, want %d", len(in.ContentID), ids.ContentIDSize)
	}
	if in.Kind < int(protocol.KindText) || in.Kind > int(protocol.KindBinary) {
		return out, fmt.Errorf("localstore: unknown remote clipboard kind %d", in.Kind)
	}
	if len(in.Payload) == 0 {
		return out, errors.New("localstore: empty remote clipboard payload")
	}
	expectedID := ids.ContentID(uint8(in.Kind), in.Payload)
	logicalFileList := false
	if protocol.ClipKind(in.Kind) == protocol.KindFileList {
		expectedID = ids.BlobID(in.Payload)
		if list, err := filelist.Decode(in.Payload); err == nil {
			logicalFileList = bytes.Equal(in.ContentID, list.ContentID())
		}
	}
	if !logicalFileList && !bytes.Equal(in.ContentID, expectedID) {
		return out, errors.New("localstore: remote content_id does not match payload")
	}
	if in.ApplyState < 0 || in.ApplyState > 3 {
		return out, fmt.Errorf("localstore: invalid apply state %d", in.ApplyState)
	}
	if in.DegradedFrom < 0 || in.DegradedFrom > int(protocol.KindBinary) {
		return out, fmt.Errorf("localstore: invalid degraded_from %d", in.DegradedFrom)
	}
	if in.ReceivedAtMs <= 0 {
		in.ReceivedAtMs = time.Now().UnixMilli()
	}
	if in.Preview == "" {
		in.Preview = defaultContentPreview(in.Kind)
	}
	in.Preview = Preview(in.Preview, 180)
	eventUUID, err := uuid.FromBytes(in.EventID)
	if err != nil {
		return out, fmt.Errorf("localstore: remote event_id: %w", err)
	}
	inline := append([]byte(nil), in.Payload...)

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

	// Item identity is (origin_device, origin_id). A second group's copy only
	// adds the group id; it never creates a history row or rewrites content.
	var existingContent []byte
	err = tx.QueryRowContext(ctx, `
		SELECT content_id FROM items WHERE origin_device = ? AND origin_id = ?`,
		in.Origin, in.OriginID).Scan(&existingContent)
	if err == nil {
		if !bytes.Equal(existingContent, in.ContentID) {
			return out, ErrItemContentMismatch
		}
		return out, ErrDuplicateEvent
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return out, fmt.Errorf("localstore: check existing item: %w", err)
	}
	var tomb int64
	err = tx.QueryRowContext(ctx, `
		SELECT expires_at_ms FROM tombstones WHERE origin_device = ? AND origin_id = ?`,
		in.Origin, in.OriginID).Scan(&tomb)
	if err == nil && tomb > in.ReceivedAtMs {
		return out, ErrItemTombstoned
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, fmt.Errorf("localstore: check tombstone: %w", err)
	}
	// The same event_id is always a replay, and legacy (origin, seq) rows keep
	// their old replay semantics.
	var existing []byte
	query := `SELECT event_id FROM clip_events WHERE event_id = ?`
	args := []any{in.EventID}
	if legacy {
		query += ` OR (origin = ? AND seq = ? AND content_id = ?)`
		args = append(args, in.Origin, in.Seq, in.ContentID)
	}
	err = tx.QueryRowContext(ctx, query+` LIMIT 1`, args...).Scan(&existing)
	if err == nil {
		return out, ErrDuplicateEvent
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return out, fmt.Errorf("localstore: check remote event duplicate: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO clip_contents(content_id, kind, size_bytes, inline, preview, created_at_ms, last_used_ms,
		                          sensitive, sensitive_rule, degraded_from)
		VALUES (?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(content_id) DO UPDATE SET
		  kind=excluded.kind, size_bytes=excluded.size_bytes, inline=excluded.inline,
		  preview=excluded.preview, last_used_ms=excluded.last_used_ms,
		  sensitive=excluded.sensitive, sensitive_rule=excluded.sensitive_rule,
		  degraded_from=excluded.degraded_from`,
		in.ContentID, in.Kind, int64(len(inline)), inline, in.Preview, in.CreatedAtMs, in.ReceivedAtMs,
		boolIntStore(in.Sensitive), in.SensitiveRule, in.DegradedFrom); err != nil {
		return out, fmt.Errorf("localstore: upsert remote content: %w", err)
	}
	if err := syncContentFTS(ctx, tx, in.ContentID, in.Kind, inline, in.Sensitive); err != nil {
		return out, err
	}
	var appliedAt any
	if in.AppliedAtMs != nil {
		appliedAt = *in.AppliedAtMs
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO clip_events(event_id, origin, origin_device, origin_id, seq, content_id, kind, created_at_ms,
		                        received_at_ms, pinned, apply_state, applied_at_ms, preview)
		VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)`,
		in.EventID, in.Origin, in.Origin, in.OriginID, in.Seq, in.ContentID, in.Kind, in.CreatedAtMs, in.ReceivedAtMs,
		in.ApplyState, appliedAt, in.Preview); err != nil {
		return out, fmt.Errorf("localstore: insert remote event: %w", err)
	}
	item := Item{OriginDevice: in.Origin, OriginID: in.OriginID, EventID: in.EventID,
		ContentID: in.ContentID, CreatedAtMs: in.CreatedAtMs}
	if len(in.GroupID) == ids.GroupIDSize {
		item.Groups = [][]byte{in.GroupID}
	}
	if err := createItemTx(ctx, tx, item); err != nil {
		return out, fmt.Errorf("localstore: create item: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return out, fmt.Errorf("localstore: commit remote insert: %w", err)
	}
	out = Event{
		ID: eventUUID.String(), Kind: in.Kind, Preview: in.Preview, SizeBytes: int64(len(inline)),
		CreatedAtMs: in.CreatedAtMs, ReceivedAtMs: in.ReceivedAtMs, Pinned: false,
		ApplyState: in.ApplyState,
		Origin:     fmt.Sprintf("%x", in.Origin), OriginID: fmt.Sprintf("%x", in.OriginID), Seq: in.Seq,
		Sensitive: in.Sensitive, SensitiveRule: in.SensitiveRule, DegradedFrom: in.DegradedFrom,
	}
	if in.AppliedAtMs != nil {
		out.AppliedAtMs = *in.AppliedAtMs
	}
	return out, nil
}

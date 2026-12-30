package localstore

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/ids"
)

// Outbox states use the numeric values from docs/storage.md §3.1.
const (
	OutboxPending int = 0
	OutboxSent    int = 1
	OutboxAcked   int = 2
	OutboxFailed  int = 3
	OutboxExpired int = 4
)

var zeroGroupID = make([]byte, ids.GroupIDSize)

// ErrOutboxNotFound means no outbox row exists for the requested message id.
var ErrOutboxNotFound = errors.New("localstore: outbox message not found")

// OutboxEntry is one durable pending Envelope. Payload is the complete,
// canonical Envelope CBOR; the local store never tries to decrypt it.
type OutboxEntry struct {
	MsgID       []byte
	GroupID     []byte
	Kind        string
	Recipients  int
	Payload     []byte
	CreatedAtMs int64
	ExpiresAtMs int64
	State       int
	Attempts    int
	NextTryMs   *int64
	LastError   string
}

func validStoredGroupID(groupID []byte) bool {
	return len(groupID) == ids.GroupIDSize && !bytes.Equal(groupID, zeroGroupID)
}

// EnqueueOutbox inserts a pending outbox row. A duplicate msg_id is rejected
// so callers cannot silently replace an unsent envelope.
func (s *Store) EnqueueOutbox(ctx context.Context, e OutboxEntry) error {
	if len(e.MsgID) != ids.MsgIDSize {
		return fmt.Errorf("localstore: outbox msg_id is %d bytes", len(e.MsgID))
	}
	if e.Kind == "" || len(e.Payload) == 0 {
		return errors.New("localstore: outbox kind and payload are required")
	}
	if !validStoredGroupID(e.GroupID) {
		return errors.New("localstore: outbox group_id is missing or all zero")
	}
	if e.CreatedAtMs <= 0 {
		e.CreatedAtMs = time.Now().UnixMilli()
	}
	if e.State < 0 || e.State > 4 {
		return fmt.Errorf("localstore: invalid outbox state %d", e.State)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO outbox(msg_id, group_id, kind, recipients, payload, created_at_ms, expires_at_ms, state, attempts, next_try_ms, last_error)
		VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
		e.MsgID, e.GroupID, e.Kind, e.Recipients, e.Payload, e.CreatedAtMs, e.ExpiresAtMs,
		e.State, e.Attempts, nullablePositive(e.NextTryMs), nullIfEmpty(e.LastError))
	if err != nil {
		if isUniqueConstraint(err) {
			return fmt.Errorf("localstore: outbox message %x already exists", e.MsgID)
		}
		return fmt.Errorf("localstore: enqueue outbox: %w", err)
	}
	return nil
}

// PendingOutbox returns pending rows whose retry time has arrived, oldest
// first. limit <= 0 selects 64.
func (s *Store) PendingOutbox(ctx context.Context, nowMs int64, limit int) ([]OutboxEntry, error) {
	if limit <= 0 {
		limit = 64
	}
	if nowMs <= 0 {
		nowMs = time.Now().UnixMilli()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.QueryContext(ctx, `
		SELECT msg_id, group_id, kind, recipients, payload, created_at_ms, expires_at_ms, state, attempts, next_try_ms,
		       COALESCE(last_error, '')
		  FROM outbox
		 WHERE state = 0 AND (next_try_ms IS NULL OR next_try_ms <= ?)
		   AND (expires_at_ms = 0 OR expires_at_ms > ?)
		 ORDER BY created_at_ms, msg_id
		 LIMIT ?`, nowMs, nowMs, limit)
	if err != nil {
		return nil, fmt.Errorf("localstore: list pending outbox: %w", err)
	}
	defer rows.Close()
	out := make([]OutboxEntry, 0)
	for rows.Next() {
		var e OutboxEntry
		var next sql.NullInt64
		if err := rows.Scan(&e.MsgID, &e.GroupID, &e.Kind, &e.Recipients, &e.Payload, &e.CreatedAtMs, &e.ExpiresAtMs,
			&e.State, &e.Attempts, &next, &e.LastError); err != nil {
			return nil, fmt.Errorf("localstore: scan outbox: %w", err)
		}
		if next.Valid {
			v := next.Int64
			e.NextTryMs = &v
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read outbox: %w", err)
	}
	return out, nil
}

// PendingOutboxForGroup returns due pending rows for one group, oldest first.
func (s *Store) PendingOutboxForGroup(ctx context.Context, groupID []byte, nowMs int64, limit int) ([]OutboxEntry, error) {
	if limit <= 0 {
		limit = 64
	}
	if nowMs <= 0 {
		nowMs = time.Now().UnixMilli()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.QueryContext(ctx, `
		SELECT msg_id, group_id, kind, recipients, payload, created_at_ms, expires_at_ms, state, attempts, next_try_ms,
		       COALESCE(last_error, '')
		  FROM outbox
		 WHERE state = 0 AND group_id = ? AND (next_try_ms IS NULL OR next_try_ms <= ?)
		   AND (expires_at_ms = 0 OR expires_at_ms > ?)
		 ORDER BY created_at_ms, msg_id
		 LIMIT ?`, groupID, nowMs, nowMs, limit)
	if err != nil {
		return nil, fmt.Errorf("localstore: list pending outbox for group: %w", err)
	}
	defer rows.Close()
	out := make([]OutboxEntry, 0)
	for rows.Next() {
		var e OutboxEntry
		var next sql.NullInt64
		if err := rows.Scan(&e.MsgID, &e.GroupID, &e.Kind, &e.Recipients, &e.Payload, &e.CreatedAtMs, &e.ExpiresAtMs,
			&e.State, &e.Attempts, &next, &e.LastError); err != nil {
			return nil, fmt.Errorf("localstore: scan outbox: %w", err)
		}
		if next.Valid {
			v := next.Int64
			e.NextTryMs = &v
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read outbox: %w", err)
	}
	return out, nil
}

// ExpireOutbox marks pending rows whose copy TTL has elapsed as expired.
func (s *Store) ExpireOutbox(ctx context.Context, nowMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE outbox SET state = 4, next_try_ms = NULL, last_error = 'expired'
		 WHERE state = 0 AND expires_at_ms > 0 AND expires_at_ms <= ?`, nowMs)
	if err != nil {
		return 0, fmt.Errorf("localstore: expire outbox: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// CountOutboxAwaitingAckForGroup bounds one group's send window.
func (s *Store) CountOutboxAwaitingAckForGroup(ctx context.Context, groupID []byte, nowMs int64) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var n int
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM outbox
		 WHERE state = 0 AND group_id = ? AND last_error IS NULL
		   AND next_try_ms IS NOT NULL AND next_try_ms > ?`, groupID, nowMs).Scan(&n)
	if err != nil {
		return 0, fmt.Errorf("localstore: count outbox awaiting ack: %w", err)
	}
	return n, nil
}

// GetOutbox returns one row for diagnostics/tests.
func (s *Store) GetOutbox(ctx context.Context, msgID []byte) (OutboxEntry, error) {
	var e OutboxEntry
	if len(msgID) != ids.MsgIDSize {
		return e, fmt.Errorf("localstore: outbox msg_id is %d bytes", len(msgID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var next sql.NullInt64
	var last sql.NullString
	err := s.db.QueryRowContext(ctx, `
		SELECT msg_id, group_id, kind, recipients, payload, created_at_ms, expires_at_ms, state, attempts, next_try_ms, last_error
		  FROM outbox WHERE msg_id = ?`, msgID).
		Scan(&e.MsgID, &e.GroupID, &e.Kind, &e.Recipients, &e.Payload, &e.CreatedAtMs, &e.ExpiresAtMs, &e.State,
			&e.Attempts, &next, &last)
	if errors.Is(err, sql.ErrNoRows) {
		return e, ErrOutboxNotFound
	}
	if err != nil {
		return e, fmt.Errorf("localstore: get outbox: %w", err)
	}
	if next.Valid {
		v := next.Int64
		e.NextTryMs = &v
	}
	if last.Valid {
		e.LastError = last.String
	}
	return e, nil
}

// ListOutbox returns due and historical outbox rows, optionally filtered by
// kind. It is used for diagnostics and tests that need to observe sends after
// the row has been acknowledged.
func (s *Store) ListOutbox(ctx context.Context, kind string, limit int) ([]OutboxEntry, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}
	query := `SELECT msg_id, group_id, kind, recipients, payload, created_at_ms, expires_at_ms, state, attempts,
	                 next_try_ms, COALESCE(last_error, '')
	            FROM outbox`
	args := []any{}
	if kind != "" {
		query += ` WHERE kind = ?`
		args = append(args, kind)
	}
	query += ` ORDER BY created_at_ms DESC, msg_id LIMIT ?`
	args = append(args, limit)
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("localstore: list outbox: %w", err)
	}
	defer rows.Close()
	out := make([]OutboxEntry, 0)
	for rows.Next() {
		var e OutboxEntry
		var next sql.NullInt64
		if err := rows.Scan(&e.MsgID, &e.GroupID, &e.Kind, &e.Recipients, &e.Payload, &e.CreatedAtMs, &e.ExpiresAtMs,
			&e.State, &e.Attempts, &next, &e.LastError); err != nil {
			return nil, fmt.Errorf("localstore: scan outbox: %w", err)
		}
		if next.Valid {
			v := next.Int64
			e.NextTryMs = &v
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: list outbox: %w", err)
	}
	return out, nil
}

// AckOutbox marks one row as acknowledged so it is never resent after the
// hub's durable EnvelopeAck. Only a pending row can be acked: a duplicate or
// unknown ack returns ErrOutboxNotFound, letting the caller tell it apart from
// a state transition (which matters for driving the next send batch).
func (s *Store) AckOutbox(ctx context.Context, msgID []byte) error {
	if len(msgID) != ids.MsgIDSize {
		return fmt.Errorf("localstore: outbox msg_id is %d bytes", len(msgID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx,
		`UPDATE outbox SET state = 2, next_try_ms = NULL, last_error = NULL
		  WHERE msg_id = ? AND state IN (0, 1)`, msgID)
	if err != nil {
		return fmt.Errorf("localstore: ack outbox: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrOutboxNotFound
	}
	return nil
}

// ResetOutboxSendLeases clears the retry lease on rows that were sent but not
// acknowledged yet, so a fresh connection retries them immediately instead of
// waiting out the previous connection's ack timeout. Rows deferred after a
// send error keep their backoff.
func (s *Store) ResetOutboxSendLeases(ctx context.Context) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE outbox SET next_try_ms = NULL
		 WHERE state = 0 AND last_error IS NULL AND next_try_ms IS NOT NULL`)
	if err != nil {
		return 0, fmt.Errorf("localstore: reset outbox send leases: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// CountOutboxAwaitingAck returns how many rows are currently leased while
// waiting for the hub's EnvelopeAck. The service uses it to bound the number of
// envelopes it keeps in flight instead of dumping the whole outbox after each
// ack.
func (s *Store) CountOutboxAwaitingAck(ctx context.Context, nowMs int64) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var n int
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM outbox
		 WHERE state = 0 AND last_error IS NULL
		   AND next_try_ms IS NOT NULL AND next_try_ms > ?`, nowMs).Scan(&n)
	if err != nil {
		return 0, fmt.Errorf("localstore: count outbox awaiting ack: %w", err)
	}
	return n, nil
}

// DeferOutbox increments attempts and schedules the next send attempt after a
// send failure or an unacknowledged successful write. A successful send leases
// the row until nextTryMs so re-querying the pending queue (for example after
// another row's EnvelopeAck) does not immediately send it again. nextTryMs <= 0
// makes the row eligible again immediately.
func (s *Store) DeferOutbox(ctx context.Context, msgID []byte, nextTryMs int64, lastError string) error {
	if len(msgID) != ids.MsgIDSize {
		return fmt.Errorf("localstore: outbox msg_id is %d bytes", len(msgID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE outbox SET attempts = attempts + 1,
		       next_try_ms = NULLIF(?, 0), last_error = NULLIF(?, '')
		 WHERE msg_id = ? AND state = 0`, nextTryMs, lastError, msgID)
	if err != nil {
		return fmt.Errorf("localstore: defer outbox: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrOutboxNotFound
	}
	return nil
}

// FailOutbox marks a row as permanently failed (for example an EnvelopeReject
// for not_member or an unsupported content type). It will no longer be sent.
func (s *Store) FailOutbox(ctx context.Context, msgID []byte, lastError string) error {
	if len(msgID) != ids.MsgIDSize {
		return fmt.Errorf("localstore: outbox msg_id is %d bytes", len(msgID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE outbox SET state = 3, next_try_ms = NULL, last_error = NULLIF(?, '')
		 WHERE msg_id = ? AND state = 0`, lastError, msgID)
	if err != nil {
		return fmt.Errorf("localstore: fail outbox: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrOutboxNotFound
	}
	return nil
}

func nullablePositive(v *int64) any {
	if v == nil || *v <= 0 {
		return nil
	}
	return *v
}

func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}

func isUniqueConstraint(err error) bool {
	if err == nil {
		return false
	}
	// modernc.org/sqlite reports the standard SQLite message. Avoid coupling
	// to driver-specific error types for this local queue.
	return strings.Contains(err.Error(), "UNIQUE constraint failed")
}

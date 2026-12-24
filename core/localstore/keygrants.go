package localstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/ids"
)

// OutgoingKeyGrantState is key_grants_out.state.
type OutgoingKeyGrantState uint8

const (
	OutgoingKeyGrantPending OutgoingKeyGrantState = 0
	OutgoingKeyGrantAcked   OutgoingKeyGrantState = 1
	OutgoingKeyGrantExpired OutgoingKeyGrantState = 2
)

// OutgoingKeyGrant is one sealed KeyGrant issued by this device and kept
// until the recipient's KeyAck is observed (or the retry window expires).
// Body is opaque ciphertext; the hub never sees its plaintext.
type OutgoingKeyGrant struct {
	GrantID     []byte
	GroupID      []byte
	Epoch       uint32
	GrantTo     []byte
	Body        []byte
	State       OutgoingKeyGrantState
	Attempts    int
	NextTryMs   int64
	CreatedAtMs int64
	ExpiresAtMs int64
	AckedAtMs   int64
	LastError   string
}

// OutgoingKeyGrantSummary is the quick delivery overview for one epoch.
type OutgoingKeyGrantSummary struct {
	Epoch   uint32
	Total   int
	Pending int
	Acked   int
	Expired int
}

// Validate checks the durable identity, recipient and timing fields.
func (g OutgoingKeyGrant) Validate() error {
	if len(g.GrantID) != ids.MsgIDSize {
		return fmt.Errorf("localstore: outgoing grant_id is %d bytes", len(g.GrantID))
	}
	if len(g.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("localstore: outgoing keygrant group_id is %d bytes", len(g.GroupID))
	}
	if len(g.GrantTo) != ids.DeviceIDSize {
		return fmt.Errorf("localstore: outgoing keygrant recipient is %d bytes", len(g.GrantTo))
	}
	if len(g.Body) == 0 {
		return errors.New("localstore: outgoing keygrant body is empty")
	}
	switch g.State {
	case OutgoingKeyGrantPending, OutgoingKeyGrantAcked, OutgoingKeyGrantExpired:
	default:
		return fmt.Errorf("localstore: unknown outgoing keygrant state %d", g.State)
	}
	if g.CreatedAtMs <= 0 || g.ExpiresAtMs <= g.CreatedAtMs {
		return errors.New("localstore: outgoing keygrant timestamps are invalid")
	}
	return nil
}

// SaveOutgoingKeyGrant inserts one grant ledger row. Re-saving an existing
// grant is idempotent and never resets ack progress or attempts.
func (s *Store) SaveOutgoingKeyGrant(ctx context.Context, g OutgoingKeyGrant) error {
	if err := g.Validate(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("localstore: store is closed")
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO key_grants_out(grant_id, group_id, epoch, grant_to, body, state,
		                          attempts, next_try_ms, created_at_ms, expires_at_ms,
		                          acked_at_ms, last_error)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(grant_id) DO NOTHING`,
		g.GrantID, g.GroupID, g.Epoch, g.GrantTo, g.Body, int(g.State),
		g.Attempts, g.NextTryMs, g.CreatedAtMs, g.ExpiresAtMs,
		nullableInt64(g.AckedAtMs), nullableText(g.LastError))
	if err != nil {
		return fmt.Errorf("localstore: save outgoing keygrant: %w", err)
	}
	return nil
}

const outgoingKeyGrantColumns = `grant_id, group_id, epoch, grant_to, body, state,
	attempts, next_try_ms, created_at_ms, expires_at_ms, acked_at_ms, last_error`

func scanOutgoingKeyGrant(scanner interface{ Scan(...any) error }) (OutgoingKeyGrant, error) {
	var g OutgoingKeyGrant
	var state int
	var acked sql.NullInt64
	var lastError sql.NullString
	err := scanner.Scan(&g.GrantID, &g.GroupID, &g.Epoch, &g.GrantTo, &g.Body, &state,
		&g.Attempts, &g.NextTryMs, &g.CreatedAtMs, &g.ExpiresAtMs, &acked, &lastError)
	if err != nil {
		return g, err
	}
	g.State = OutgoingKeyGrantState(state)
	if acked.Valid {
		g.AckedAtMs = acked.Int64
	}
	if lastError.Valid {
		g.LastError = lastError.String
	}
	return g, nil
}

// ListDueOutgoingKeyGrants returns pending grants whose retry time has come.
// Expired grants are filtered out; call ExpireOutgoingKeyGrants to persist
// that terminal state.
func (s *Store) ListDueOutgoingKeyGrants(ctx context.Context, nowMs int64, limit int) ([]OutgoingKeyGrant, error) {
	if limit <= 0 {
		limit = 64
	}
	if limit > 1000 {
		limit = 1000
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+outgoingKeyGrantColumns+`
		  FROM key_grants_out
		 WHERE state = 0 AND next_try_ms <= ? AND expires_at_ms > ?
		 ORDER BY next_try_ms, created_at_ms, grant_id
		 LIMIT ?`, nowMs, nowMs, limit)
	if err != nil {
		return nil, fmt.Errorf("localstore: list outgoing keygrants: %w", err)
	}
	defer rows.Close()
	out := make([]OutgoingKeyGrant, 0)
	for rows.Next() {
		g, err := scanOutgoingKeyGrant(rows)
		if err != nil {
			return nil, fmt.Errorf("localstore: scan outgoing keygrant: %w", err)
		}
		out = append(out, g)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: list outgoing keygrants: %w", err)
	}
	return out, nil
}

// ListPendingOutgoingKeyGrants returns every unexpired pending grant. It is
// used after a connection is re-established to retry immediately rather than
// waiting for the next retry timestamp.
func (s *Store) ListPendingOutgoingKeyGrants(ctx context.Context, nowMs int64, limit int) ([]OutgoingKeyGrant, error) {
	if limit <= 0 {
		limit = 64
	}
	if limit > 1000 {
		limit = 1000
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+outgoingKeyGrantColumns+`
		  FROM key_grants_out
		 WHERE state = 0 AND expires_at_ms > ?
		 ORDER BY created_at_ms, grant_id
		 LIMIT ?`, nowMs, limit)
	if err != nil {
		return nil, fmt.Errorf("localstore: list pending outgoing keygrants: %w", err)
	}
	defer rows.Close()
	out := make([]OutgoingKeyGrant, 0)
	for rows.Next() {
		g, err := scanOutgoingKeyGrant(rows)
		if err != nil {
			return nil, fmt.Errorf("localstore: scan outgoing keygrant: %w", err)
		}
		out = append(out, g)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: list pending outgoing keygrants: %w", err)
	}
	return out, nil
}

// ListOutgoingKeyGrants returns all retained rows for one epoch, newest
// first. A zero epoch selects every epoch.
func (s *Store) ListOutgoingKeyGrants(ctx context.Context, epoch uint32, limit int) ([]OutgoingKeyGrant, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 1000 {
		limit = 1000
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	query := `SELECT ` + outgoingKeyGrantColumns + ` FROM key_grants_out`
	args := []any{}
	if epoch != 0 {
		query += ` WHERE epoch = ?`
		args = append(args, epoch)
	}
	query += ` ORDER BY created_at_ms DESC, grant_id LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("localstore: list outgoing keygrants: %w", err)
	}
	defer rows.Close()
	out := make([]OutgoingKeyGrant, 0)
	for rows.Next() {
		g, err := scanOutgoingKeyGrant(rows)
		if err != nil {
			return nil, fmt.Errorf("localstore: scan outgoing keygrant: %w", err)
		}
		out = append(out, g)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: list outgoing keygrants: %w", err)
	}
	return out, nil
}

// OutgoingKeyGrantSummaryForEpoch counts delivery states for one epoch.
func (s *Store) OutgoingKeyGrantSummaryForEpoch(ctx context.Context, epoch uint32) (OutgoingKeyGrantSummary, error) {
	summary := OutgoingKeyGrantSummary{Epoch: epoch}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return summary, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, `SELECT state, COUNT(*) FROM key_grants_out WHERE epoch = ? GROUP BY state`, epoch)
	if err != nil {
		return summary, fmt.Errorf("localstore: summarize outgoing keygrants: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var state, count int
		if err := rows.Scan(&state, &count); err != nil {
			return summary, fmt.Errorf("localstore: scan outgoing keygrant summary: %w", err)
		}
		summary.Total += count
		switch OutgoingKeyGrantState(state) {
		case OutgoingKeyGrantPending:
			summary.Pending += count
		case OutgoingKeyGrantAcked:
			summary.Acked += count
		case OutgoingKeyGrantExpired:
			summary.Expired += count
		}
	}
	if err := rows.Err(); err != nil {
		return summary, fmt.Errorf("localstore: summarize outgoing keygrants: %w", err)
	}
	return summary, nil
}

// RecordOutgoingKeyGrantAttempt records one send attempt. It only touches a
// still-pending row, so a concurrent KeyAck can win and stop further retries.
func (s *Store) RecordOutgoingKeyGrantAttempt(ctx context.Context, grantID []byte, nextTryMs int64, lastError string) (bool, error) {
	if len(grantID) != ids.MsgIDSize {
		return false, fmt.Errorf("localstore: outgoing grant_id is %d bytes", len(grantID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE key_grants_out
		   SET attempts = attempts + 1, next_try_ms = ?, last_error = ?
		 WHERE grant_id = ? AND state = 0`,
		nextTryMs, nullableText(lastError), grantID)
	if err != nil {
		return false, fmt.Errorf("localstore: record outgoing keygrant attempt: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// AckOutgoingKeyGrant marks a pending grant acknowledged. A mismatched epoch
// is ignored so a malformed or stale KeyAck cannot clear another grant.
func (s *Store) AckOutgoingKeyGrant(ctx context.Context, grantID []byte, epoch uint32, nowMs int64) (bool, error) {
	if len(grantID) != ids.MsgIDSize {
		return false, fmt.Errorf("localstore: outgoing grant_id is %d bytes", len(grantID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE key_grants_out
		   SET state = 1, acked_at_ms = ?, next_try_ms = 0, last_error = NULL
		 WHERE grant_id = ? AND epoch = ? AND state = 0`, nowMs, grantID, epoch)
	if err != nil {
		return false, fmt.Errorf("localstore: ack outgoing keygrant: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// ExpireOutgoingKeyGrants marks pending grants past their retry window as
// expired. It returns how many rows changed state.
func (s *Store) ExpireOutgoingKeyGrants(ctx context.Context, nowMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE key_grants_out
		   SET state = 2, next_try_ms = 0,
		       last_error = COALESCE(last_error, 'keygrant retry window expired')
		 WHERE state = 0 AND expires_at_ms <= ?`, nowMs)
	if err != nil {
		return 0, fmt.Errorf("localstore: expire outgoing keygrants: %w", err)
	}
	return res.RowsAffected()
}

func nullableInt64(v int64) any {
	if v == 0 {
		return nil
	}
	return v
}

func nullableText(v string) any {
	if v == "" {
		return nil
	}
	return v
}

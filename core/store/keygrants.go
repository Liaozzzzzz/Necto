package store

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"

	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keygrant"
)

// DefaultKeyGrantTTLMs is the documented 30-day temporary retention for
// queued KeyGrants. Callers may override it with EnqueueKeyGrant's ttlMs.
const DefaultKeyGrantTTLMs = uint64(30 * 24 * 60 * 60 * 1000)

// KeyGrantRecord is one opaque, already-sealed KeyGrant stored by the hub.
type KeyGrantRecord struct {
	GrantID     []byte
	GroupID      []byte
	Epoch       uint32
	GrantTo     []byte
	Body        []byte
	CreatedAtMs int64
	ExpiresAtMs *int64
}

// EnqueueKeyGrant validates and durably stores one sealed grant. It returns
// duplicate=true when the same derived grant_id already exists (the original
// row and body are retained). The hub never opens the grant.
func (s *Store) EnqueueKeyGrant(ctx context.Context, g keygrant.Grant, actor []byte, nowMs int64, ttlMs uint64) (KeyGrantRecord, bool, error) {
	var zero KeyGrantRecord
	if err := g.Validate(); err != nil {
		return zero, false, err
	}
	if len(actor) != 0 && len(actor) != ids.DeviceIDSize {
		return zero, false, fmt.Errorf("%w: actor is %d bytes", ErrInvalidMember, len(actor))
	}
	id, err := g.ID()
	if err != nil {
		return zero, false, err
	}
	body, err := g.Encode()
	if err != nil {
		return zero, false, err
	}
	if ttlMs == 0 {
		ttlMs = DefaultKeyGrantTTLMs
	}
	var expiresAt any
	var expiresPtr *int64
	if ttlMs > 0 {
		if ttlMs > uint64(math.MaxInt64) || (nowMs > 0 && ttlMs > uint64(math.MaxInt64-nowMs)) {
			return zero, false, fmt.Errorf("%w: keygrant ttl overflows expiry", ErrInvalidEnvelope)
		}
		v := nowMs + int64(ttlMs)
		expiresAt = v
		expiresPtr = &v
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return zero, false, fmt.Errorf("store: begin keygrant insert: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var existing []byte
	var existingState int
	var existingActor sql.NullString
	err = tx.QueryRowContext(ctx, `SELECT body, state, actor FROM key_grants WHERE grant_id = ?`, id).
		Scan(&existing, &existingState, &existingActor)
	if err == nil {
		if !bytes.Equal(existing, body) {
			return zero, false, errors.New("store: existing keygrant body differs")
		}
		// A sender retry of an already-acknowledged grant is the signal that
		// the earlier KeyAck receipt may have been lost. Re-arm the durable
		// receipt for the same actor so the hub can send it again on this
		// still-open connection, without changing the grant's acked state.
		if existingState == 2 && existingActor.Valid && len(actor) == ids.DeviceIDSize &&
			bytes.Equal([]byte(existingActor.String), actor) && !bytes.Equal(actor, g.GrantTo) {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO key_ack_receipts(grant_id, actor, recipient, epoch, created_at_ms)
				VALUES (?,?,?,?,?)
				ON CONFLICT(grant_id) DO UPDATE SET delivered_at_ms = NULL`,
				id, actor, g.GrantTo, g.Epoch, nowMs); err != nil {
				return zero, false, fmt.Errorf("store: rearm keyack receipt: %w", err)
			}
			if err := tx.Commit(); err != nil {
				return zero, false, fmt.Errorf("store: commit rearmed keyack receipt: %w", err)
			}
		}
		return zero, true, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return zero, false, fmt.Errorf("store: check keygrant: %w", err)
	}
	var actorVal any
	if len(actor) > 0 {
		actorVal = actor
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO key_grants(grant_id, group_id, epoch, grant_to, actor, body, created_at_ms, expires_at_ms, state)
		VALUES (?,?,?,?,?,?,?,?,0)`,
		id, g.GroupID, g.Epoch, g.GrantTo, actorVal, body, nowMs, expiresAt); err != nil {
		return zero, false, fmt.Errorf("store: insert keygrant: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return zero, false, fmt.Errorf("store: commit keygrant: %w", err)
	}
	return KeyGrantRecord{
		GrantID: append([]byte(nil), id...), GroupID: append([]byte(nil), g.GroupID...),
		Epoch: g.Epoch, GrantTo: append([]byte(nil), g.GrantTo...), Body: body,
		CreatedAtMs: nowMs, ExpiresAtMs: expiresPtr,
	}, false, nil
}

// ListPendingKeyGrants returns queued, unexpired grants for one recipient.
func (s *Store) ListPendingKeyGrants(ctx context.Context, recipient []byte, nowMs int64, limit int) ([]KeyGrantRecord, error) {
	if len(recipient) != ids.DeviceIDSize {
		return nil, fmt.Errorf("%w: recipient is %d bytes", ErrInvalidMember, len(recipient))
	}
	if limit <= 0 {
		limit = DefaultQueueBatch
	}
	if limit > MaxQueueBatch {
		limit = MaxQueueBatch
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT grant_id, group_id, epoch, grant_to, body, created_at_ms, expires_at_ms
		  FROM key_grants
		 WHERE grant_to = ? AND state = 0
		   AND (expires_at_ms IS NULL OR expires_at_ms > ?)
		 ORDER BY created_at_ms, grant_id
		 LIMIT ?`, recipient, nowMs, limit)
	if err != nil {
		return nil, fmt.Errorf("store: list pending keygrants: %w", err)
	}
	defer rows.Close()
	out := make([]KeyGrantRecord, 0)
	for rows.Next() {
		var r KeyGrantRecord
		var expires sql.NullInt64
		if err := rows.Scan(&r.GrantID, &r.GroupID, &r.Epoch, &r.GrantTo, &r.Body,
			&r.CreatedAtMs, &expires); err != nil {
			return nil, fmt.Errorf("store: scan keygrant: %w", err)
		}
		if expires.Valid {
			v := expires.Int64
			r.ExpiresAtMs = &v
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list keygrants: %w", err)
	}
	return out, nil
}

// AckKeyGrant marks one queued grant as acknowledged by its recipient. It
// returns false when no queued grant with that recipient/id exists.
func (s *Store) AckKeyGrant(ctx context.Context, recipient, grantID []byte, nowMs int64) (bool, error) {
	if len(recipient) != ids.DeviceIDSize {
		return false, fmt.Errorf("%w: recipient is %d bytes", ErrInvalidMember, len(recipient))
	}
	if len(grantID) != 16 {
		return false, fmt.Errorf("%w: grant_id is %d bytes", ErrInvalidEnvelope, len(grantID))
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE key_grants SET state = 2, acked_at_ms = ?
		 WHERE grant_id = ? AND grant_to = ? AND state = 0`, nowMs, grantID, recipient)
	if err != nil {
		return false, fmt.Errorf("store: ack keygrant: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// ExpireKeyGrants removes expired queued grants and returns the row count.
func (s *Store) ExpireKeyGrants(ctx context.Context, nowMs int64) (int64, error) {
	res, err := s.db.ExecContext(ctx, `
		DELETE FROM key_grants
		 WHERE state = 0 AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?`, nowMs)
	if err != nil {
		return 0, fmt.Errorf("store: expire keygrants: %w", err)
	}
	return res.RowsAffected()
}

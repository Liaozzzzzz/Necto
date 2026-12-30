package store

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/ids"
)

// KeyGrantAckReceipt is one durable notification that a recipient accepted a
// KeyGrant issued by Actor. It is delivered to Actor as the existing KeyAck
// Control body; it contains no secret beyond the grant id and epoch.
type KeyGrantAckReceipt struct {
	GrantID       []byte
	Actor         []byte
	Recipient     []byte
	Epoch         uint32
	CreatedAtMs   int64
	DeliveredAtMs int64
}

// AckKeyGrantWithReceipt marks one queued KeyGrant acknowledged and, when it
// was issued by another member, records a durable receipt for that actor.
// The receipt body is re-armed on every accepted KeyAck (including duplicate
// acks) so a lost delivery can be recovered by a sender retry or reconnect.
func (s *Store) AckKeyGrantWithReceipt(ctx context.Context, recipient, grantID []byte, epoch uint32, nowMs int64) (KeyGrantAckReceipt, bool, error) {
	var receipt KeyGrantAckReceipt
	if len(recipient) != ids.DeviceIDSize {
		return receipt, false, fmt.Errorf("%w: recipient is %d bytes", ErrInvalidMember, len(recipient))
	}
	if len(grantID) != ids.MsgIDSize {
		return receipt, false, fmt.Errorf("%w: grant_id is %d bytes", ErrInvalidEnvelope, len(grantID))
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return receipt, false, fmt.Errorf("store: begin keyack receipt: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var grantTo, actor []byte
	var gotEpoch uint32
	var state int
	err = tx.QueryRowContext(ctx, `
		SELECT grant_to, epoch, actor, state FROM key_grants WHERE grant_id = ?`, grantID).
		Scan(&grantTo, &gotEpoch, &actor, &state)
	if errors.Is(err, sql.ErrNoRows) {
		return receipt, false, ErrNotFound
	}
	if err != nil {
		return receipt, false, fmt.Errorf("store: read keygrant for ack: %w", err)
	}
	if !bytes.Equal(grantTo, recipient) || gotEpoch != epoch {
		return receipt, false, fmt.Errorf("%w: KeyAck does not match grant", ErrInvalidEnvelope)
	}
	changed := false
	if state == 0 {
		res, err := tx.ExecContext(ctx, `
			UPDATE key_grants SET state = 2, acked_at_ms = ?
			 WHERE grant_id = ? AND grant_to = ? AND state = 0`, nowMs, grantID, recipient)
		if err != nil {
			return receipt, false, fmt.Errorf("store: ack keygrant: %w", err)
		}
		n, _ := res.RowsAffected()
		changed = n > 0
	}
	receipt = KeyGrantAckReceipt{
		GrantID:   append([]byte(nil), grantID...),
		Recipient: append([]byte(nil), recipient...), Epoch: epoch, CreatedAtMs: nowMs,
	}
	if len(actor) == ids.DeviceIDSize && !bytes.Equal(actor, recipient) {
		receipt.Actor = append([]byte(nil), actor...)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO key_ack_receipts(grant_id, actor, recipient, epoch, created_at_ms)
			VALUES (?,?,?,?,?)
			ON CONFLICT(grant_id) DO UPDATE SET delivered_at_ms = NULL`,
			grantID, actor, recipient, epoch, nowMs); err != nil {
			return receipt, false, fmt.Errorf("store: store keyack receipt: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return receipt, false, fmt.Errorf("store: commit keyack receipt: %w", err)
	}
	return receipt, changed, nil
}

// ListPendingKeyAckReceipts returns receipts that have not yet been sent to
// their actor, oldest first.
func (s *Store) ListPendingKeyAckReceipts(ctx context.Context, actor []byte, limit int) ([]KeyGrantAckReceipt, error) {
	if len(actor) != ids.DeviceIDSize {
		return nil, fmt.Errorf("%w: actor is %d bytes", ErrInvalidMember, len(actor))
	}
	if limit <= 0 {
		limit = DefaultQueueBatch
	}
	if limit > MaxQueueBatch {
		limit = MaxQueueBatch
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT grant_id, actor, recipient, epoch, created_at_ms, delivered_at_ms
		  FROM key_ack_receipts
		 WHERE actor = ? AND delivered_at_ms IS NULL
		 ORDER BY created_at_ms, grant_id
		 LIMIT ?`, actor, limit)
	if err != nil {
		return nil, fmt.Errorf("store: list keyack receipts: %w", err)
	}
	defer rows.Close()
	out := make([]KeyGrantAckReceipt, 0)
	for rows.Next() {
		var receipt KeyGrantAckReceipt
		var delivered sql.NullInt64
		if err := rows.Scan(&receipt.GrantID, &receipt.Actor, &receipt.Recipient,
			&receipt.Epoch, &receipt.CreatedAtMs, &delivered); err != nil {
			return nil, fmt.Errorf("store: scan keyack receipt: %w", err)
		}
		if delivered.Valid {
			receipt.DeliveredAtMs = delivered.Int64
		}
		out = append(out, receipt)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list keyack receipts: %w", err)
	}
	return out, nil
}

// MarkKeyAckReceiptsDelivered records that the listed receipts were written
// to the actor's connection. Failed writes are not marked, so they remain for
// the next connection or sender retry.
func (s *Store) MarkKeyAckReceiptsDelivered(ctx context.Context, grantIDs [][]byte, nowMs int64) error {
	if len(grantIDs) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: begin mark keyack receipts: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, id := range grantIDs {
		if len(id) != ids.MsgIDSize {
			return fmt.Errorf("%w: grant_id is %d bytes", ErrInvalidEnvelope, len(id))
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE key_ack_receipts SET delivered_at_ms = ?
			 WHERE grant_id = ? AND delivered_at_ms IS NULL`, nowMs, id); err != nil {
			return fmt.Errorf("store: mark keyack receipt delivered: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("store: commit mark keyack receipts: %w", err)
	}
	return nil
}

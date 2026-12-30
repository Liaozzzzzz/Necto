package store

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/ids"
)

// DefaultQueueBatch is the number of queued envelopes returned when no limit is
// supplied. MaxQueueBatch is the upper bound enforced by this layer.
const (
	DefaultQueueBatch = 64
	MaxQueueBatch     = 256
	MaxDeliveredBatch = 64
)

// EnqueueResult describes the durable result of EnqueueEnvelope. Duplicate is
// true when (sender,msg_id) was already present; in that case EnvelopeID and
// QueuedAtMs refer to the original row and nothing is inserted again.
type EnqueueResult struct {
	EnvelopeID  int64
	QueuedAtMs  int64
	Duplicate   bool
	Recipients  [][]byte
	TTLMs       uint64
	ExpiresAtMs *int64
}

// QueuedEnvelope is one durable envelope row that is still queued for a
// recipient. EnvelopeBytes is the canonical, unmodified Envelope CBOR handed
// to the device inside SEALED Message(kind=Envelope).
type QueuedEnvelope struct {
	EnvelopeID    int64
	MsgID         []byte
	Sender        []byte
	EnvelopeBytes []byte
	EnqueuedAtMs  int64
	SentAtMs      int64
	ExpiresAtMs   *int64
}

// EnqueueEnvelope validates and durably inserts an envelope and its recipient
// rows in one transaction. Recipients, when empty, mean every active member
// except the sender. defaultTTLMs applies only when the envelope carries
// ttl_ms=0; zero in both places means no expiry.
//
// The hub never verifies the envelope signature or decrypts its body: both
// require content-layer keys the NAS deliberately does not have. It does
// enforce membership, group ownership, recipient validity and the (sender,
// msg_id) idempotency key.
func (s *Store) EnqueueEnvelope(ctx context.Context, env envelope.Envelope, nowMs int64, defaultTTLMs uint64) (EnqueueResult, error) {
	var zero EnqueueResult
	body, err := env.Encode()
	if err != nil {
		return zero, fmt.Errorf("%w: %v", ErrInvalidEnvelope, err)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return zero, fmt.Errorf("store: begin enqueue envelope: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	sender, err := getMemberTx(ctx, tx, env.Sender)
	if err != nil {
		return zero, err
	}
	if !sender.Active() {
		return zero, ErrMemberRevoked
	}
	if !bytes.Equal(sender.GroupID, env.GroupID) {
		return zero, ErrGroupMismatch
	}
	recipients, err := resolveRecipientsTx(ctx, tx, env, sender)
	if err != nil {
		return zero, err
	}

	// Idempotency check runs after membership so a revoked sender cannot use
	// replay to get an EnvelopeAck. A duplicate keeps the original queue,
	// recipient list and timestamps untouched.
	var existingID, existingReceived int64
	err = tx.QueryRowContext(ctx,
		`SELECT envelope_id, received_at_ms FROM envelopes WHERE sender = ? AND msg_id = ?`,
		env.Sender, env.MsgID).Scan(&existingID, &existingReceived)
	if err == nil {
		existingRecipients, err := envelopeRecipientsTx(ctx, tx, existingID)
		if err != nil {
			return zero, err
		}
		if err := tx.Commit(); err != nil {
			return zero, fmt.Errorf("store: commit duplicate envelope: %w", err)
		}
		return EnqueueResult{
			EnvelopeID: existingID, QueuedAtMs: existingReceived,
			Duplicate: true, Recipients: existingRecipients,
		}, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return zero, fmt.Errorf("store: check envelope idempotency: %w", err)
	}

	ttl := env.TTLMs
	if ttl == 0 {
		ttl = defaultTTLMs
	}
	var expiresAt any
	var expiresPtr *int64
	if ttl > 0 {
		if ttl > uint64(math.MaxInt64) || (nowMs > 0 && ttl > uint64(math.MaxInt64-nowMs)) {
			return zero, fmt.Errorf("%w: ttl_ms %d overflows expiry for now %d", ErrInvalidEnvelope, ttl, nowMs)
		}
		v := nowMs + int64(ttl)
		expiresAt = v
		expiresPtr = &v
	}
	bodyType := uint16(env.BodyType)
	threadID := env.ThreadID
	if len(threadID) == 0 {
		threadID = env.MsgID
	}
	res, err := tx.ExecContext(ctx,
		`INSERT INTO envelopes(msg_id,sender,group_id,epoch,body_type,sent_at_ms,ttl_ms,
		 expires_at_ms,received_at_ms,body,body_len,state,thread_id)
		 VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?)`,
		env.MsgID, env.Sender, env.GroupID, env.Epoch, bodyType, env.SentAtMs, ttl,
		expiresAt, nowMs, body, len(env.Body), threadID)
	if err != nil {
		return zero, fmt.Errorf("store: insert envelope: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return zero, fmt.Errorf("store: envelope id: %w", err)
	}
	for _, recipient := range recipients {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO envelope_recipients(envelope_id,device_id,state) VALUES (?,?,0)`,
			id, recipient); err != nil {
			return zero, fmt.Errorf("store: insert envelope recipient: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return zero, fmt.Errorf("store: commit envelope: %w", err)
	}
	return EnqueueResult{
		EnvelopeID: id, QueuedAtMs: nowMs, Recipients: cloneByteSlices(recipients),
		TTLMs: ttl, ExpiresAtMs: expiresPtr,
	}, nil
}

func getMemberTx(ctx context.Context, tx *sql.Tx, deviceID []byte) (Member, error) {
	m, err := scanMember(tx.QueryRowContext(ctx,
		"SELECT "+memberColumns+" FROM members WHERE device_id = ?", deviceID))
	if errors.Is(err, sql.ErrNoRows) {
		return Member{}, ErrNotMember
	}
	if err != nil {
		return Member{}, fmt.Errorf("store: get member: %w", err)
	}
	return m, nil
}

func resolveRecipientsTx(ctx context.Context, tx *sql.Tx, env envelope.Envelope, sender Member) ([][]byte, error) {
	if len(env.Recipients) == 0 {
		rows, err := tx.QueryContext(ctx,
			`SELECT device_id FROM members
			  WHERE state = 0 AND group_id = ? AND device_id <> ?
			  ORDER BY device_id`, env.GroupID, sender.DeviceID)
		if err != nil {
			return nil, fmt.Errorf("store: resolve broadcast recipients: %w", err)
		}
		defer rows.Close()
		out := make([][]byte, 0)
		for rows.Next() {
			var id []byte
			if err := rows.Scan(&id); err != nil {
				return nil, fmt.Errorf("store: scan broadcast recipient: %w", err)
			}
			out = append(out, append([]byte(nil), id...))
		}
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("store: resolve broadcast recipients: %w", err)
		}
		return out, nil
	}
	seen := make(map[string]struct{}, len(env.Recipients))
	out := make([][]byte, 0, len(env.Recipients))
	for i, id := range env.Recipients {
		if len(id) != ids.DeviceIDSize {
			return nil, fmt.Errorf("%w: recipient %d is %d bytes", ErrInvalidEnvelope, i, len(id))
		}
		key := string(id)
		if _, ok := seen[key]; ok {
			return nil, fmt.Errorf("%w: duplicate recipient %x", ErrInvalidEnvelope, id)
		}
		seen[key] = struct{}{}
		if bytes.Equal(id, sender.DeviceID) {
			return nil, fmt.Errorf("%w: sender is also an explicit recipient", ErrInvalidEnvelope)
		}
		m, err := getMemberTx(ctx, tx, id)
		if errors.Is(err, ErrNotMember) {
			return nil, fmt.Errorf("%w: recipient %x", ErrNotMember, id)
		}
		if err != nil {
			return nil, err
		}
		if !m.Active() {
			return nil, ErrMemberRevoked
		}
		if !bytes.Equal(m.GroupID, env.GroupID) {
			return nil, ErrGroupMismatch
		}
		out = append(out, append([]byte(nil), id...))
	}
	return out, nil
}

func envelopeRecipientsTx(ctx context.Context, tx *sql.Tx, envelopeID int64) ([][]byte, error) {
	rows, err := tx.QueryContext(ctx,
		"SELECT device_id FROM envelope_recipients WHERE envelope_id = ? ORDER BY device_id", envelopeID)
	if err != nil {
		return nil, fmt.Errorf("store: list envelope recipients: %w", err)
	}
	defer rows.Close()
	out := make([][]byte, 0)
	for rows.Next() {
		var id []byte
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("store: scan envelope recipient: %w", err)
		}
		out = append(out, append([]byte(nil), id...))
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list envelope recipients: %w", err)
	}
	return out, nil
}

// ListQueuedEnvelopes returns only still-queued rows for an active device.
// Already delivered (DeliveredAck) or expired rows are not returned. The
// query uses the (device_id,state,envelope_id) index and never scans on
// behalf of another group's device because device ids are globally derived.
func (s *Store) ListQueuedEnvelopes(ctx context.Context, deviceID []byte, nowMs int64, limit int) ([]QueuedEnvelope, error) {
	m, err := s.GetMember(ctx, deviceID)
	if err != nil {
		return nil, err
	}
	if !m.Active() {
		return nil, ErrMemberRevoked
	}
	if limit <= 0 {
		limit = DefaultQueueBatch
	}
	if limit > MaxQueueBatch {
		limit = MaxQueueBatch
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT e.envelope_id, e.msg_id, e.sender, e.body, e.received_at_ms,
		        e.sent_at_ms, e.expires_at_ms
		   FROM envelopes e
		   JOIN envelope_recipients r ON r.envelope_id = e.envelope_id
		  WHERE r.device_id = ? AND r.state = 0 AND e.state = 0
		    AND (e.expires_at_ms IS NULL OR e.expires_at_ms > ?)
		  ORDER BY e.received_at_ms, e.envelope_id
		  LIMIT ?`, deviceID, nowMs, limit)
	if err != nil {
		return nil, fmt.Errorf("store: list queued envelopes: %w", err)
	}
	defer rows.Close()
	out := make([]QueuedEnvelope, 0)
	for rows.Next() {
		var q QueuedEnvelope
		var expires sql.NullInt64
		if err := rows.Scan(&q.EnvelopeID, &q.MsgID, &q.Sender, &q.EnvelopeBytes,
			&q.EnqueuedAtMs, &q.SentAtMs, &expires); err != nil {
			return nil, fmt.Errorf("store: scan queued envelope: %w", err)
		}
		if expires.Valid {
			v := expires.Int64
			q.ExpiresAtMs = &v
		}
		out = append(out, q)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list queued envelopes: %w", err)
	}
	return out, nil
}

// TrimQueuedEnvelopes bounds one device's unexpired queued inbox to maxCount
// rows, marking the oldest excess recipient rows as expired (state 4). The
// envelope bodies stay for idempotency and admin history. A maxCount <= 0
// disables the cap.
func (s *Store) TrimQueuedEnvelopes(ctx context.Context, deviceID []byte, maxCount int, nowMs int64) (int64, error) {
	if maxCount <= 0 {
		return 0, nil
	}
	if len(deviceID) != ids.DeviceIDSize {
		return 0, fmt.Errorf("%w: recipient is %d bytes", ErrInvalidMember, len(deviceID))
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("store: begin trim envelopes: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var queued int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*)
		  FROM envelopes e
		  JOIN envelope_recipients r ON r.envelope_id = e.envelope_id
		 WHERE r.device_id = ? AND r.state = 0 AND e.state = 0
		   AND (e.expires_at_ms IS NULL OR e.expires_at_ms > ?)`, deviceID, nowMs).Scan(&queued); err != nil {
		return 0, fmt.Errorf("store: count inbox for trim: %w", err)
	}
	if queued <= maxCount {
		if err := tx.Commit(); err != nil {
			return 0, fmt.Errorf("store: commit empty trim: %w", err)
		}
		return 0, nil
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT e.envelope_id
		  FROM envelopes e
		  JOIN envelope_recipients r ON r.envelope_id = e.envelope_id
		 WHERE r.device_id = ? AND r.state = 0 AND e.state = 0
		   AND (e.expires_at_ms IS NULL OR e.expires_at_ms > ?)
		 ORDER BY e.received_at_ms, e.envelope_id`, deviceID, nowMs)
	if err != nil {
		return 0, fmt.Errorf("store: list inbox for trim: %w", err)
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return 0, fmt.Errorf("store: scan inbox for trim: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return 0, fmt.Errorf("store: read inbox for trim: %w", err)
	}
	_ = rows.Close()
	excess := len(ids) - maxCount
	if excess <= 0 {
		if err := tx.Commit(); err != nil {
			return 0, fmt.Errorf("store: commit empty trim: %w", err)
		}
		return 0, nil
	}
	var trimmed int64
	for _, id := range ids[:excess] {
		res, err := tx.ExecContext(ctx, `
			UPDATE envelope_recipients SET state = 4
			 WHERE envelope_id = ? AND device_id = ? AND state = 0`, id, deviceID)
		if err != nil {
			return 0, fmt.Errorf("store: trim queued envelope: %w", err)
		}
		n, _ := res.RowsAffected()
		trimmed += n
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("store: commit trim envelopes: %w", err)
	}
	return trimmed, nil
}

// TrimAllQueuedEnvelopes applies maxCount to every device with queued rows.
// It is used when an administrator lowers the cap.
func (s *Store) TrimAllQueuedEnvelopes(ctx context.Context, maxCount int, nowMs int64) (int64, error) {
	if maxCount <= 0 {
		return 0, nil
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT DISTINCT device_id FROM envelope_recipients WHERE state = 0`)
	if err != nil {
		return 0, fmt.Errorf("store: list devices for trim: %w", err)
	}
	var devices [][]byte
	for rows.Next() {
		var id []byte
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return 0, fmt.Errorf("store: scan device for trim: %w", err)
		}
		devices = append(devices, append([]byte(nil), id...))
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return 0, fmt.Errorf("store: read devices for trim: %w", err)
	}
	_ = rows.Close()
	var total int64
	for _, id := range devices {
		n, err := s.TrimQueuedEnvelopes(ctx, id, maxCount, nowMs)
		if err != nil {
			return total, err
		}
		total += n
	}
	return total, nil
}

// PushableEnvelopeRecipients returns active recipients of an unexpired
// envelope that should be offered again when its sender retries the same
// (sender,msg_id) envelope. Delivered-but-not-application-acked rows (state 1)
// are included because the original application-level ClipAck may have been
// lost; the receiver's durable guard makes the second delivery harmless.
func (s *Store) PushableEnvelopeRecipients(ctx context.Context, envelopeID, nowMs int64) ([][]byte, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT r.device_id
		  FROM envelope_recipients r
		  JOIN envelopes e ON e.envelope_id = r.envelope_id
		  JOIN members m ON m.device_id = r.device_id
		 WHERE r.envelope_id = ? AND r.state IN (0,1)
		   AND e.state = 0
		   AND (e.expires_at_ms IS NULL OR e.expires_at_ms > ?)
		   AND m.state = 0
		 ORDER BY r.device_id`, envelopeID, nowMs)
	if err != nil {
		return nil, fmt.Errorf("store: pushable envelope recipients: %w", err)
	}
	defer rows.Close()
	out := make([][]byte, 0)
	for rows.Next() {
		var id []byte
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("store: scan pushable envelope recipient: %w", err)
		}
		out = append(out, append([]byte(nil), id...))
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: pushable envelope recipients: %w", err)
	}
	return out, nil
}

// AckDelivered applies a device's DeliveredAck batch: queued rows become
// delivered and get a delivered_at_ms. Repeated ids are harmless. A maximum of
// 64 message ids is accepted per protocol §7.11. It returns the number of rows
// that actually changed from queued to delivered.
func (s *Store) AckDelivered(ctx context.Context, deviceID []byte, msgIDs [][]byte, nowMs int64) (int64, error) {
	m, err := s.GetMember(ctx, deviceID)
	if err != nil {
		return 0, err
	}
	if !m.Active() {
		return 0, ErrMemberRevoked
	}
	if len(msgIDs) > MaxDeliveredBatch {
		return 0, fmt.Errorf("%w: %d message ids exceed batch %d", ErrInvalidEnvelope, len(msgIDs), MaxDeliveredBatch)
	}
	for i, id := range msgIDs {
		if len(id) != ids.MsgIDSize {
			return 0, fmt.Errorf("%w: msg_id %d is %d bytes", ErrInvalidEnvelope, i, len(id))
		}
	}
	if len(msgIDs) == 0 {
		return 0, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("store: begin delivered ack: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var changed int64
	for _, msgID := range msgIDs {
		res, err := tx.ExecContext(ctx,
			`UPDATE envelope_recipients
			    SET state = 1, delivered_at_ms = COALESCE(delivered_at_ms, ?)
			  WHERE device_id = ? AND state = 0
			    AND envelope_id IN (SELECT envelope_id FROM envelopes WHERE msg_id = ?)`,
			nowMs, deviceID, msgID)
		if err != nil {
			return 0, fmt.Errorf("store: mark envelope delivered: %w", err)
		}
		n, err := res.RowsAffected()
		if err != nil {
			return 0, fmt.Errorf("store: delivered rows: %w", err)
		}
		changed += n
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("store: commit delivered ack: %w", err)
	}
	return changed, nil
}

// ExpireEnvelopes marks active envelopes whose expires_at_ms has passed as
// expired and records their still-queued recipient rows as expired (state 4)
// so the admin console keeps the per-device delivery history. Expired
// recipients leave every inbox because all delivery queries require
// envelopes.state=0; the body row is retained for the idempotency tombstone.
func (s *Store) ExpireEnvelopes(ctx context.Context, nowMs int64) (int64, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("store: begin envelope expiry: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx,
		`UPDATE envelope_recipients SET state = 4
		  WHERE state = 0 AND envelope_id IN (
		    SELECT envelope_id FROM envelopes
		     WHERE state = 0 AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?)`, nowMs); err != nil {
		return 0, fmt.Errorf("store: expire recipient rows: %w", err)
	}
	res, err := tx.ExecContext(ctx,
		`UPDATE envelopes SET state = 1
		  WHERE state = 0 AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?`, nowMs)
	if err != nil {
		return 0, fmt.Errorf("store: expire envelopes: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("store: expire envelope rows: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("store: commit envelope expiry: %w", err)
	}
	return n, nil
}

// ClearExpiredEnvelopeBodies zeroes the ciphertext of envelopes that expired
// at least retentionMs ago. The row itself stays as the idempotency
// tombstone for (sender, msg_id), but the body (up to 256 KiB of inline
// clipboard content per envelope) is no longer needed: queued delivery only
// reads state=0 rows and a late duplicate re-supplies its own bytes. Without
// this sweep the envelopes table only ever grows.
func (s *Store) ClearExpiredEnvelopeBodies(ctx context.Context, nowMs, retentionMs int64) (int64, error) {
	if retentionMs < 0 {
		retentionMs = 0
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE envelopes SET body = X'', body_len = 0
		 WHERE state = 1 AND body_len > 0
		   AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?`, nowMs-retentionMs)
	if err != nil {
		return 0, fmt.Errorf("store: clear expired envelope bodies: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func cloneByteSlices(in [][]byte) [][]byte {
	out := make([][]byte, len(in))
	for i := range in {
		out[i] = append([]byte(nil), in[i]...)
	}
	return out
}

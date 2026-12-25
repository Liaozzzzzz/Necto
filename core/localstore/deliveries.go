package localstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/ids"
)

// DeliveryState is deliveries.state.
type DeliveryState uint8

const (
	DeliveryQueued  DeliveryState = 0
	DeliverySent    DeliveryState = 1
	DeliveryAcked   DeliveryState = 2
	DeliverySkipped DeliveryState = 3
	DeliveryFailed  DeliveryState = 4
	// DeliveryStored means the receiver saved a sensitive clip to its history
	// for manual confirmation. It is terminal: the content did arrive.
	DeliveryStored DeliveryState = 5
	// DeliveryRejected means the receiver deliberately refused the content
	// (permission or catch-up policy). It is terminal and distinct from a
	// transport failure.
	DeliveryRejected DeliveryState = 6
	// DeliveryExpired means the copy's TTL elapsed before any receiver
	// acknowledgement. It is terminal and distinct from a transport failure
	// so a manual retry cannot revive an expired copy.
	DeliveryExpired DeliveryState = 7
)

// Terminal reports whether no further retry should be scheduled.
func (s DeliveryState) Terminal() bool {
	return s == DeliveryAcked || s == DeliverySkipped || s == DeliveryFailed ||
		s == DeliveryStored || s == DeliveryRejected || s == DeliveryExpired
}

// Delivery is one per-recipient state for a local event. MsgID links it back
// to the single outbox row that carries the signed Envelope for that event.
type Delivery struct {
	EventID     []byte
	PeerID      []byte
	MsgID       []byte
	GroupID     []byte
	State       DeliveryState
	Attempts    int
	NextTryMs   int64
	CreatedAtMs int64
	UpdatedAtMs int64
	ExpiresAtMs int64
	AckedAtMs   int64
	Reason      string
	LastError   string
}

// Validate checks the delivery row's identity, state and timing.
func (d Delivery) Validate() error {
	if len(d.EventID) != ids.MsgIDSize {
		return fmt.Errorf("localstore: delivery event_id is %d bytes", len(d.EventID))
	}
	if len(d.PeerID) != ids.DeviceIDSize {
		return fmt.Errorf("localstore: delivery peer_id is %d bytes", len(d.PeerID))
	}
	if len(d.MsgID) != ids.MsgIDSize {
		return fmt.Errorf("localstore: delivery msg_id is %d bytes", len(d.MsgID))
	}
	switch d.State {
	case DeliveryQueued, DeliverySent, DeliveryAcked, DeliverySkipped, DeliveryFailed,
		DeliveryStored, DeliveryRejected, DeliveryExpired:
	default:
		return fmt.Errorf("localstore: unknown delivery state %d", d.State)
	}
	if d.CreatedAtMs <= 0 || d.UpdatedAtMs <= 0 || d.ExpiresAtMs <= d.CreatedAtMs {
		return errors.New("localstore: delivery timestamps are invalid")
	}
	return nil
}

// InsertDeliveries adds queued rows for one event and message. Existing
// (event, peer) rows are left unchanged so a repeated publish cannot reset a
// terminal or already-retried delivery.
func (s *Store) InsertDeliveries(ctx context.Context, eventID, msgID []byte, peers [][]byte, nowMs, nextTryMs, expiresAtMs int64) (int, error) {
	if len(eventID) != ids.MsgIDSize {
		return 0, fmt.Errorf("localstore: delivery event_id is %d bytes", len(eventID))
	}
	if len(msgID) != ids.MsgIDSize {
		return 0, fmt.Errorf("localstore: delivery msg_id is %d bytes", len(msgID))
	}
	if nowMs <= 0 || expiresAtMs <= nowMs {
		return 0, errors.New("localstore: delivery timestamps are invalid")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.insertDeliveriesLocked(ctx, eventID, msgID, peers, nowMs, nextTryMs, expiresAtMs)
}

// InsertRejectedDeliveries records recipients that were deliberately not sent
// content because of a local permission decision. The rows are already
// terminal and share the event's message id so the normal delivery view can
// show the reason without an outbox row existing for them.
func (s *Store) InsertRejectedDeliveries(ctx context.Context, groupID, eventID, msgID []byte, peers [][]byte, reason string, nowMs, expiresAtMs int64) (int, error) {
	if !validStoredGroupID(groupID) {
		return 0, errors.New("localstore: rejected delivery group_id is missing or all zero")
	}
	if len(eventID) != ids.MsgIDSize {
		return 0, fmt.Errorf("localstore: delivery event_id is %d bytes", len(eventID))
	}
	if len(msgID) != ids.MsgIDSize {
		return 0, fmt.Errorf("localstore: delivery msg_id is %d bytes", len(msgID))
	}
	if nowMs <= 0 || expiresAtMs <= nowMs {
		return 0, errors.New("localstore: delivery timestamps are invalid")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("localstore: begin rejected deliveries: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	seen := make(map[string]struct{}, len(peers))
	total := 0
	for _, peer := range peers {
		if len(peer) != ids.DeviceIDSize {
			return 0, fmt.Errorf("localstore: delivery peer_id is %d bytes", len(peer))
		}
		if _, ok := seen[string(peer)]; ok {
			continue
		}
		seen[string(peer)] = struct{}{}
		res, err := tx.ExecContext(ctx, `
			INSERT INTO deliveries(msg_id, peer_id, event_id, group_id, state, attempts, next_try_ms,
			                       created_at_ms, updated_at_ms, expires_at_ms, acked_at_ms, reason)
			VALUES (?,?,?,?,?,0,0,?,?,?,?,?)
			ON CONFLICT(msg_id, peer_id) DO NOTHING`,
			msgID, peer, eventID, groupID, int(DeliveryRejected), nowMs, nowMs, expiresAtMs, nowMs, reason)
		if err != nil {
			return 0, fmt.Errorf("localstore: insert rejected delivery: %w", err)
		}
		n, _ := res.RowsAffected()
		total += int(n)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("localstore: commit rejected deliveries: %w", err)
	}
	return total, nil
}

func (s *Store) groupForMessageLocked(ctx context.Context, tx *sql.Tx, msgID []byte) ([]byte, error) {
	var groupID []byte
	err := tx.QueryRowContext(ctx, `SELECT group_id FROM outbox WHERE msg_id = ?`, msgID).Scan(&groupID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("localstore: delivery message %x has no outbox row", msgID)
		}
		return nil, fmt.Errorf("localstore: read delivery group: %w", err)
	}
	if !validStoredGroupID(groupID) {
		return nil, fmt.Errorf("localstore: delivery group_id is missing or all zero")
	}
	return groupID, nil
}

func (s *Store) insertDeliveriesLocked(ctx context.Context, eventID, msgID []byte, peers [][]byte, nowMs, nextTryMs, expiresAtMs int64) (int, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("localstore: begin deliveries: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	groupID, err := s.groupForMessageLocked(ctx, tx, msgID)
	if err != nil {
		return 0, err
	}
	seen := make(map[string]struct{}, len(peers))
	total := 0
	for _, peer := range peers {
		if len(peer) != ids.DeviceIDSize {
			return 0, fmt.Errorf("localstore: delivery peer_id is %d bytes", len(peer))
		}
		if _, ok := seen[string(peer)]; ok {
			continue
		}
		seen[string(peer)] = struct{}{}
		res, err := tx.ExecContext(ctx, `
			INSERT INTO deliveries(msg_id, peer_id, event_id, group_id, state, attempts, next_try_ms,
			                       created_at_ms, updated_at_ms, expires_at_ms)
			VALUES (?,?,?,?,0,0,?,?,?,?)
			ON CONFLICT(msg_id, peer_id) DO NOTHING`,
			msgID, peer, eventID, groupID, nextTryMs, nowMs, nowMs, expiresAtMs)
		if err != nil {
			return 0, fmt.Errorf("localstore: insert delivery: %w", err)
		}
		n, _ := res.RowsAffected()
		total += int(n)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("localstore: commit deliveries: %w", err)
	}
	return total, nil
}

// EnqueueOutboxWithDeliveries atomically inserts one outbox row and its
// per-recipient deliveries. Use it for events that need an application-level
// ClipAck; an empty peer list is allowed and behaves like EnqueueOutbox.
func (s *Store) EnqueueOutboxWithDeliveries(ctx context.Context, e OutboxEntry, eventID []byte, peers [][]byte, nextTryMs, expiresAtMs int64) error {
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
		return errors.New("localstore: outbox created_at_ms must be positive")
	}
	if e.State < 0 || e.State > 3 {
		return fmt.Errorf("localstore: invalid outbox state %d", e.State)
	}
	if len(peers) > 0 {
		if len(eventID) != ids.MsgIDSize {
			return fmt.Errorf("localstore: delivery event_id is %d bytes", len(eventID))
		}
		if expiresAtMs <= e.CreatedAtMs {
			return errors.New("localstore: delivery timestamps are invalid")
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("localstore: store is closed")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin event outbox: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO outbox(msg_id, group_id, kind, recipients, payload, created_at_ms, expires_at_ms, state, attempts, next_try_ms, last_error)
		VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
		e.MsgID, e.GroupID, e.Kind, len(peers), e.Payload, e.CreatedAtMs, e.ExpiresAtMs,
		e.State, e.Attempts, nullablePositive(e.NextTryMs), nullIfEmpty(e.LastError)); err != nil {
		if isUniqueConstraint(err) {
			return fmt.Errorf("localstore: outbox message %x already exists", e.MsgID)
		}
		return fmt.Errorf("localstore: enqueue event outbox: %w", err)
	}
	seen := make(map[string]struct{}, len(peers))
	for _, peer := range peers {
		if len(peer) != ids.DeviceIDSize {
			return fmt.Errorf("localstore: delivery peer_id is %d bytes", len(peer))
		}
		if _, ok := seen[string(peer)]; ok {
			continue
		}
		seen[string(peer)] = struct{}{}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO deliveries(event_id, peer_id, msg_id, group_id, state, attempts, next_try_ms,
			                       created_at_ms, updated_at_ms, expires_at_ms)
			VALUES (?,?,?,?,0,0,?,?,?,?)
			ON CONFLICT(msg_id, peer_id) DO NOTHING`,
			eventID, peer, e.MsgID, e.GroupID, nextTryMs, e.CreatedAtMs, e.CreatedAtMs, expiresAtMs); err != nil {
			return fmt.Errorf("localstore: insert event delivery: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit event outbox: %w", err)
	}
	return nil
}

const deliveryColumns = `event_id, peer_id, msg_id, group_id, state, attempts, next_try_ms,
	created_at_ms, updated_at_ms, expires_at_ms, acked_at_ms, reason, last_error`

func scanDelivery(scanner interface{ Scan(...any) error }) (Delivery, error) {
	var d Delivery
	var state int
	var acked sql.NullInt64
	var reason, lastError sql.NullString
	err := scanner.Scan(&d.EventID, &d.PeerID, &d.MsgID, &d.GroupID, &state, &d.Attempts, &d.NextTryMs,
		&d.CreatedAtMs, &d.UpdatedAtMs, &d.ExpiresAtMs, &acked, &reason, &lastError)
	if err != nil {
		return d, err
	}
	d.State = DeliveryState(state)
	if acked.Valid {
		d.AckedAtMs = acked.Int64
	}
	if reason.Valid {
		d.Reason = reason.String
	}
	if lastError.Valid {
		d.LastError = lastError.String
	}
	return d, nil
}

func (s *Store) queryDeliveries(ctx context.Context, query string, args ...any) ([]Delivery, error) {
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("localstore: list deliveries: %w", err)
	}
	defer rows.Close()
	out := make([]Delivery, 0)
	for rows.Next() {
		d, err := scanDelivery(rows)
		if err != nil {
			return nil, fmt.Errorf("localstore: scan delivery: %w", err)
		}
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: list deliveries: %w", err)
	}
	return out, nil
}

// DeliveriesForEvent lists the per-recipient ledger for one local event.
func (s *Store) DeliveriesForEvent(ctx context.Context, eventID []byte) ([]Delivery, error) {
	if len(eventID) != ids.MsgIDSize {
		return nil, fmt.Errorf("localstore: delivery event_id is %d bytes", len(eventID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.queryDeliveries(ctx, `SELECT `+deliveryColumns+`
		FROM deliveries WHERE event_id = ? ORDER BY created_at_ms, peer_id`, eventID)
}

// DeliveriesForMessage lists every recipient associated with one outbox row.
func (s *Store) DeliveriesForMessage(ctx context.Context, msgID []byte) ([]Delivery, error) {
	if len(msgID) != ids.MsgIDSize {
		return nil, fmt.Errorf("localstore: delivery msg_id is %d bytes", len(msgID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.queryDeliveries(ctx, `SELECT `+deliveryColumns+`
		FROM deliveries WHERE msg_id = ? ORDER BY created_at_ms, peer_id`, msgID)
}

// PendingDeliveriesForPeer lists every non-terminal recipient row aimed at
// one peer. It is used when a permission changes: already-delivered content
// stays terminal, while not-yet-delivered content must be re-evaluated before
// the next retry.
func (s *Store) PendingDeliveriesForPeer(ctx context.Context, peerID []byte) ([]Delivery, error) {
	if len(peerID) != ids.DeviceIDSize {
		return nil, fmt.Errorf("localstore: delivery peer_id is %d bytes", len(peerID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.queryDeliveries(ctx, `SELECT `+deliveryColumns+`
		FROM deliveries WHERE peer_id = ? AND state IN (0,1)
		ORDER BY created_at_ms, event_id`, peerID)
}

// ListEventsSentTo returns local history events that were addressed to one
// peer, newest first. It backs the per-recipient history filter; the caller
// can then call DeliveriesForEvent to inspect each recipient's state.
func (s *Store) ListEventsSentTo(ctx context.Context, peerID []byte, limit int) ([]Event, error) {
	if len(peerID) != ids.DeviceIDSize {
		return nil, fmt.Errorf("localstore: delivery peer_id is %d bytes", len(peerID))
	}
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.QueryContext(ctx, `SELECT `+eventColumns+`
		  FROM clip_events e
		  JOIN clip_contents c ON c.content_id = e.content_id
		 WHERE EXISTS (SELECT 1 FROM deliveries d
		                WHERE d.event_id = e.event_id AND d.peer_id = ?)
		 ORDER BY e.received_at_ms DESC, e.event_id DESC
		 LIMIT ?`, peerID, limit)
	if err != nil {
		return nil, fmt.Errorf("localstore: list events sent to peer: %w", err)
	}
	defer rows.Close()
	out := make([]Event, 0)
	for rows.Next() {
		ev, err := scanEvent(rows)
		if err != nil {
			return nil, fmt.Errorf("localstore: scan event sent to peer: %w", err)
		}
		out = append(out, ev)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: list events sent to peer: %w", err)
	}
	return out, nil
}

// DueDeliveryMessages returns distinct messages with non-terminal deliveries
// whose retry time has arrived.
func (s *Store) DueDeliveryMessages(ctx context.Context, nowMs int64, limit int) ([][]byte, error) {
	return s.deliveryMessages(ctx, nowMs, limit, true)
}

// PendingDeliveryMessages returns all messages with non-terminal deliveries
// that are still within their retry window. It is used for an immediate sweep
// after reconnecting.
func (s *Store) PendingDeliveryMessages(ctx context.Context, nowMs int64, limit int) ([][]byte, error) {
	return s.deliveryMessages(ctx, nowMs, limit, false)
}

func (s *Store) deliveryMessages(ctx context.Context, nowMs int64, limit int, dueOnly bool) ([][]byte, error) {
	if limit <= 0 {
		limit = 64
	}
	if limit > 1000 {
		limit = 1000
	}
	query := `SELECT msg_id FROM deliveries
		 WHERE state IN (0,1) AND expires_at_ms > ?`
	args := []any{nowMs}
	if dueOnly {
		query += ` AND next_try_ms <= ?`
		args = append(args, nowMs)
	}
	query += ` GROUP BY msg_id ORDER BY MIN(next_try_ms), msg_id LIMIT ?`
	args = append(args, limit)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("localstore: list delivery messages: %w", err)
	}
	defer rows.Close()
	out := make([][]byte, 0)
	for rows.Next() {
		var id []byte
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("localstore: scan delivery message: %w", err)
		}
		out = append(out, append([]byte(nil), id...))
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: list delivery messages: %w", err)
	}
	return out, nil
}

// MarkDeliveriesSent advances queued rows to sent after the hub's
// queue-level EnvelopeAck. Terminal rows are left untouched.
func (s *Store) MarkDeliveriesSent(ctx context.Context, msgID []byte, nowMs int64) (int64, error) {
	if len(msgID) != ids.MsgIDSize {
		return 0, fmt.Errorf("localstore: delivery msg_id is %d bytes", len(msgID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE deliveries SET state = 1, updated_at_ms = ?
		 WHERE msg_id = ? AND state = 0`, nowMs, msgID)
	if err != nil {
		return 0, fmt.Errorf("localstore: mark deliveries sent: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// DeferDeliveriesByMessage records one resend attempt and schedules the next
// retry. It only touches non-terminal deliveries.
func (s *Store) DeferDeliveriesByMessage(ctx context.Context, msgID []byte, nextTryMs int64, lastError string, nowMs int64) (int64, error) {
	if len(msgID) != ids.MsgIDSize {
		return 0, fmt.Errorf("localstore: delivery msg_id is %d bytes", len(msgID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE deliveries
		   SET attempts = attempts + 1, next_try_ms = ?, updated_at_ms = ?,
		       last_error = NULLIF(?, '')
		 WHERE msg_id = ? AND state IN (0,1)`,
		nextTryMs, nowMs, lastError, msgID)
	if err != nil {
		return 0, fmt.Errorf("localstore: defer deliveries: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// FailDeliveriesByMessage marks all non-terminal recipients of a message
// failed, for example after the hub rejects the envelope.
func (s *Store) FailDeliveriesByMessage(ctx context.Context, msgID []byte, reason string, nowMs int64) (int64, error) {
	if len(msgID) != ids.MsgIDSize {
		return 0, fmt.Errorf("localstore: delivery msg_id is %d bytes", len(msgID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE deliveries
		   SET state = 4, next_try_ms = 0, updated_at_ms = ?, last_error = NULLIF(?, '')
		 WHERE msg_id = ? AND state IN (0,1)`, nowMs, reason, msgID)
	if err != nil {
		return 0, fmt.Errorf("localstore: fail deliveries: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// FailDeliveriesForPeer marks every non-terminal delivery aimed at one peer
// as failed. It is used when the hub no longer lists that device (removed or
// revoked) so the retry sweep stops resending envelopes for a device that can
// never fetch them.
func (s *Store) FailDeliveriesForPeer(ctx context.Context, peerID []byte, reason string, nowMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE deliveries
		   SET state = 4, next_try_ms = 0, updated_at_ms = ?, last_error = ?
		 WHERE peer_id = ? AND state IN (0, 1)`, nowMs, reason, peerID)
	if err != nil {
		return 0, fmt.Errorf("localstore: fail deliveries for peer: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// FailDeliveriesForPeerInGroup fails only the non-terminal copies belonging
// to one group. Server membership loss must not affect the same device's
// still-valid local-pair copies.
func (s *Store) FailDeliveriesForPeerInGroup(ctx context.Context, groupID, peerID []byte, reason string, nowMs int64) (int64, error) {
	if len(groupID) != ids.GroupIDSize || len(peerID) != ids.DeviceIDSize {
		return 0, errors.New("localstore: invalid group or peer id")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE deliveries
		   SET state = 4, next_try_ms = 0, updated_at_ms = ?, last_error = ?
		 WHERE group_id = ? AND peer_id = ? AND state IN (0, 1)`, nowMs, reason, groupID, peerID)
	if err != nil {
		return 0, fmt.Errorf("localstore: fail deliveries for peer in group: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// ExpireDeliveries marks pending deliveries past their retry window expired.
func (s *Store) ExpireDeliveries(ctx context.Context, nowMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE deliveries
		   SET state = 7, next_try_ms = 0, updated_at_ms = ?,
		       last_error = 'delivery retry window expired'
		 WHERE state IN (0,1) AND expires_at_ms <= ?`, nowMs, nowMs)
	if err != nil {
		return 0, fmt.Errorf("localstore: expire deliveries: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// AckDelivery applies one ClipAck result to a sender-side delivery row. It
// only updates a non-terminal row for the matching (event, peer), and returns
// false for duplicates, unknown events, or acks from a device not targeted.
func (s *Store) AckDelivery(ctx context.Context, eventID, peerID []byte, result uint8, reason string, nowMs int64) (bool, error) {
	return s.ackDelivery(ctx, eventID, nil, peerID, result, reason, nowMs)
}

// AckDeliveryForGroup applies one ClipAck to the copy delivered in one group.
func (s *Store) AckDeliveryForGroup(ctx context.Context, eventID, groupID, peerID []byte, result uint8, reason string, nowMs int64) (bool, error) {
	return s.ackDelivery(ctx, eventID, groupID, peerID, result, reason, nowMs)
}

func (s *Store) ackDelivery(ctx context.Context, eventID, groupID, peerID []byte, result uint8, reason string, nowMs int64) (bool, error) {
	if len(eventID) != ids.MsgIDSize {
		return false, fmt.Errorf("localstore: delivery event_id is %d bytes", len(eventID))
	}
	if len(peerID) != ids.DeviceIDSize {
		return false, fmt.Errorf("localstore: delivery peer_id is %d bytes", len(peerID))
	}
	var state DeliveryState
	switch result {
	case 0:
		state = DeliveryAcked
	case 1:
		state = DeliverySkipped
	case 2:
		state = DeliveryFailed
	case 3:
		state = DeliveryStored
	case 4:
		state = DeliveryRejected
	default:
		state = DeliveryFailed
		if reason == "" {
			reason = "unknown ClipAck result"
		}
	}
	lastError := reason
	if state == DeliveryAcked {
		lastError = ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	query := `
		UPDATE deliveries
		   SET state = ?, acked_at_ms = ?, updated_at_ms = ?, next_try_ms = 0,
		       reason = CASE WHEN ? <> '' THEN ? ELSE reason END,
		       last_error = NULLIF(?, '')
		 WHERE event_id = ? AND peer_id = ? AND state IN (0,1)`
	args := []any{int(state), nowMs, nowMs, reason, reason, lastError, eventID, peerID}
	if len(groupID) == ids.GroupIDSize {
		query += ` AND group_id = ?`
		args = append(args, groupID)
	}
	res, err := s.db.ExecContext(ctx, query, args...)
	if err != nil {
		return false, fmt.Errorf("localstore: ack delivery: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// RetryDelivery force-resets every group copy for one recipient for a manual
// resend. UI/device-level retry should use RetryRetryableDelivery so already
// successful or deliberately rejected copies keep their terminal state.
func (s *Store) RetryDelivery(ctx context.Context, eventID, peerID []byte, nowMs, nextTryMs, expiresAtMs int64) (bool, error) {
	return s.retryDelivery(ctx, eventID, nil, peerID, nowMs, nextTryMs, expiresAtMs, false)
}

// RetryRetryableDelivery resets only queued/sent/failed copies for one
// recipient, leaving acked, stored, skipped and rejected copies untouched.
func (s *Store) RetryRetryableDelivery(ctx context.Context, eventID, peerID []byte, nowMs, nextTryMs, expiresAtMs int64) (bool, error) {
	return s.retryDelivery(ctx, eventID, nil, peerID, nowMs, nextTryMs, expiresAtMs, true)
}

// RetryDeliveryForGroup force-resets one recipient's copies in one group.
func (s *Store) RetryDeliveryForGroup(ctx context.Context, eventID, groupID, peerID []byte, nowMs, nextTryMs, expiresAtMs int64) (bool, error) {
	return s.retryDelivery(ctx, eventID, groupID, peerID, nowMs, nextTryMs, expiresAtMs, false)
}

// RetryRetryableDeliveryForGroup is the group-scoped form of
// RetryRetryableDelivery.
func (s *Store) RetryRetryableDeliveryForGroup(ctx context.Context, eventID, groupID, peerID []byte, nowMs, nextTryMs, expiresAtMs int64) (bool, error) {
	return s.retryDelivery(ctx, eventID, groupID, peerID, nowMs, nextTryMs, expiresAtMs, true)
}

func (s *Store) retryDelivery(ctx context.Context, eventID, groupID, peerID []byte, nowMs, nextTryMs, expiresAtMs int64, retryableOnly bool) (bool, error) {
	if len(eventID) != ids.MsgIDSize {
		return false, fmt.Errorf("localstore: delivery event_id is %d bytes", len(eventID))
	}
	if len(peerID) != ids.DeviceIDSize {
		return false, fmt.Errorf("localstore: delivery peer_id is %d bytes", len(peerID))
	}
	if nowMs <= 0 || expiresAtMs <= nowMs {
		return false, errors.New("localstore: delivery timestamps are invalid")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	query := `
		UPDATE deliveries
		   SET state = 0, attempts = 0, next_try_ms = ?, updated_at_ms = ?,
		       expires_at_ms = ?, acked_at_ms = NULL, reason = NULL, last_error = NULL
		 WHERE event_id = ? AND peer_id = ?`
	args := []any{nextTryMs, nowMs, expiresAtMs, eventID, peerID}
	if retryableOnly {
		query += ` AND state NOT IN (2, 3, 5, 6, 7)`
	}
	if len(groupID) == ids.GroupIDSize {
		query += ` AND group_id = ?`
		args = append(args, groupID)
	}
	res, err := s.db.ExecContext(ctx, query, args...)
	if err != nil {
		return false, fmt.Errorf("localstore: retry delivery: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return false, ErrNotFound
	}
	return true, nil
}

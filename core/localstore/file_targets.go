package localstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/liaozzzzzz/necto/core/ids"
)

// FileTargetState is the durable delivery state for one recipient of an
// outgoing file transfer. Values intentionally mirror the mobile share-target
// vocabulary.
type FileTargetState uint8

const (
	FileTargetPending   FileTargetState = 0
	FileTargetSending   FileTargetState = 1
	FileTargetDelivered FileTargetState = 2
	FileTargetRejected  FileTargetState = 3
	FileTargetFailed    FileTargetState = 4
	FileTargetCancelled FileTargetState = 5
)

func (s FileTargetState) Terminal() bool {
	return s == FileTargetDelivered || s == FileTargetRejected ||
		s == FileTargetFailed || s == FileTargetCancelled
}

func (s FileTargetState) String() string {
	switch s {
	case FileTargetPending:
		return "pending"
	case FileTargetSending:
		return "sending"
	case FileTargetDelivered:
		return "delivered"
	case FileTargetRejected:
		return "rejected"
	case FileTargetFailed:
		return "failed"
	case FileTargetCancelled:
		return "cancelled"
	default:
		return "unknown"
	}
}

// FileTarget is one per-recipient row belonging to an outgoing transfer copy.
type FileTarget struct {
	TransferID       []byte
	PeerID           []byte
	State            FileTargetState
	RetryCount       int
	Reason           string
	UpdatedAtMs      int64
	Route            string
	RouteEpoch       uint32
	NextTryMs        int64
	LastError        string
	LastProgressAtMs int64
	RetryBudget      int
	BytesDone        int64
}

// ApplyFileTargetTransition commits the complete reducer result with a
// compare-and-swap on the currently observed state and route epoch. It keeps
// retry_count, route, next_try_ms and terminal state in one SQLite write so a
// late LAN/hub event cannot interleave between separate RecordRetry and
// SetRoute calls.
func (s *Store) ApplyFileTargetTransition(ctx context.Context, transferID, peerID []byte,
	expectedState FileTargetState, expectedEpoch uint32, next FileTarget, nowMs int64) (bool, error) {
	if len(transferID) != ids.TransferIDSize || len(peerID) != ids.DeviceIDSize || nowMs <= 0 {
		return false, errors.New("localstore: invalid file target transition identity")
	}
	if err := next.Validate(); err != nil {
		return false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE file_targets
		   SET state = ?, retry_count = ?, reason = ?, updated_at_ms = ?,
		       route = ?, route_epoch = ?, next_try_ms = ?, last_error = ?,
		       last_progress_at_ms = MAX(last_progress_at_ms, ?),
		       retry_budget = ?, bytes_done = MAX(bytes_done, ?)
		 WHERE transfer_id = ? AND peer_id = ? AND state = ? AND route_epoch = ?`,
		int(next.State), next.RetryCount, next.Reason, nowMs,
		next.Route, int64(next.RouteEpoch), next.NextTryMs, next.LastError,
		next.LastProgressAtMs, next.RetryBudget, next.BytesDone,
		transferID, peerID, int(expectedState), int64(expectedEpoch))
	if err != nil {
		return false, fmt.Errorf("localstore: apply file target transition: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func (t FileTarget) Validate() error {
	if len(t.TransferID) != ids.TransferIDSize {
		return fmt.Errorf("localstore: file target transfer_id is %d bytes", len(t.TransferID))
	}
	if len(t.PeerID) != ids.DeviceIDSize {
		return fmt.Errorf("localstore: file target peer_id is %d bytes", len(t.PeerID))
	}
	switch t.State {
	case FileTargetPending, FileTargetSending, FileTargetDelivered,
		FileTargetRejected, FileTargetFailed, FileTargetCancelled:
	default:
		return fmt.Errorf("localstore: unknown file target state %d", t.State)
	}
	if t.Route != "" && t.Route != "lan" && t.Route != "hub" {
		return fmt.Errorf("localstore: unknown file target route %q", t.Route)
	}
	if t.RetryBudget < 0 {
		return fmt.Errorf("localstore: negative file target retry_budget %d", t.RetryBudget)
	}
	if t.BytesDone < 0 {
		return fmt.Errorf("localstore: negative file target bytes_done %d", t.BytesDone)
	}
	return nil
}

// AddFileTargets records the initial pending recipient rows for a transfer.
// Existing rows are kept so a retry/reconnect cannot reset terminal state.
func (s *Store) AddFileTargets(ctx context.Context, transferID []byte, peers [][]byte, nowMs int64) error {
	if len(transferID) != ids.TransferIDSize {
		return fmt.Errorf("localstore: file target transfer_id is %d bytes", len(transferID))
	}
	if nowMs <= 0 {
		return errors.New("localstore: file target timestamp must be positive")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin file targets: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	seen := make(map[string]struct{}, len(peers))
	for _, peer := range peers {
		if len(peer) != ids.DeviceIDSize {
			return fmt.Errorf("localstore: file target peer_id is %d bytes", len(peer))
		}
		if _, dup := seen[string(peer)]; dup {
			continue
		}
		seen[string(peer)] = struct{}{}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO file_targets(transfer_id, peer_id, state, retry_count, reason, updated_at_ms, last_progress_at_ms)
			VALUES (?,?,0,0,'',?,?)
			ON CONFLICT(transfer_id, peer_id) DO NOTHING`,
			transferID, peer, nowMs, nowMs); err != nil {
			return fmt.Errorf("localstore: add file target: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit file targets: %w", err)
	}
	return nil
}

// SetFileTargetState updates one recipient row. A terminal state is never
// revived by a late event; only a non-terminal row can move forward.
func (s *Store) SetFileTargetState(ctx context.Context, transferID, peerID []byte, state FileTargetState, reason string, nowMs int64) (bool, error) {
	if len(transferID) != ids.TransferIDSize || len(peerID) != ids.DeviceIDSize {
		return false, errors.New("localstore: invalid file target identity")
	}
	if nowMs <= 0 {
		return false, errors.New("localstore: file target timestamp must be positive")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		UPDATE file_targets
		   SET state = ?, reason = ?, last_error = ?, updated_at_ms = ?,
		       next_try_ms = CASE WHEN ? IN (2,3,4,5) THEN 0 ELSE next_try_ms END
		 WHERE transfer_id = ? AND peer_id = ?
		   AND state IN (0, 1)`,
		int(state), reason, reason, nowMs, int(state), transferID, peerID)
	if err != nil {
		return false, fmt.Errorf("localstore: update file target state: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// SetAllFileTargetsState updates every non-terminal recipient row. It is used
// when the whole transfer terminates (global send error or global cancel).
func (s *Store) SetAllFileTargetsState(ctx context.Context, transferID []byte, state FileTargetState, reason string, nowMs int64) error {
	if len(transferID) != ids.TransferIDSize {
		return errors.New("localstore: invalid file target transfer id")
	}
	if nowMs <= 0 {
		return errors.New("localstore: file target timestamp must be positive")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.db.ExecContext(ctx, `
		UPDATE file_targets
		   SET state = ?, reason = ?, last_error = ?, updated_at_ms = ?,
		       next_try_ms = CASE WHEN ? IN (2,3,4,5) THEN 0 ELSE next_try_ms END
		 WHERE transfer_id = ? AND state IN (0, 1)`,
		int(state), reason, reason, nowMs, int(state), transferID); err != nil {
		return fmt.Errorf("localstore: update all file targets: %w", err)
	}
	return nil
}

// ListFileTargets returns all recipients for one transfer in peer order.
func (s *Store) ListFileTargets(ctx context.Context, transferID []byte) ([]FileTarget, error) {
	if len(transferID) != ids.TransferIDSize {
		return nil, errors.New("localstore: invalid file target transfer id")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.QueryContext(ctx, `
		SELECT transfer_id, peer_id, state, retry_count, reason, updated_at_ms,
		       route, route_epoch, next_try_ms, last_error, last_progress_at_ms, retry_budget, bytes_done
		  FROM file_targets WHERE transfer_id = ? ORDER BY peer_id`, transferID)
	if err != nil {
		return nil, fmt.Errorf("localstore: list file targets: %w", err)
	}
	defer rows.Close()
	out := make([]FileTarget, 0)
	for rows.Next() {
		var t FileTarget
		var state int
		var routeEpoch int64
		if err := rows.Scan(&t.TransferID, &t.PeerID, &state, &t.RetryCount,
			&t.Reason, &t.UpdatedAtMs, &t.Route, &routeEpoch, &t.NextTryMs,
			&t.LastError, &t.LastProgressAtMs, &t.RetryBudget, &t.BytesDone); err != nil {
			return nil, fmt.Errorf("localstore: scan file target: %w", err)
		}
		t.State = FileTargetState(state)
		if routeEpoch < 0 || routeEpoch > int64(^uint32(0)) {
			return nil, fmt.Errorf("localstore: file target route_epoch %d out of range", routeEpoch)
		}
		t.RouteEpoch = uint32(routeEpoch)
		if err := t.Validate(); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read file targets: %w", err)
	}
	return out, nil
}

// GetFileTarget returns one recipient row or sql.ErrNoRows.
func (s *Store) GetFileTarget(ctx context.Context, transferID, peerID []byte) (FileTarget, error) {
	if len(transferID) != ids.TransferIDSize || len(peerID) != ids.DeviceIDSize {
		return FileTarget{}, errors.New("localstore: invalid file target identity")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var t FileTarget
	var state int
	err := s.db.QueryRowContext(ctx, `
		SELECT transfer_id, peer_id, state, retry_count, reason, updated_at_ms,
		       route, route_epoch, next_try_ms, last_error, last_progress_at_ms, retry_budget, bytes_done
		  FROM file_targets WHERE transfer_id = ? AND peer_id = ?`,
		transferID, peerID).Scan(&t.TransferID, &t.PeerID, &state, &t.RetryCount,
		&t.Reason, &t.UpdatedAtMs, &t.Route, &t.RouteEpoch, &t.NextTryMs,
		&t.LastError, &t.LastProgressAtMs, &t.RetryBudget, &t.BytesDone)
	if err != nil {
		return FileTarget{}, err
	}
	t.State = FileTargetState(state)
	return t, nil
}

// IncrementFileTargetRetry counts one failed attempt for a recipient and
// returns the new count. The row stays failed until a retry is scheduled.
func (s *Store) IncrementFileTargetRetry(ctx context.Context, transferID, peerID []byte, nowMs int64) (int, error) {
	if len(transferID) != ids.TransferIDSize || len(peerID) != ids.DeviceIDSize {
		return 0, errors.New("localstore: invalid file target identity")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.db.ExecContext(ctx, `
		UPDATE file_targets
		   SET retry_count = retry_count + 1, updated_at_ms = ?
		 WHERE transfer_id = ? AND peer_id = ?`,
		nowMs, transferID, peerID); err != nil {
		return 0, fmt.Errorf("localstore: increment file target retry: %w", err)
	}
	var count int
	if err := s.db.QueryRowContext(ctx, `
		SELECT retry_count FROM file_targets WHERE transfer_id = ? AND peer_id = ?`,
		transferID, peerID).Scan(&count); err != nil {
		return 0, fmt.Errorf("localstore: read file target retry: %w", err)
	}
	return count, nil
}

// SetFileTargetRoute atomically records the target's active route attempt.
// A stale route epoch is rejected (changed=false), which lets callers drop
// late LAN/hub events without moving a newer attempt backwards. A new attempt
// must pass an epoch strictly greater than the stored one.
func (s *Store) SetFileTargetRoute(ctx context.Context, transferID, peerID []byte,
	route string, routeEpoch uint32, nextTryMs int64, lastError string, nowMs int64) (bool, error) {
	if len(transferID) != ids.TransferIDSize || len(peerID) != ids.DeviceIDSize {
		return false, errors.New("localstore: invalid file target identity")
	}
	if route != "" && route != "lan" && route != "hub" {
		return false, fmt.Errorf("localstore: unknown file target route %q", route)
	}
	if routeEpoch == 0 || nowMs <= 0 {
		return false, errors.New("localstore: route epoch and timestamp must be positive")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE file_targets
		   SET route = ?, route_epoch = ?, next_try_ms = ?, last_error = ?,
		       last_progress_at_ms = CASE WHEN last_progress_at_ms = 0 THEN ? ELSE last_progress_at_ms END,
		       updated_at_ms = ?
		 WHERE transfer_id = ? AND peer_id = ? AND state IN (0,1)
		   AND route_epoch < ?`,
		route, int64(routeEpoch), nextTryMs, lastError, nowMs, nowMs,
		transferID, peerID, int64(routeEpoch))
	if err != nil {
		return false, fmt.Errorf("localstore: set file target route: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// RecordFileTargetRetry records one recoverable failure and clears retry
// scheduling when the budget is exhausted. It is called for a new actual
// attempt (including the first LAN -> hub fallback), not for a no-progress
// offline wait. The caller supplies the already-computed exponential backoff.
func (s *Store) RecordFileTargetRetry(ctx context.Context, transferID, peerID []byte,
	retryBudget int, nextTryMs int64, reason string, nowMs int64) (int, bool, error) {
	if len(transferID) != ids.TransferIDSize || len(peerID) != ids.DeviceIDSize {
		return 0, false, errors.New("localstore: invalid file target identity")
	}
	if retryBudget < 0 || nowMs <= 0 {
		return 0, false, errors.New("localstore: invalid file target retry parameters")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, false, errors.New("localstore: store is closed")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, false, fmt.Errorf("localstore: begin file target retry: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var count int
	err = tx.QueryRowContext(ctx, `
		SELECT retry_count FROM file_targets
		 WHERE transfer_id = ? AND peer_id = ? AND state IN (0,1)`,
		transferID, peerID).Scan(&count)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("localstore: read file target retry: %w", err)
	}
	count++
	exhausted := count > retryBudget
	if exhausted {
		_, err = tx.ExecContext(ctx, `
			UPDATE file_targets
			   SET retry_count = ?, state = ?, reason = ?, last_error = ?, next_try_ms = 0,
			       updated_at_ms = ?
			 WHERE transfer_id = ? AND peer_id = ? AND state IN (0,1)`,
			count, int(FileTargetFailed), "retry_limit", reason, nowMs, transferID, peerID)
	} else {
		_, err = tx.ExecContext(ctx, `
			UPDATE file_targets
			   SET retry_count = ?, next_try_ms = ?, last_error = ?, updated_at_ms = ?
			 WHERE transfer_id = ? AND peer_id = ? AND state IN (0,1)`,
			count, nextTryMs, reason, nowMs, transferID, peerID)
	}
	if err != nil {
		return 0, false, fmt.Errorf("localstore: record file target retry: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, false, fmt.Errorf("localstore: commit file target retry: %w", err)
	}
	return count, exhausted, nil
}

// ListDueFileTargets returns non-terminal targets whose retry is due. A
// next_try_ms of zero means immediately eligible for a first attempt; callers
// that only want backoff wakeups can pass dueOnly=true.
func (s *Store) ListDueFileTargets(ctx context.Context, nowMs int64, dueOnly bool, limit int) ([]FileTarget, error) {
	if limit <= 0 || limit > 1000 {
		limit = 1000
	}
	query := `SELECT transfer_id, peer_id, state, retry_count, reason, updated_at_ms,
	                 route, route_epoch, next_try_ms, last_error, last_progress_at_ms, retry_budget, bytes_done
	            FROM file_targets WHERE state IN (0,1)`
	args := []any{}
	if dueOnly {
		query += ` AND next_try_ms > 0 AND next_try_ms <= ?`
		args = append(args, nowMs)
	} else {
		query += ` AND (next_try_ms = 0 OR next_try_ms <= ?)`
		args = append(args, nowMs)
	}
	query += ` ORDER BY next_try_ms, updated_at_ms, transfer_id, peer_id LIMIT ?`
	args = append(args, limit)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("localstore: list due file targets: %w", err)
	}
	defer rows.Close()
	out := make([]FileTarget, 0)
	for rows.Next() {
		var t FileTarget
		var state int
		var routeEpoch int64
		if err := rows.Scan(&t.TransferID, &t.PeerID, &state, &t.RetryCount,
			&t.Reason, &t.UpdatedAtMs, &t.Route, &routeEpoch, &t.NextTryMs,
			&t.LastError, &t.LastProgressAtMs, &t.RetryBudget, &t.BytesDone); err != nil {
			return nil, fmt.Errorf("localstore: scan due file target: %w", err)
		}
		if routeEpoch < 0 || routeEpoch > int64(^uint32(0)) {
			return nil, fmt.Errorf("localstore: file target route_epoch %d out of range", routeEpoch)
		}
		t.State = FileTargetState(state)
		t.RouteEpoch = uint32(routeEpoch)
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read due file targets: %w", err)
	}
	return out, nil
}

// TouchFileTargetProgress records effective progress for a target. The
// target's updated_at_ms also remains its last state-change timestamp.
func (s *Store) TouchFileTargetProgress(ctx context.Context, transferID, peerID []byte, nowMs int64) (bool, error) {
	if len(transferID) != ids.TransferIDSize || len(peerID) != ids.DeviceIDSize || nowMs <= 0 {
		return false, errors.New("localstore: invalid file target progress update")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE file_targets
		   SET last_progress_at_ms = MAX(last_progress_at_ms, ?)
		 WHERE transfer_id = ? AND peer_id = ? AND state IN (0,1)`,
		nowMs, transferID, peerID)
	if err != nil {
		return false, fmt.Errorf("localstore: touch file target progress: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// SetFileTargetProgress advances the durable per-recipient byte counter. It
// never moves backwards, never exceeds a caller-supplied bounded value, and
// never revives a terminal target.
func (s *Store) SetFileTargetProgress(ctx context.Context, transferID, peerID []byte, bytesDone, nowMs int64) (bool, error) {
	if len(transferID) != ids.TransferIDSize || len(peerID) != ids.DeviceIDSize ||
		bytesDone < 0 || nowMs <= 0 {
		return false, errors.New("localstore: invalid file target byte progress")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE file_targets
		   SET bytes_done = ?, last_progress_at_ms = MAX(last_progress_at_ms, ?), updated_at_ms = ?
		 WHERE transfer_id = ? AND peer_id = ? AND state IN (0,1) AND bytes_done < ?`,
		bytesDone, nowMs, nowMs, transferID, peerID, bytesDone)
	if err != nil {
		return false, fmt.Errorf("localstore: set file target progress: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// TouchAllFileTargetsProgress advances effective-progress timestamps for
// every non-terminal target of a transfer. Hub upload progress is a
// transfer-level union, so it is effective progress for all its targets.
func (s *Store) TouchAllFileTargetsProgress(ctx context.Context, transferID []byte, nowMs int64) (int64, error) {
	if len(transferID) != ids.TransferIDSize || nowMs <= 0 {
		return 0, errors.New("localstore: invalid file target transfer progress")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE file_targets
		   SET last_progress_at_ms = MAX(last_progress_at_ms, ?)
		 WHERE transfer_id = ? AND state IN (0,1)`,
		nowMs, transferID)
	if err != nil {
		return 0, fmt.Errorf("localstore: touch all file targets progress: %w", err)
	}
	return res.RowsAffected()
}

// ExpireFileTargets moves pending/sending targets with no effective progress
// since cutoffMs to the unified terminal failed(reason=expired) state. It never
// resurrects a terminal row.
func (s *Store) ExpireFileTargets(ctx context.Context, cutoffMs, nowMs int64) (int64, error) {
	if cutoffMs <= 0 || nowMs <= 0 {
		return 0, errors.New("localstore: invalid file target expiry timestamps")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE file_targets
		   SET state = ?, reason = 'expired', last_error = 'expired', next_try_ms = 0,
		       updated_at_ms = ?
		 WHERE state IN (0,1)
		   AND COALESCE(NULLIF(last_progress_at_ms, 0), updated_at_ms) <= ?`,
		int(FileTargetFailed), nowMs, cutoffMs)
	if err != nil {
		return 0, fmt.Errorf("localstore: expire file targets: %w", err)
	}
	return res.RowsAffected()
}

// FileTargetReason is the normalized, cross-platform reason vocabulary.
func FileTargetReason(reason string) string {
	return strings.TrimSpace(strings.ToLower(reason))
}

// SetFileTargetRetryBudget updates a non-terminal target's automatic retry
// budget from the device setting.
func (s *Store) SetFileTargetRetryBudget(ctx context.Context, transferID, peerID []byte, budget int) error {
	if len(transferID) != ids.TransferIDSize || len(peerID) != ids.DeviceIDSize {
		return errors.New("localstore: invalid file target identity")
	}
	if budget < 0 || budget > 20 {
		return fmt.Errorf("localstore: file target retry_budget %d out of range", budget)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("localstore: store is closed")
	}
	_, err := s.db.ExecContext(ctx, `
		UPDATE file_targets SET retry_budget = ?
		 WHERE transfer_id = ? AND peer_id = ? AND state IN (0,1)`,
		budget, transferID, peerID)
	if err != nil {
		return fmt.Errorf("localstore: set file target retry budget: %w", err)
	}
	return nil
}

// ResetFileTargetForManualRetry clears the attempt counter and makes a failed
// target immediately eligible. It is the one transition allowed to move a
// terminal failed target back to pending. Like a fresh attempt, the retry
// clears the selected route and schedules the row now, so the normal
// due-target router re-runs LAN-first/hub selection instead of forcing the
// previous route.
func (s *Store) ResetFileTargetForManualRetry(ctx context.Context, transferID, peerID []byte, nowMs int64) (bool, error) {
	if len(transferID) != ids.TransferIDSize || len(peerID) != ids.DeviceIDSize || nowMs <= 0 {
		return false, errors.New("localstore: invalid manual retry target")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE file_targets
		   SET state = 0, retry_count = 0, reason = '', last_error = '', route = '',
		       next_try_ms = ?,
		       route_epoch = route_epoch + 1, updated_at_ms = ?
		 WHERE transfer_id = ? AND peer_id = ? AND state IN (2,3,4,5)`,
		nowMs, nowMs, transferID, peerID)
	if err != nil {
		return false, fmt.Errorf("localstore: reset file target for manual retry: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

package localstore

import (
	"context"
	"errors"
	"fmt"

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
	TransferID  []byte
	PeerID      []byte
	State       FileTargetState
	RetryCount  int
	Reason      string
	UpdatedAtMs int64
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
			INSERT INTO file_targets(transfer_id, peer_id, state, retry_count, reason, updated_at_ms)
			VALUES (?,?,0,0,'',?)
			ON CONFLICT(transfer_id, peer_id) DO NOTHING`,
			transferID, peer, nowMs); err != nil {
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
		   SET state = ?, reason = ?, updated_at_ms = ?
		 WHERE transfer_id = ? AND peer_id = ?
		   AND state IN (0, 1)`,
		int(state), reason, nowMs, transferID, peerID)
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
		   SET state = ?, reason = ?, updated_at_ms = ?
		 WHERE transfer_id = ? AND state IN (0, 1)`,
		int(state), reason, nowMs, transferID); err != nil {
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
		SELECT transfer_id, peer_id, state, retry_count, reason, updated_at_ms
		  FROM file_targets WHERE transfer_id = ? ORDER BY peer_id`, transferID)
	if err != nil {
		return nil, fmt.Errorf("localstore: list file targets: %w", err)
	}
	defer rows.Close()
	out := make([]FileTarget, 0)
	for rows.Next() {
		var t FileTarget
		var state int
		if err := rows.Scan(&t.TransferID, &t.PeerID, &state, &t.RetryCount,
			&t.Reason, &t.UpdatedAtMs); err != nil {
			return nil, fmt.Errorf("localstore: scan file target: %w", err)
		}
		t.State = FileTargetState(state)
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
		SELECT transfer_id, peer_id, state, retry_count, reason, updated_at_ms
		  FROM file_targets WHERE transfer_id = ? AND peer_id = ?`,
		transferID, peerID).Scan(&t.TransferID, &t.PeerID, &state, &t.RetryCount, &t.Reason, &t.UpdatedAtMs)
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

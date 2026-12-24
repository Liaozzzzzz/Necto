package localstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// RecordGroupSeen records an inbound message id for one group until expiresAtMs.
func (s *Store) RecordGroupSeen(ctx context.Context, groupID, msgID []byte, seenAtMs, expiresAtMs int64) error {
	if len(groupID) != 16 {
		return fmt.Errorf("localstore: group_id is %d bytes, want 16", len(groupID))
	}
	if len(msgID) != 16 {
		return fmt.Errorf("localstore: msg_id is %d bytes, want 16", len(msgID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO seen_messages(group_id, msg_id, seen_at_ms, expires_at_ms)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(group_id, msg_id) DO UPDATE SET
		  seen_at_ms = excluded.seen_at_ms,
		  expires_at_ms = excluded.expires_at_ms`,
		groupID, msgID, seenAtMs, expiresAtMs)
	if err != nil {
		return fmt.Errorf("localstore: record seen message: %w", err)
	}
	return nil
}

// HasGroupSeen reports whether (group_id, msg_id) is present and unexpired.
func (s *Store) HasGroupSeen(ctx context.Context, groupID, msgID []byte, nowMs int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var one int
	err := s.db.QueryRowContext(ctx,
		`SELECT 1 FROM seen_messages WHERE group_id = ? AND msg_id = ? AND expires_at_ms > ?`,
		groupID, msgID, nowMs).Scan(&one)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, fmt.Errorf("localstore: query seen message: %w", err)
	}
	return true, nil
}

// RecordSeen records an inbound message id until expiresAtMs. It uses the
// legacy zero group for callers that do not yet carry a group context. Re-recording the
// same id extends its expiry (upsert).
func (s *Store) RecordSeen(ctx context.Context, msgID []byte, seenAtMs, expiresAtMs int64) error {
	if len(msgID) != 16 {
		return fmt.Errorf("localstore: msg_id is %d bytes, want 16", len(msgID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO seen_messages(group_id, msg_id, seen_at_ms, expires_at_ms)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(group_id, msg_id) DO UPDATE SET
		  seen_at_ms = excluded.seen_at_ms,
		  expires_at_ms = excluded.expires_at_ms`,
		zeroGroupID, msgID, seenAtMs, expiresAtMs)
	if err != nil {
		return fmt.Errorf("localstore: record seen message: %w", err)
	}
	return nil
}

// HasSeen reports whether msgID is recorded and not expired at nowMs.
func (s *Store) HasSeen(ctx context.Context, msgID []byte, nowMs int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var one int
	err := s.db.QueryRowContext(ctx,
		`SELECT 1 FROM seen_messages WHERE group_id = ? AND msg_id = ? AND expires_at_ms > ?`,
		zeroGroupID, msgID, nowMs).Scan(&one)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, fmt.Errorf("localstore: query seen message: %w", err)
	}
	return true, nil
}

// PruneSeen deletes seen rows whose expiry is at/before nowMs.
func (s *Store) PruneSeen(ctx context.Context, nowMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `DELETE FROM seen_messages WHERE expires_at_ms <= ?`, nowMs)
	if err != nil {
		return 0, fmt.Errorf("localstore: prune seen messages: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// RecordAppliedFingerprint records a recently applied content fingerprint (see
// clipboard.LoopGuard) until expiresAtMs. fingerprint is 32 bytes and contentID
// is the protocol content id (32 bytes).
func (s *Store) RecordAppliedFingerprint(ctx context.Context, fingerprint, contentID []byte, expiresAtMs int64) error {
	if len(fingerprint) != 32 || len(contentID) != 32 {
		return fmt.Errorf("localstore: fingerprint/content_id must be 32 bytes (got %d/%d)", len(fingerprint), len(contentID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO applied_fingerprints(fingerprint, content_id, expires_at_ms)
		VALUES (?, ?, ?)
		ON CONFLICT(fingerprint) DO UPDATE SET
		  content_id = excluded.content_id,
		  expires_at_ms = excluded.expires_at_ms`,
		fingerprint, contentID, expiresAtMs)
	if err != nil {
		return fmt.Errorf("localstore: record applied fingerprint: %w", err)
	}
	return nil
}

// HasAppliedFingerprint reports whether fingerprint is recorded and not expired.
func (s *Store) HasAppliedFingerprint(ctx context.Context, fingerprint []byte, nowMs int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var one int
	err := s.db.QueryRowContext(ctx,
		`SELECT 1 FROM applied_fingerprints WHERE fingerprint = ? AND expires_at_ms > ?`, fingerprint, nowMs).Scan(&one)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, fmt.Errorf("localstore: query applied fingerprint: %w", err)
	}
	return true, nil
}

// PruneAppliedFingerprints deletes expired fingerprint rows.
func (s *Store) PruneAppliedFingerprints(ctx context.Context, nowMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `DELETE FROM applied_fingerprints WHERE expires_at_ms <= ?`, nowMs)
	if err != nil {
		return 0, fmt.Errorf("localstore: prune applied fingerprints: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

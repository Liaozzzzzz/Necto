package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
)

const (
	groupBindTokenHashKey = "group.bind.token_hash"
	groupBindExpiresKey   = "group.bind.expires_at_ms"
)

// HashGroupBindToken returns the storage-safe hash of a one-time administrator
// binding token. The plaintext token is only shown by the CLI that creates it.
func HashGroupBindToken(token string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(token)))
	return hex.EncodeToString(sum[:])
}

// CreateGroupBindToken replaces any previous pending binding token.
func (s *Store) CreateGroupBindToken(ctx context.Context, token string, expiresAtMs int64) error {
	hash := HashGroupBindToken(token)
	if hash == "" || expiresAtMs <= 0 {
		return errors.New("store: invalid group bind token or expiry")
	}
	if err := s.SetKV(ctx, groupBindTokenHashKey, hash); err != nil {
		return err
	}
	return s.SetKV(ctx, groupBindExpiresKey, strconv.FormatInt(expiresAtMs, 10))
}

// ConsumeGroupBindToken validates and atomically removes a pending token.
// Expired or mismatched tokens are false; malformed stored state is also
// treated as invalid rather than allowing a bind.
func (s *Store) ConsumeGroupBindToken(ctx context.Context, token string, nowMs int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	hashValue, ok, err := s.GetKV(ctx, groupBindTokenHashKey)
	if err != nil || !ok {
		return false, err
	}
	expiresValue, hasExpiry, err := s.GetKV(ctx, groupBindExpiresKey)
	if err != nil || !hasExpiry {
		return false, err
	}
	expiresAt, err := strconv.ParseInt(strings.TrimSpace(expiresValue), 10, 64)
	if err != nil || expiresAt <= nowMs || hashValue != HashGroupBindToken(token) {
		return false, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	for _, key := range []string{groupBindTokenHashKey, groupBindExpiresKey} {
		if _, err := tx.ExecContext(ctx, "DELETE FROM kv WHERE key = ?", key); err != nil {
			_ = tx.Rollback()
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

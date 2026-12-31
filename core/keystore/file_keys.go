package keystore

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/liaozzzzzz/necto/core/crypto"
)

// FileKeyScope names the identity a protected file content key is associated
// with. Group copies of one logical file use the "item" scope and therefore
// share the same file_key; an incoming transfer may use the "transfer" scope.
type FileKeyScope string

const (
	FileKeyScopeItem     FileKeyScope = "item"
	FileKeyScopeTransfer FileKeyScope = "transfer"
)

func validateFileKeyScope(scope FileKeyScope, id []byte) error {
	if scope != FileKeyScopeItem && scope != FileKeyScopeTransfer {
		return fmt.Errorf("keystore: unknown file key scope %q", scope)
	}
	if len(id) != 16 && len(id) != 32 {
		return fmt.Errorf("keystore: file key scope id is %d bytes, want 16 or 32", len(id))
	}
	return nil
}

func fileKeyAAD(scope FileKeyScope, id []byte) []byte {
	out := make([]byte, 0, len(fileKeyAADBase)+len(scope)+1+len(id))
	out = append(out, fileKeyAADBase...)
	out = append(out, 0)
	out = append(out, scope...)
	out = append(out, 0)
	out = append(out, id...)
	return out
}

// StoreFileKey wraps and persists one 32-byte per-item content key under the
// device KEK. Re-storing the identical key is idempotent; replacing it with a
// different value is rejected with ErrKeyConflict.
func (s *Store) StoreFileKey(ctx context.Context, scope FileKeyScope, id, key []byte) error {
	if err := validateFileKeyScope(scope, id); err != nil {
		return err
	}
	if len(key) != crypto.KeySize {
		return fmt.Errorf("keystore: file key is %d bytes, want %d", len(key), crypto.KeySize)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return ErrClosed
	}
	nonce, ciphertext, err := crypto.SealRandom(s.kek, key, fileKeyAAD(scope, id), rand.Reader)
	if err != nil {
		return fmt.Errorf("keystore: seal file key: %w", err)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("keystore: begin file key store: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	now := time.Now().UnixMilli()
	res, err := tx.ExecContext(ctx, `
		INSERT INTO file_keys(scope, scope_id, nonce, ciphertext, stored_at_ms)
		VALUES (?,?,?,?,?)
		ON CONFLICT(scope, scope_id) DO NOTHING`,
		string(scope), id, nonce, ciphertext, now)
	if err != nil {
		return fmt.Errorf("keystore: insert file key: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		old, err := loadStoredFileKey(ctx, tx, s.kek, scope, id)
		if err != nil {
			return err
		}
		equal := subtle.ConstantTimeCompare(old, key) == 1
		crypto.Wipe(old)
		if !equal {
			return fmt.Errorf("%w: file key %s/%x", ErrKeyConflict, scope, id)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("keystore: commit file key store: %w", err)
	}
	return nil
}

func loadStoredFileKey(ctx context.Context, q rowQuerier, kek []byte, scope FileKeyScope, id []byte) ([]byte, error) {
	var nonce, ciphertext []byte
	err := q.QueryRowContext(ctx,
		`SELECT nonce, ciphertext FROM file_keys WHERE scope = ? AND scope_id = ?`,
		string(scope), id).Scan(&nonce, &ciphertext)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrFileKeyNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("keystore: read file key: %w", err)
	}
	key, err := crypto.Open(kek, nonce, ciphertext, fileKeyAAD(scope, id))
	if err != nil {
		return nil, fmt.Errorf("%w: file key %s/%x: %v", ErrWrongKey, scope, id, err)
	}
	if len(key) != crypto.KeySize {
		crypto.Wipe(key)
		return nil, fmt.Errorf("keystore: decrypted file key is %d bytes", len(key))
	}
	return key, nil
}

// LoadFileKey returns a fresh copy of the protected content key. The caller
// must Wipe the returned slice after use.
func (s *Store) LoadFileKey(ctx context.Context, scope FileKeyScope, id []byte) ([]byte, error) {
	if err := validateFileKeyScope(scope, id); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	return loadStoredFileKey(ctx, s.db, s.kek, scope, id)
}

// DeleteFileKey removes the protected key for one scope/id.
func (s *Store) DeleteFileKey(ctx context.Context, scope FileKeyScope, id []byte) (int64, error) {
	if err := validateFileKeyScope(scope, id); err != nil {
		return 0, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, ErrClosed
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM file_keys WHERE scope = ? AND scope_id = ?`, string(scope), id)
	if err != nil {
		return 0, fmt.Errorf("keystore: delete file key: %w", err)
	}
	return res.RowsAffected()
}

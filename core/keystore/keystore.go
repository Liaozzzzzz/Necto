// Package keystore persists the device identity and encrypted group keys in the
// device-local keys.db (docs/security.md §5.4). Every secret is sealed with
// XChaCha20-Poly1305 under a 32-byte master key (KEK) supplied by a
// KeyProvider; keys.db never contains a plaintext private key or group key.
//
// This package deliberately does not generate or persist the KEK itself. On
// Linux/NAS the explicit KeyfileProvider implements the documented --keyfile
// boundary; macOS Keychain / Windows DPAPI / mobile Keystore adapters plug into
// the same KeyProvider interface.
package keystore

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"embed"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keygrant"
	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrations embed.FS

const (
	identityVersion = 1
	identityAADBase = "necto/1/keys/identity"
	groupKeyAADBase  = "necto/1/keys/group"
)

var (
	// ErrIdentityNotFound means keys.db has no device identity yet.
	ErrIdentityNotFound = errors.New("keystore: device identity not found")
	// ErrIdentityMismatch means the stored device_id does not match the
	// identity's Ed25519 key (or the encrypted record contradicts its metadata).
	// Callers must not silently overwrite it: treat it as data from another
	// machine/backup and require pairing again.
	ErrIdentityMismatch = errors.New("keystore: stored identity does not match its device_id")
	// ErrWrongKey means an encrypted record could not be opened with the
	// supplied master key (wrong KEK or corrupted/tampered keys.db).
	ErrWrongKey = errors.New("keystore: cannot decrypt with the supplied master key")
	// ErrKeyConflict means an attempt was made to replace an existing epoch key
	// with a different value.
	ErrKeyConflict = errors.New("keystore: existing epoch has a different key")
	// ErrClosed means the Store was already closed.
	ErrClosed = errors.New("keystore: store is closed")
)

// KeyProvider supplies the 32-byte device master key (KEK) used to wrap every
// secret in keys.db. It must create the key on first use, persist it in the OS
// keystore (or an explicitly configured 0600 keyfile on Linux/NAS), and return
// a freshly allocated slice that the caller may wipe.
type KeyProvider interface {
	MasterKey(ctx context.Context) ([]byte, error)
}

// Store is the serialized access layer for keys.db.
type Store struct {
	db     *sql.DB
	path   string
	kek    []byte
	mu     sync.Mutex
	closed bool
}

// Open opens (and if necessary creates and migrates) keys.db. The KEK is
// obtained from provider before any database file is created; a provider error
// is fatal and never falls back to a plaintext key.
func Open(ctx context.Context, path string, provider KeyProvider) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("keystore: database path is empty")
	}
	if provider == nil {
		return nil, errors.New("keystore: nil key provider")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("keystore: resolve database path: %w", err)
	}
	rawKEK, err := provider.MasterKey(ctx)
	if err != nil {
		return nil, fmt.Errorf("keystore: obtain master key: %w", err)
	}
	if len(rawKEK) != crypto.KeySize {
		crypto.Wipe(rawKEK)
		return nil, fmt.Errorf("keystore: master key is %d bytes, want %d", len(rawKEK), crypto.KeySize)
	}
	kek := append([]byte(nil), rawKEK...)
	crypto.Wipe(rawKEK)

	if err := os.MkdirAll(filepath.Dir(abs), 0o700); err != nil {
		crypto.Wipe(kek)
		return nil, fmt.Errorf("keystore: create data directory: %w", err)
	}
	_ = os.Chmod(filepath.Dir(abs), 0o700)

	q := url.Values{}
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "synchronous(FULL)")
	q.Add("_pragma", "secure_delete(1)")
	q.Set("_txlock", "immediate")
	escapedPath := (&url.URL{Path: filepath.ToSlash(abs)}).EscapedPath()
	dsn := "file:" + escapedPath + "?" + q.Encode()

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		crypto.Wipe(kek)
		return nil, fmt.Errorf("keystore: open database: %w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	db.SetConnMaxLifetime(0)
	db.SetConnMaxIdleTime(0)
	s := &Store{db: db, path: abs, kek: kek}
	if err := db.PingContext(ctx); err != nil {
		crypto.Wipe(kek)
		_ = db.Close()
		return nil, fmt.Errorf("keystore: ping database: %w", err)
	}
	if err := s.migrate(ctx); err != nil {
		crypto.Wipe(kek)
		_ = db.Close()
		return nil, err
	}
	_ = os.Chmod(abs, 0o600)
	return s, nil
}

func (s *Store) migrate(ctx context.Context) error {
	entries, err := fs.ReadDir(migrations, "migrations")
	if err != nil {
		return fmt.Errorf("keystore: read migrations: %w", err)
	}
	type migration struct {
		version int
		name    string
		sql     string
	}
	var list []migration
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".sql") || len(name) < 6 || name[0] != 'v' {
			continue
		}
		v, err := strconv.Atoi(name[1:5])
		if err != nil || v <= 0 {
			return fmt.Errorf("keystore: invalid migration filename %q", name)
		}
		body, err := migrations.ReadFile("migrations/" + name)
		if err != nil {
			return fmt.Errorf("keystore: read migration %q: %w", name, err)
		}
		list = append(list, migration{version: v, name: name, sql: string(body)})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].version < list[j].version })
	if len(list) == 0 {
		return errors.New("keystore: no migrations embedded")
	}
	var current int
	if err := s.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&current); err != nil {
		return fmt.Errorf("keystore: read schema version: %w", err)
	}
	latest := list[len(list)-1].version
	if current > latest {
		return fmt.Errorf("keystore: database schema v%d is newer than this binary supports (v%d); refusing to start", current, latest)
	}
	for _, m := range list {
		if m.version <= current {
			continue
		}
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("keystore: begin migration v%d: %w", m.version, err)
		}
		if _, err := tx.ExecContext(ctx, m.sql); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("keystore: migration %s: %w", m.name, err)
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", m.version)); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("keystore: set schema version %d: %w", m.version, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("keystore: commit migration %s: %w", m.name, err)
		}
	}
	return nil
}

// Path returns the absolute keys.db path.
func (s *Store) Path() string { return s.path }

// SchemaVersion returns PRAGMA user_version.
func (s *Store) SchemaVersion(ctx context.Context) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, ErrClosed
	}
	var v int
	err := s.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&v)
	return v, err
}

// LoadOrCreateIdentity returns the device identity, generating and persisting
// one only when keys.db has no identity yet. r is used only on first creation.
// An existing record is never overwritten, even if it is inconsistent.
func (s *Store) LoadOrCreateIdentity(ctx context.Context, r io.Reader) (*identity.Identity, bool, error) {
	if r == nil {
		return nil, false, errors.New("keystore: nil random reader")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, false, ErrClosed
	}
	id, err := s.loadIdentityLocked(ctx)
	if err == nil {
		return id, false, nil
	}
	if !errors.Is(err, ErrIdentityNotFound) {
		return nil, false, err
	}
	newID, err := identity.Generate(r)
	if err != nil {
		return nil, false, fmt.Errorf("keystore: generate identity: %w", err)
	}
	body, err := encodeIdentity(newID)
	if err != nil {
		newID.Wipe()
		return nil, false, err
	}
	defer crypto.Wipe(body)
	nonce, ct, err := crypto.SealRandom(s.kek, body, identityAAD(newID.DeviceID), rand.Reader)
	if err != nil {
		newID.Wipe()
		return nil, false, fmt.Errorf("keystore: seal identity: %w", err)
	}
	now := time.Now().UnixMilli()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		newID.Wipe()
		return nil, false, fmt.Errorf("keystore: begin identity insert: %w", err)
	}
	res, err := tx.ExecContext(ctx, `
		INSERT INTO device_identity(id, device_id, nonce, ciphertext, created_at_ms, updated_at_ms)
		VALUES (1, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO NOTHING`, newID.DeviceID, nonce, ct, now, now)
	if err != nil {
		_ = tx.Rollback()
		newID.Wipe()
		return nil, false, fmt.Errorf("keystore: insert identity: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		// Another process raced us. Keep the durable identity, discard ours.
		_ = tx.Rollback()
		newID.Wipe()
		id, err := s.loadIdentityLocked(ctx)
		if err != nil {
			return nil, false, err
		}
		return id, false, nil
	}
	if err := tx.Commit(); err != nil {
		newID.Wipe()
		return nil, false, fmt.Errorf("keystore: commit identity: %w", err)
	}
	return newID, true, nil
}

// LoadIdentity decrypts and verifies the stored device identity.
func (s *Store) LoadIdentity(ctx context.Context) (*identity.Identity, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	return s.loadIdentityLocked(ctx)
}

func (s *Store) loadIdentityLocked(ctx context.Context) (*identity.Identity, error) {
	var deviceID, nonce, ct []byte
	err := s.db.QueryRowContext(ctx, `SELECT device_id, nonce, ciphertext FROM device_identity WHERE id = 1`).
		Scan(&deviceID, &nonce, &ct)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrIdentityNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("keystore: read identity: %w", err)
	}
	if len(deviceID) != ids.DeviceIDSize {
		return nil, fmt.Errorf("%w: stored device_id is %d bytes", ErrIdentityMismatch, len(deviceID))
	}
	plain, err := crypto.Open(s.kek, nonce, ct, identityAAD(deviceID))
	if err != nil {
		return nil, fmt.Errorf("%w: identity record: %v", ErrWrongKey, err)
	}
	defer crypto.Wipe(plain)
	id, err := decodeIdentity(plain)
	if err != nil {
		return nil, err
	}
	if !bytesEqual(id.DeviceID, deviceID) {
		id.Wipe()
		return nil, ErrIdentityMismatch
	}
	return id, nil
}

func encodeIdentity(id *identity.Identity) ([]byte, error) {
	if err := id.Validate(); err != nil {
		return nil, fmt.Errorf("keystore: invalid identity: %w", err)
	}
	body, err := codec.Encode(map[uint8]any{
		1: uint8(identityVersion),
		2: id.Ed25519Private.Seed(),
		3: id.X25519Private,
		4: id.DeviceID,
	})
	if err != nil {
		return nil, fmt.Errorf("keystore: encode identity: %w", err)
	}
	return body, nil
}

func decodeIdentity(body []byte) (*identity.Identity, error) {
	v, err := codec.Decode(body)
	if err != nil {
		return nil, fmt.Errorf("keystore: decode identity: %w", err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return nil, fmt.Errorf("keystore: decode identity: %w", err)
	}
	version, err := codec.GetUint8(m, 1)
	if err != nil {
		return nil, fmt.Errorf("keystore: decode identity: %w", err)
	}
	if version != identityVersion {
		return nil, fmt.Errorf("keystore: unsupported identity record version %d", version)
	}
	seed, err := codec.GetBytes(m, 2)
	if err != nil {
		return nil, fmt.Errorf("keystore: decode identity: %w", err)
	}
	xPriv, err := codec.GetBytes(m, 3)
	if err != nil {
		return nil, fmt.Errorf("keystore: decode identity: %w", err)
	}
	recordedID, err := codec.GetBytes(m, 4)
	if err != nil {
		return nil, fmt.Errorf("keystore: decode identity: %w", err)
	}
	id, err := identity.FromSecrets(seed, xPriv)
	if err != nil {
		return nil, fmt.Errorf("keystore: invalid identity record: %w", err)
	}
	if !bytesEqual(id.DeviceID, recordedID) {
		id.Wipe()
		return nil, ErrIdentityMismatch
	}
	return id, nil
}

func identityAAD(deviceID []byte) []byte {
	out := make([]byte, 0, len(identityAADBase)+len(deviceID))
	out = append(out, identityAADBase...)
	out = append(out, deviceID...)
	return out
}

func groupKeyAAD(groupID []byte, epoch uint32) []byte {
	out := make([]byte, 0, len(groupKeyAADBase)+ids.GroupIDSize+4)
	out = append(out, groupKeyAADBase...)
	out = append(out, groupID...)
	var b [4]byte
	binary.BigEndian.PutUint32(b[:], epoch)
	out = append(out, b[:]...)
	return out
}

// StoreGroupKeys encrypts and persists one or more epoch keys. Re-storing an
// existing epoch with the same key is idempotent; a different key for that
// epoch is rejected with ErrKeyConflict instead of silently replacing it.
func (s *Store) StoreGroupKeys(ctx context.Context, groupID []byte, entries []keygrant.KeyEntry) error {
	if len(groupID) != ids.GroupIDSize {
		return fmt.Errorf("keystore: group_id is %d bytes, want %d", len(groupID), ids.GroupIDSize)
	}
	if len(entries) == 0 {
		return errors.New("keystore: no group keys to store")
	}
	seen := make(map[uint32]bool, len(entries))
	for i, e := range entries {
		if len(e.Key) != crypto.KeySize {
			return fmt.Errorf("keystore: key %d is %d bytes, want %d", i, len(e.Key), crypto.KeySize)
		}
		if seen[e.Epoch] {
			return fmt.Errorf("keystore: duplicate epoch %d", e.Epoch)
		}
		seen[e.Epoch] = true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return ErrClosed
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("keystore: begin key store: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	now := time.Now().UnixMilli()
	for _, e := range entries {
		nonce, ct, err := crypto.SealRandom(s.kek, e.Key, groupKeyAAD(groupID, e.Epoch), rand.Reader)
		if err != nil {
			return fmt.Errorf("keystore: seal epoch %d: %w", e.Epoch, err)
		}
		res, err := tx.ExecContext(ctx, `
			INSERT INTO group_keys(group_id, epoch, nonce, ciphertext, stored_at_ms)
			VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(group_id, epoch) DO NOTHING`, groupID, e.Epoch, nonce, ct, now)
		if err != nil {
			return fmt.Errorf("keystore: insert epoch %d: %w", e.Epoch, err)
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			old, err := loadOneGroupKey(ctx, tx, s.kek, groupID, e.Epoch)
			if err != nil {
				return err
			}
			equal := subtle.ConstantTimeCompare(old, e.Key) == 1
			crypto.Wipe(old)
			if !equal {
				return fmt.Errorf("%w: group %x epoch %d", ErrKeyConflict, groupID, e.Epoch)
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("keystore: commit key store: %w", err)
	}
	return nil
}

type rowQuerier interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func loadOneGroupKey(ctx context.Context, q rowQuerier, kek, groupID []byte, epoch uint32) ([]byte, error) {
	var nonce, ct []byte
	err := q.QueryRowContext(ctx, `SELECT nonce, ciphertext FROM group_keys WHERE group_id = ? AND epoch = ?`, groupID, epoch).
		Scan(&nonce, &ct)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errors.New("keystore: key disappeared during transaction")
	}
	if err != nil {
		return nil, fmt.Errorf("keystore: read epoch %d: %w", epoch, err)
	}
	key, err := crypto.Open(kek, nonce, ct, groupKeyAAD(groupID, epoch))
	if err != nil {
		return nil, fmt.Errorf("%w: epoch %d: %v", ErrWrongKey, epoch, err)
	}
	if len(key) != crypto.KeySize {
		crypto.Wipe(key)
		return nil, fmt.Errorf("keystore: decrypted epoch %d key is %d bytes", epoch, len(key))
	}
	return key, nil
}

// LoadGroupKeys decrypts all stored epoch keys for groupID, ordered by epoch.
// Call Wipe on every returned key when done with them.
func (s *Store) LoadGroupKeys(ctx context.Context, groupID []byte) ([]keygrant.KeyEntry, error) {
	if len(groupID) != ids.GroupIDSize {
		return nil, fmt.Errorf("keystore: group_id is %d bytes, want %d", len(groupID), ids.GroupIDSize)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	rows, err := s.db.QueryContext(ctx, `SELECT epoch, nonce, ciphertext FROM group_keys WHERE group_id = ? ORDER BY epoch`, groupID)
	if err != nil {
		return nil, fmt.Errorf("keystore: query group keys: %w", err)
	}
	defer rows.Close()
	var out []keygrant.KeyEntry
	for rows.Next() {
		var epoch int64
		var nonce, ct []byte
		if err := rows.Scan(&epoch, &nonce, &ct); err != nil {
			wipeEntries(out)
			return nil, fmt.Errorf("keystore: scan group key: %w", err)
		}
		if epoch < 0 || epoch > int64(^uint32(0)) {
			wipeEntries(out)
			return nil, fmt.Errorf("keystore: invalid epoch %d", epoch)
		}
		key, err := crypto.Open(s.kek, nonce, ct, groupKeyAAD(groupID, uint32(epoch)))
		if err != nil {
			wipeEntries(out)
			return nil, fmt.Errorf("%w: epoch %d: %v", ErrWrongKey, epoch, err)
		}
		out = append(out, keygrant.KeyEntry{Epoch: uint32(epoch), Key: key})
	}
	if err := rows.Err(); err != nil {
		wipeEntries(out)
		return nil, fmt.Errorf("keystore: read group keys: %w", err)
	}
	if out == nil {
		out = []keygrant.KeyEntry{}
	}
	return out, nil
}

// DeleteGroupKeysBelow removes epochs strictly below beforeEpoch and returns
// the number of deleted rows. Callers apply the 30-day retention policy; this
// method just performs the explicit epoch cutoff.
func (s *Store) DeleteGroupKeysBelow(ctx context.Context, groupID []byte, beforeEpoch uint32) (int64, error) {
	if len(groupID) != ids.GroupIDSize {
		return 0, fmt.Errorf("keystore: group_id is %d bytes, want %d", len(groupID), ids.GroupIDSize)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, ErrClosed
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM group_keys WHERE group_id = ? AND epoch < ?`, groupID, beforeEpoch)
	if err != nil {
		return 0, fmt.Errorf("keystore: delete old group keys: %w", err)
	}
	return res.RowsAffected()
}

// DeleteGroupKeys removes every stored epoch key for groupID. The desktop uses
// it when the hub revokes this device, so no key for the old group survives a
// return to the unpaired state.
func (s *Store) DeleteGroupKeys(ctx context.Context, groupID []byte) (int64, error) {
	if len(groupID) != ids.GroupIDSize {
		return 0, fmt.Errorf("keystore: group_id is %d bytes, want %d", len(groupID), ids.GroupIDSize)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, ErrClosed
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM group_keys WHERE group_id = ?`, groupID)
	if err != nil {
		return 0, fmt.Errorf("keystore: delete group keys: %w", err)
	}
	return res.RowsAffected()
}

// DeleteGroupKeysExpired removes only keys that are both strictly below
// belowEpoch and older than storedBeforeMs (using group_keys.stored_at_ms).
// Callers pass currentEpoch-1 as belowEpoch so the previous epoch remains
// decryptable for the protocol's min_accepted_epoch window.
func (s *Store) DeleteGroupKeysExpired(ctx context.Context, groupID []byte, belowEpoch uint32, storedBeforeMs int64) (int64, error) {
	if len(groupID) != ids.GroupIDSize {
		return 0, fmt.Errorf("keystore: group_id is %d bytes, want %d", len(groupID), ids.GroupIDSize)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, ErrClosed
	}
	res, err := s.db.ExecContext(ctx,
		`DELETE FROM group_keys WHERE group_id = ? AND epoch < ? AND stored_at_ms < ?`,
		groupID, belowEpoch, storedBeforeMs)
	if err != nil {
		return 0, fmt.Errorf("keystore: delete expired group keys: %w", err)
	}
	return res.RowsAffected()
}

// GroupKeyStoredAt reports when an epoch key was stored. The boolean is false
// when the epoch is absent (for example after retention cleanup). Callers use
// the timestamp to decide whether a scheduled rotation is due.
func (s *Store) GroupKeyStoredAt(ctx context.Context, groupID []byte, epoch uint32) (int64, bool, error) {
	if len(groupID) != ids.GroupIDSize {
		return 0, false, fmt.Errorf("keystore: group_id is %d bytes, want %d", len(groupID), ids.GroupIDSize)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, false, ErrClosed
	}
	var storedAt int64
	err := s.db.QueryRowContext(ctx,
		`SELECT stored_at_ms FROM group_keys WHERE group_id = ? AND epoch = ?`, groupID, epoch).
		Scan(&storedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("keystore: read group key stored time: %w", err)
	}
	return storedAt, true, nil
}

// Close checkpoints the WAL, closes keys.db, and wipes the in-memory KEK.
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil
	}
	s.closed = true
	_, _ = s.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
	crypto.Wipe(s.kek)
	s.kek = nil
	if err := s.db.Close(); err != nil {
		return fmt.Errorf("keystore: close database: %w", err)
	}
	return nil
}

func wipeEntries(entries []keygrant.KeyEntry) {
	for i := range entries {
		crypto.Wipe(entries[i].Key)
	}
}

func bytesEqual(a, b []byte) bool {
	return len(a) == len(b) && subtle.ConstantTimeCompare(a, b) == 1
}

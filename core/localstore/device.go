package localstore

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/ids"
)

// ErrDeviceIDMismatch means a derived DeviceId was offered for a local store
// that already carries a different device_id. The stored value is never
// silently overwritten.
var ErrDeviceIDMismatch = errors.New("localstore: device_id does not match the stored value")

// BindDeviceID binds this local store to the 16-byte DeviceId derived from the
// device's Ed25519 identity. It should be called before EnsureDeviceID on a
// fresh store. If a value already exists it must match exactly; otherwise
// ErrDeviceIDMismatch is returned. The returned value is lowercase hex (32
// characters), matching EnsureDeviceID.
func (s *Store) BindDeviceID(ctx context.Context, raw []byte) (string, error) {
	if len(raw) != ids.DeviceIDSize {
		return "", fmt.Errorf("localstore: device_id is %d bytes, want %d", len(raw), ids.DeviceIDSize)
	}
	id := hex.EncodeToString(raw)
	s.mu.Lock()
	defer s.mu.Unlock()
	existing, ok, err := s.getMetaLocked(ctx, "device_id")
	if err != nil {
		return "", err
	}
	if ok && existing != "" {
		if existing != id {
			return "", fmt.Errorf("%w: stored %s, got %s", ErrDeviceIDMismatch, existing, id)
		}
		return existing, nil
	}
	if _, err := s.db.ExecContext(ctx,
		"INSERT INTO meta(key,value) VALUES ('device_id',?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", id); err != nil {
		return "", fmt.Errorf("localstore: store derived device id: %w", err)
	}
	return id, nil
}

// RebindUnpairedDeviceID migrates a legacy pre-identity desktop database from
// a random local device id to the derived DeviceId. It is intentionally
// restricted to databases with no hub binding and no pending outbox rows:
// once a device is paired, changing its origin id would break trust.
func (s *Store) RebindUnpairedDeviceID(ctx context.Context, raw []byte) (string, error) {
	if len(raw) != ids.DeviceIDSize {
		return "", fmt.Errorf("localstore: device_id is %d bytes, want %d", len(raw), ids.DeviceIDSize)
	}
	newID := hex.EncodeToString(raw)
	s.mu.Lock()
	defer s.mu.Unlock()
	var paired int
	if err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM groups WHERE kind = ? AND state = ?`,
		GroupShared, GroupActive).Scan(&paired); err != nil {
		return "", fmt.Errorf("localstore: check active shared group: %w", err)
	}
	if paired > 0 {
		return "", fmt.Errorf("%w: device is paired; refusing to change device_id", ErrDeviceIDMismatch)
	}
	existing, ok, err := s.getMetaLocked(ctx, "device_id")
	if err != nil {
		return "", err
	}
	if !ok || existing == "" {
		if _, err := s.db.ExecContext(ctx,
			"INSERT INTO meta(key,value) VALUES ('device_id',?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", newID); err != nil {
			return "", fmt.Errorf("localstore: store derived device id: %w", err)
		}
		return newID, nil
	}
	if existing == newID {
		return existing, nil
	}
	var pending int
	if err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM outbox WHERE state IN (0,1)`).Scan(&pending); err != nil {
		return "", fmt.Errorf("localstore: count pending outbox before rebind: %w", err)
	}
	if pending > 0 {
		return "", fmt.Errorf("%w: pending outbox exists; refusing to change device_id", ErrDeviceIDMismatch)
	}
	oldID, err := hex.DecodeString(existing)
	if err != nil || len(oldID) != ids.DeviceIDSize {
		return "", fmt.Errorf("%w: stored legacy device id %q is malformed", ErrDeviceIDMismatch, existing)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", fmt.Errorf("localstore: begin device id migration: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `UPDATE meta SET value = ? WHERE key = 'device_id'`, newID); err != nil {
		return "", fmt.Errorf("localstore: update legacy device id: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE clip_events SET origin = ? WHERE origin = ?`, raw, oldID); err != nil {
		return "", fmt.Errorf("localstore: rewrite local event origins: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return "", fmt.Errorf("localstore: commit device id migration: %w", err)
	}
	return newID, nil
}

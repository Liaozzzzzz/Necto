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

package store

import (
	"context"
	"fmt"

	"github.com/liaozzzzzz/necto/core/ids"
)

// PurgeMemberQueues removes all undelivered envelope recipients and queued
// KeyGrants for a device. It is called after a Revoke transition so a removed
// member's queued ciphertext does not linger on the NAS. Shared envelope rows
// remain for their other recipients; no content is decrypted.
func (s *Store) PurgeMemberQueues(ctx context.Context, deviceID []byte) (int64, error) {
	if len(deviceID) != ids.DeviceIDSize {
		return 0, fmt.Errorf("%w: device_id is %d bytes", ErrInvalidMember, len(deviceID))
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("store: begin purge member queues: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var total int64
	// Only queued rows go; delivered rows stay as the admin console's per-device
	// delivery history, matching what ExpireEnvelopes preserves.
	res, err := tx.ExecContext(ctx, `DELETE FROM envelope_recipients WHERE device_id = ? AND state = 0`, deviceID)
	if err != nil {
		return 0, fmt.Errorf("store: purge envelope recipients: %w", err)
	}
	if n, err := res.RowsAffected(); err == nil {
		total += n
	}
	res, err = tx.ExecContext(ctx, `DELETE FROM key_grants WHERE grant_to = ?`, deviceID)
	if err != nil {
		return 0, fmt.Errorf("store: purge key grants: %w", err)
	}
	if n, err := res.RowsAffected(); err == nil {
		total += n
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("store: commit purge member queues: %w", err)
	}
	return total, nil
}

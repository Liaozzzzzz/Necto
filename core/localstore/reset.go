package localstore

import (
	"context"
	"fmt"
)

// ResetGroupData removes every piece of state that belongs to the current
// group while keeping the local identity and user preferences. It is used
// when this device is removed: old peers, clipboard history, outbox rows and
// transfer/file-sync metadata must not leak into a later group.
//
// Local files that were downloaded or folder-synced are deliberately left on
// disk; only this store's records of them are removed.
func (s *Store) ResetGroupData(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return fmt.Errorf("localstore: store is closed")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin group reset: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	tables := []string{
		"deliveries", "outbox", "key_grants_out", "transfers",
		"folder_files", "file_versions", "peer_permissions", "group_members", "groups",
		"devices", "item_groups", "item_state", "tombstones", "pending_item_states",
		"item_state_actions", "items",
		"seen_messages", "applied_fingerprints", "clip_fts",
		"clip_events", "clip_contents",
	}
	for _, table := range tables {
		if _, err := tx.ExecContext(ctx, "DELETE FROM "+table); err != nil {
			return fmt.Errorf("localstore: reset %s: %w", table, err)
		}
	}
	for _, key := range []string{metaPendingAdmits, "lan.last_success", "network.lan_networks"} {
		if _, err := tx.ExecContext(ctx, "DELETE FROM meta WHERE key = ?", key); err != nil {
			return fmt.Errorf("localstore: reset meta %s: %w", key, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit group reset: %w", err)
	}
	return nil
}

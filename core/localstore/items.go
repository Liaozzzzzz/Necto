package localstore

import (
	"context"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/liaozzzzzz/necto/core/ids"
)

// ErrItemExists means an item with the same (origin_device, origin_id) already
// exists.
var ErrItemExists = errors.New("localstore: item already exists")

// ErrItemContentMismatch means another copy of the same item carried a
// different content_id. The existing item is never modified.
var ErrItemContentMismatch = errors.New("localstore: item content_id mismatch")

// Item is one logical clipboard/file item. Its identity is
// (origin_device, origin_id); groups is the local delivery-source union.
type Item struct {
	OriginDevice []byte
	OriginID     []byte
	ContentID    []byte
	EventID      []byte
	CreatedAtMs  int64
	Groups       [][]byte
	Pinned       bool
	Read         bool
	Deleted      bool
}

// ItemState is the merged per-item state record. PinLamport/PinActor/PinAction
// are the winning pin record; MaxLamport is the highest lamport seen.
type ItemState struct {
	OriginDevice  []byte
	OriginID      []byte
	Pinned        bool
	Read          bool
	Deleted       bool
	PinLamport    uint64
	PinActor      []byte
	PinAction     []byte
	DeleteLamport uint64
	DeleteActor   []byte
	DeleteAction  []byte
	MaxLamport    uint64
	UpdatedAtMs   int64
}

// PendingItemState is a state event that arrived before its content copy.
type PendingItemState struct {
	GroupID      []byte
	OriginDevice []byte
	OriginID     []byte
	ActionID     []byte
	Body         []byte
	ExpiresAtMs  int64
}

func validItemKey(originDevice, originID []byte) error {
	if len(originDevice) != ids.DeviceIDSize {
		return fmt.Errorf("localstore: item origin_device is %d bytes", len(originDevice))
	}
	if len(originID) != ids.GroupIDSize {
		return fmt.Errorf("localstore: item origin_id is %d bytes", len(originID))
	}
	return nil
}

// CreateItem inserts an item row and its initial group links. It does not
// create the clip_events row (that is the caller's local view).
func (s *Store) CreateItem(ctx context.Context, it Item) error {
	if err := validItemKey(it.OriginDevice, it.OriginID); err != nil {
		return err
	}
	if len(it.EventID) != ids.MsgIDSize {
		return fmt.Errorf("localstore: item event_id is %d bytes", len(it.EventID))
	}
	if len(it.ContentID) != ids.ContentIDSize {
		return fmt.Errorf("localstore: item content_id is %d bytes", len(it.ContentID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin create item: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := createItemTx(ctx, tx, it); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit create item: %w", err)
	}
	return nil
}

func createItemTx(ctx context.Context, tx *sql.Tx, it Item) error {
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO items(origin_device, origin_id, event_id, content_id, created_at_ms)
		VALUES (?,?,?,?,?)`,
		it.OriginDevice, it.OriginID, it.EventID, it.ContentID, it.CreatedAtMs); err != nil {
		if isUniqueConstraint(err) {
			return ErrItemExists
		}
		return fmt.Errorf("localstore: insert item: %w", err)
	}
	for _, groupID := range it.Groups {
		if len(groupID) != ids.GroupIDSize {
			return fmt.Errorf("localstore: item group_id is %d bytes", len(groupID))
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO item_groups(origin_device, origin_id, group_id, first_seen_ms)
			VALUES (?,?,?,?)`, it.OriginDevice, it.OriginID, groupID, it.CreatedAtMs); err != nil {
			return fmt.Errorf("localstore: insert item group: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT OR IGNORE INTO item_state(origin_device, origin_id, pinned, read, deleted, updated_at_ms)
		VALUES (?,?,?,?,?,?)`, it.OriginDevice, it.OriginID, boolIntStore(it.Pinned), boolIntStore(it.Read),
		boolIntStore(it.Deleted), it.CreatedAtMs); err != nil {
		return fmt.Errorf("localstore: insert item state: %w", err)
	}
	return nil
}

// GetItem returns one item including its group union and state.
func (s *Store) GetItem(ctx context.Context, originDevice, originID []byte) (Item, error) {
	var it Item
	if err := validItemKey(originDevice, originID); err != nil {
		return it, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var created int64
	err := s.db.QueryRowContext(ctx, `
		SELECT origin_device, origin_id, event_id, content_id, created_at_ms
		  FROM items WHERE origin_device = ? AND origin_id = ?`, originDevice, originID).
		Scan(&it.OriginDevice, &it.OriginID, &it.EventID, &it.ContentID, &it.CreatedAtMs)
	if errors.Is(err, sql.ErrNoRows) {
		return it, ErrNotFound
	}
	if err != nil {
		return it, fmt.Errorf("localstore: get item: %w", err)
	}
	_ = created
	groups, err := s.itemGroupsLocked(ctx, originDevice, originID)
	if err != nil {
		return it, err
	}
	it.Groups = groups
	st, err := s.getItemStateLocked(ctx, originDevice, originID)
	if err == nil {
		it.Pinned, it.Read, it.Deleted = st.Pinned, st.Read, st.Deleted
	} else if !errors.Is(err, ErrNotFound) {
		return it, err
	}
	return it, nil
}

// GetItemByEventID finds an item by its local event row id.
func (s *Store) GetItemByEventID(ctx context.Context, eventID []byte) (Item, error) {
	if len(eventID) != ids.MsgIDSize {
		return Item{}, fmt.Errorf("localstore: event_id is %d bytes", len(eventID))
	}
	s.mu.Lock()
	var originDevice, originID []byte
	err := s.db.QueryRowContext(ctx, `SELECT origin_device, origin_id FROM items WHERE event_id = ?`, eventID).
		Scan(&originDevice, &originID)
	s.mu.Unlock()
	if errors.Is(err, sql.ErrNoRows) {
		return Item{}, ErrNotFound
	}
	if err != nil {
		return Item{}, fmt.Errorf("localstore: get item by event: %w", err)
	}
	return s.GetItem(ctx, originDevice, originID)
}

// AddItemGroup adds one group_id to an item's group union. It reports whether
// the group was newly added so the caller can trigger state catch-up.
func (s *Store) AddItemGroup(ctx context.Context, originDevice, originID, groupID []byte, firstSeenMs int64) (bool, error) {
	if err := validItemKey(originDevice, originID); err != nil {
		return false, err
	}
	if len(groupID) != ids.GroupIDSize {
		return false, fmt.Errorf("localstore: item group_id is %d bytes", len(groupID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		INSERT OR IGNORE INTO item_groups(origin_device, origin_id, group_id, first_seen_ms)
		VALUES (?,?,?,?)`, originDevice, originID, groupID, firstSeenMs)
	if err != nil {
		return false, fmt.Errorf("localstore: add item group: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// ItemGroups returns the item's group_id union.
func (s *Store) ItemGroups(ctx context.Context, originDevice, originID []byte) ([][]byte, error) {
	if err := validItemKey(originDevice, originID); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.itemGroupsLocked(ctx, originDevice, originID)
}

func (s *Store) itemGroupsLocked(ctx context.Context, originDevice, originID []byte) ([][]byte, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT group_id FROM item_groups WHERE origin_device = ? AND origin_id = ?
		ORDER BY first_seen_ms, group_id`, originDevice, originID)
	if err != nil {
		return nil, fmt.Errorf("localstore: list item groups: %w", err)
	}
	defer rows.Close()
	out := make([][]byte, 0)
	for rows.Next() {
		var id []byte
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("localstore: scan item group: %w", err)
		}
		out = append(out, append([]byte(nil), id...))
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read item groups: %w", err)
	}
	return out, nil
}

// RemoveItemGroup removes one group from an item's group union (used when a
// group is left or revoked).
func (s *Store) RemoveItemGroup(ctx context.Context, groupID []byte) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `DELETE FROM item_groups WHERE group_id = ?`, groupID)
	if err != nil {
		return 0, fmt.Errorf("localstore: remove item group: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// GetItemState returns the state row for an item.
func (s *Store) GetItemState(ctx context.Context, originDevice, originID []byte) (ItemState, error) {
	if err := validItemKey(originDevice, originID); err != nil {
		return ItemState{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getItemStateLocked(ctx, originDevice, originID)
}

func (s *Store) getItemStateLocked(ctx context.Context, originDevice, originID []byte) (ItemState, error) {
	var st ItemState
	var pinned, read, deleted int
	var pinActor, pinAction, deleteActor, deleteAction []byte
	var pinLamport, deleteLamport, maxLamport int64
	var updated int64
	err := s.db.QueryRowContext(ctx, `
		SELECT origin_device, origin_id, pinned, read, deleted, pin_lamport, pin_actor,
		       pin_action, delete_lamport, delete_actor, delete_action, max_lamport, updated_at_ms
		  FROM item_state WHERE origin_device = ? AND origin_id = ?`, originDevice, originID).
		Scan(&st.OriginDevice, &st.OriginID, &pinned, &read, &deleted, &pinLamport,
			&pinActor, &pinAction, &deleteLamport, &deleteActor, &deleteAction, &maxLamport, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return st, ErrNotFound
	}
	if err != nil {
		return st, fmt.Errorf("localstore: get item state: %w", err)
	}
	st.Pinned, st.Read, st.Deleted = pinned != 0, read != 0, deleted != 0
	st.PinLamport, st.MaxLamport = uint64(pinLamport), uint64(maxLamport)
	st.PinActor, st.PinAction = pinActor, pinAction
	st.DeleteLamport, st.DeleteActor, st.DeleteAction = uint64(deleteLamport), deleteActor, deleteAction
	st.UpdatedAtMs = updated
	return st, nil
}

// PutItemState inserts or replaces the state row for an item.
func (s *Store) PutItemState(ctx context.Context, st ItemState) error {
	if err := validItemKey(st.OriginDevice, st.OriginID); err != nil {
		return err
	}
	if st.UpdatedAtMs <= 0 {
		st.UpdatedAtMs = nowMillis()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO item_state(origin_device, origin_id, pinned, read, deleted, pin_lamport,
		                       pin_actor, pin_action, delete_lamport, delete_actor, delete_action,
		                       max_lamport, updated_at_ms)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(origin_device, origin_id) DO UPDATE SET
		  pinned = excluded.pinned, read = excluded.read, deleted = excluded.deleted,
		  pin_lamport = excluded.pin_lamport, pin_actor = excluded.pin_actor,
		  pin_action = excluded.pin_action, delete_lamport = excluded.delete_lamport,
		  delete_actor = excluded.delete_actor, delete_action = excluded.delete_action,
		  max_lamport = excluded.max_lamport, updated_at_ms = excluded.updated_at_ms`,
		st.OriginDevice, st.OriginID, boolIntStore(st.Pinned), boolIntStore(st.Read),
		boolIntStore(st.Deleted), int64(st.PinLamport), st.PinActor, st.PinAction,
		int64(st.DeleteLamport), st.DeleteActor, st.DeleteAction,
		int64(st.MaxLamport), st.UpdatedAtMs)
	if err != nil {
		return fmt.Errorf("localstore: put item state: %w", err)
	}
	return nil
}

// SetItemPinned updates the local pin flag (used by local UI actions before
// the ItemState event is recorded).
func (s *Store) SetItemPinned(ctx context.Context, originDevice, originID []byte, pinned bool, nowMs int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx, `
		UPDATE item_state SET pinned = ?, updated_at_ms = ? WHERE origin_device = ? AND origin_id = ?`,
		boolIntStore(pinned), nowMs, originDevice, originID)
	if err != nil {
		return fmt.Errorf("localstore: set item pinned: %w", err)
	}
	return nil
}

// RecordItemAction records one applied ItemState action. It returns false when
// the action was already applied (idempotence).
func (s *Store) RecordItemAction(ctx context.Context, originDevice, originID, actionID []byte, nowMs int64) (bool, error) {
	if err := validItemKey(originDevice, originID); err != nil {
		return false, err
	}
	if len(actionID) != 16 {
		return false, fmt.Errorf("localstore: action_id is %d bytes", len(actionID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		INSERT OR IGNORE INTO item_state_actions(origin_device, origin_id, action_id, applied_at_ms)
		VALUES (?,?,?,?)`, originDevice, originID, actionID, nowMs)
	if err != nil {
		return false, fmt.Errorf("localstore: record item action: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// ApplyItemStateAction atomically records actionID (once) and, when it is
// new, writes merge(currentState) as the item state in the same transaction.
// A crash can therefore not leave the action recorded while its state write
// is lost. merge is called with the state read by the transaction; it must
// be pure (never call back into the store). Returning applied=false means
// the action was already recorded and merge was not called.
func (s *Store) ApplyItemStateAction(ctx context.Context, originDevice, originID, actionID []byte,
	nowMs int64, merge func(ItemState) ItemState) (ItemState, bool, error) {
	var empty ItemState
	if err := validItemKey(originDevice, originID); err != nil {
		return empty, false, err
	}
	if len(actionID) != 16 {
		return empty, false, fmt.Errorf("localstore: action_id is %d bytes", len(actionID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, false, fmt.Errorf("localstore: begin item state action: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, `
		INSERT OR IGNORE INTO item_state_actions(origin_device, origin_id, action_id, applied_at_ms)
		VALUES (?,?,?,?)`, originDevice, originID, actionID, nowMs)
	if err != nil {
		return empty, false, fmt.Errorf("localstore: record item action: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		if err := tx.Commit(); err != nil {
			return empty, false, fmt.Errorf("localstore: commit item state action: %w", err)
		}
		return empty, false, nil
	}
	st := ItemState{OriginDevice: append([]byte(nil), originDevice...), OriginID: append([]byte(nil), originID...)}
	var pinned, read, deleted int
	var pinActor, pinAction, deleteActor, deleteAction []byte
	var pinLamport, deleteLamport, maxLamport int64
	err = tx.QueryRowContext(ctx, `
		SELECT pinned, read, deleted, pin_lamport, pin_actor, pin_action,
		       delete_lamport, delete_actor, delete_action, max_lamport, updated_at_ms
		  FROM item_state WHERE origin_device = ? AND origin_id = ?`, originDevice, originID).
		Scan(&pinned, &read, &deleted, &pinLamport, &pinActor, &pinAction,
			&deleteLamport, &deleteActor, &deleteAction, &maxLamport, &st.UpdatedAtMs)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return empty, false, fmt.Errorf("localstore: get item state: %w", err)
	}
	if err == nil {
		st.Pinned, st.Read, st.Deleted = pinned != 0, read != 0, deleted != 0
		st.PinLamport, st.MaxLamport = uint64(pinLamport), uint64(maxLamport)
		st.PinActor, st.PinAction = pinActor, pinAction
		st.DeleteLamport, st.DeleteActor, st.DeleteAction = uint64(deleteLamport), deleteActor, deleteAction
	}
	merged := merge(st)
	merged.OriginDevice = append([]byte(nil), originDevice...)
	merged.OriginID = append([]byte(nil), originID...)
	if merged.UpdatedAtMs <= 0 {
		merged.UpdatedAtMs = nowMs
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO item_state(origin_device, origin_id, pinned, read, deleted, pin_lamport,
		                       pin_actor, pin_action, delete_lamport, delete_actor, delete_action,
		                       max_lamport, updated_at_ms)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(origin_device, origin_id) DO UPDATE SET
		  pinned = excluded.pinned, read = excluded.read, deleted = excluded.deleted,
		  pin_lamport = excluded.pin_lamport, pin_actor = excluded.pin_actor,
		  pin_action = excluded.pin_action, delete_lamport = excluded.delete_lamport,
		  delete_actor = excluded.delete_actor, delete_action = excluded.delete_action,
		  max_lamport = excluded.max_lamport, updated_at_ms = excluded.updated_at_ms`,
		merged.OriginDevice, merged.OriginID, boolIntStore(merged.Pinned), boolIntStore(merged.Read),
		boolIntStore(merged.Deleted), int64(merged.PinLamport), merged.PinActor, merged.PinAction,
		int64(merged.DeleteLamport), merged.DeleteActor, merged.DeleteAction,
		int64(merged.MaxLamport), merged.UpdatedAtMs); err != nil {
		return empty, false, fmt.Errorf("localstore: put item state: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return empty, false, fmt.Errorf("localstore: commit item state action: %w", err)
	}
	return merged, true, nil
}

// ItemActionSeen reports whether one action_id was already applied.
func (s *Store) ItemActionSeen(ctx context.Context, originDevice, originID, actionID []byte) (bool, error) {
	if err := validItemKey(originDevice, originID); err != nil {
		return false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var one int
	err := s.db.QueryRowContext(ctx, `
		SELECT 1 FROM item_state_actions WHERE origin_device = ? AND origin_id = ? AND action_id = ?`,
		originDevice, originID, actionID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("localstore: item action seen: %w", err)
	}
	return true, nil
}

// PutTombstone records/extends the delete tombstone for an item.
func (s *Store) PutTombstone(ctx context.Context, originDevice, originID []byte, expiresAtMs int64) error {
	if err := validItemKey(originDevice, originID); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO tombstones(origin_device, origin_id, expires_at_ms) VALUES (?,?,?)
		ON CONFLICT(origin_device, origin_id) DO UPDATE SET
		  expires_at_ms = MAX(tombstones.expires_at_ms, excluded.expires_at_ms)`,
		originDevice, originID, expiresAtMs)
	if err != nil {
		return fmt.Errorf("localstore: put tombstone: %w", err)
	}
	return nil
}

// GetTombstone returns the tombstone expiry for an item.
func (s *Store) GetTombstone(ctx context.Context, originDevice, originID []byte) (int64, bool, error) {
	if err := validItemKey(originDevice, originID); err != nil {
		return 0, false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var expires int64
	err := s.db.QueryRowContext(ctx, `
		SELECT expires_at_ms FROM tombstones WHERE origin_device = ? AND origin_id = ?`,
		originDevice, originID).Scan(&expires)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("localstore: get tombstone: %w", err)
	}
	return expires, true, nil
}

// PruneTombstones deletes expired tombstones.
func (s *Store) PruneTombstones(ctx context.Context, nowMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `DELETE FROM tombstones WHERE expires_at_ms <= ?`, nowMs)
	if err != nil {
		return 0, fmt.Errorf("localstore: prune tombstones: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// PutPendingItemState stores a state event that arrived before its content.
func (s *Store) PutPendingItemState(ctx context.Context, p PendingItemState) error {
	if len(p.GroupID) != ids.GroupIDSize || len(p.ActionID) != 16 {
		return errors.New("localstore: pending item state has invalid ids")
	}
	if err := validItemKey(p.OriginDevice, p.OriginID); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx, `
		INSERT OR REPLACE INTO pending_item_states(group_id, origin_device, origin_id, action_id, body, expires_at_ms)
		VALUES (?,?,?,?,?,?)`, p.GroupID, p.OriginDevice, p.OriginID, p.ActionID, p.Body, p.ExpiresAtMs)
	if err != nil {
		return fmt.Errorf("localstore: put pending item state: %w", err)
	}
	return nil
}

// ListPendingItemStates returns unexpired pending state events for an item.
func (s *Store) ListPendingItemStates(ctx context.Context, originDevice, originID []byte, nowMs int64) ([]PendingItemState, error) {
	if err := validItemKey(originDevice, originID); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.QueryContext(ctx, `
		SELECT group_id, origin_device, origin_id, action_id, body, expires_at_ms
		  FROM pending_item_states
		 WHERE origin_device = ? AND origin_id = ? AND expires_at_ms > ?`,
		originDevice, originID, nowMs)
	if err != nil {
		return nil, fmt.Errorf("localstore: list pending item states: %w", err)
	}
	defer rows.Close()
	out := make([]PendingItemState, 0)
	for rows.Next() {
		var p PendingItemState
		if err := rows.Scan(&p.GroupID, &p.OriginDevice, &p.OriginID, &p.ActionID, &p.Body, &p.ExpiresAtMs); err != nil {
			return nil, fmt.Errorf("localstore: scan pending item state: %w", err)
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read pending item states: %w", err)
	}
	return out, nil
}

// DeletePendingItemState removes one pending state event.
func (s *Store) DeletePendingItemState(ctx context.Context, groupID, originDevice, originID, actionID []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx, `
		DELETE FROM pending_item_states
		 WHERE group_id = ? AND origin_device = ? AND origin_id = ? AND action_id = ?`,
		groupID, originDevice, originID, actionID)
	if err != nil {
		return fmt.Errorf("localstore: delete pending item state: %w", err)
	}
	return nil
}

// PrunePendingItemStates removes expired pending state events.
func (s *Store) PrunePendingItemStates(ctx context.Context, nowMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `DELETE FROM pending_item_states WHERE expires_at_ms <= ?`, nowMs)
	if err != nil {
		return 0, fmt.Errorf("localstore: prune pending item states: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// PruneItemActions removes action dedupe rows older than cutoffMs.
func (s *Store) PruneItemActions(ctx context.Context, cutoffMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `DELETE FROM item_state_actions WHERE applied_at_ms <= ?`, cutoffMs)
	if err != nil {
		return 0, fmt.Errorf("localstore: prune item actions: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func nowMillis() int64 { return time.Now().UnixMilli() }

// NextGroupSeq advances and returns the per-group send sequence counter. Each
// group has an independent counter shared by all of a device's copies to it.
func (s *Store) NextGroupSeq(ctx context.Context, groupID []byte) (uint64, error) {
	if len(groupID) != ids.GroupIDSize {
		return 0, fmt.Errorf("localstore: group_id is %d bytes", len(groupID))
	}
	key := "seq.group." + hex.EncodeToString(groupID)
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("localstore: begin group seq: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	raw, ok, err := metaLockedTx(ctx, tx, key)
	if err != nil {
		return 0, err
	}
	var seq uint64
	if ok && raw != "" {
		if seq, err = strconv.ParseUint(raw, 10, 64); err != nil {
			return 0, fmt.Errorf("localstore: invalid %s: %w", key, err)
		}
	}
	seq++
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
		key, strconv.FormatUint(seq, 10)); err != nil {
		return 0, fmt.Errorf("localstore: store group seq: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("localstore: commit group seq: %w", err)
	}
	return seq, nil
}

package localstore

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/liaozzzzzz/necto/core/ids"
)

// GroupKind is groups.kind.
type GroupKind int

const (
	GroupShared    GroupKind = 0
	GroupLocalPair GroupKind = 1
)

// GroupState is groups.state.
type GroupState int

const (
	GroupActive  GroupState = 0
	GroupLeft    GroupState = 1
	GroupRevoked GroupState = 2
	// GroupPending is a local-pair group created for an invitation but not yet
	// paired. It is not an active group: it must not fan out content, appear in
	// device lists, or be loaded into the active GroupContext registry.
	GroupPending GroupState = 3
)

// Group is one encryption/authorization scope. A device has at most one
// shared group and zero or more local-pair groups.
type Group struct {
	GroupID     []byte
	Kind        GroupKind
	State       GroupState
	CreatedAtMs int64
	HubURL      string
	HubQUICURL  string
	HubDeviceID []byte
	HubIDPub    []byte
	// PendingExpiresAtMs is when an unpaired local group must be removed.
	// Zero means no expiry (active groups / legacy rows).
	PendingExpiresAtMs int64
}

// Validate checks field lengths and enum values.
func (g Group) Validate() error {
	if len(g.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("localstore: group_id is %d bytes", len(g.GroupID))
	}
	if g.Kind != GroupShared && g.Kind != GroupLocalPair {
		return fmt.Errorf("localstore: unknown group kind %d", g.Kind)
	}
	if g.State != GroupActive && g.State != GroupLeft && g.State != GroupRevoked && g.State != GroupPending {
		return fmt.Errorf("localstore: unknown group state %d", g.State)
	}
	if len(g.HubDeviceID) != 0 && len(g.HubDeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("localstore: group hub_device_id is %d bytes", len(g.HubDeviceID))
	}
	if len(g.HubIDPub) != 0 && len(g.HubIDPub) != 32 {
		return fmt.Errorf("localstore: group hub_id_pub is %d bytes", len(g.HubIDPub))
	}
	return nil
}

// UpsertGroup inserts or updates a group's descriptive fields. It never
// changes an existing group's state: transitions go through SetGroupState.
func (s *Store) UpsertGroup(ctx context.Context, g Group) error {
	if err := g.Validate(); err != nil {
		return err
	}
	if g.CreatedAtMs <= 0 {
		g.CreatedAtMs = time.Now().UnixMilli()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO groups(group_id, kind, state, created_at_ms, hub_url, hub_quic_url,
		                  hub_device_id, hub_id_pub, pending_expires_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(group_id) DO UPDATE SET
		  kind = excluded.kind, created_at_ms = MIN(groups.created_at_ms, excluded.created_at_ms),
		  hub_url = CASE WHEN excluded.hub_url <> '' THEN excluded.hub_url ELSE groups.hub_url END,
		  hub_quic_url = CASE WHEN excluded.hub_quic_url <> '' THEN excluded.hub_quic_url ELSE groups.hub_quic_url END,
		  hub_device_id = COALESCE(excluded.hub_device_id, groups.hub_device_id),
		  hub_id_pub = COALESCE(excluded.hub_id_pub, groups.hub_id_pub),
		  pending_expires_at_ms = excluded.pending_expires_at_ms`,
		g.GroupID, int(g.Kind), int(g.State), g.CreatedAtMs, g.HubURL, g.HubQUICURL,
		nullableBytes(g.HubDeviceID), nullableBytes(g.HubIDPub), g.PendingExpiresAtMs)
	if err != nil {
		return fmt.Errorf("localstore: upsert group: %w", err)
	}
	return nil
}

// SaveSharedGroup stores the single active shared group. It replaces a
// different shared group instead of merging memberships, preserving the
// "at most one shared group per device" rule. Group identity and hub
// coordinates are validated through HubBinding.Validate.
func (s *Store) SaveSharedGroup(ctx context.Context, g Group) error {
	if g.Kind != GroupShared {
		return errors.New("localstore: SaveSharedGroup requires a shared group")
	}
	b := HubBinding{URL: g.HubURL, QUICURL: g.HubQUICURL,
		DeviceID: g.HubDeviceID, IDPub: g.HubIDPub, GroupID: g.GroupID}
	if err := b.Validate(); err != nil {
		return err
	}
	old, hadOld, err := s.SharedGroup(ctx, false)
	if err != nil {
		return err
	}
	if err := s.UpsertGroup(ctx, g); err != nil {
		return err
	}
	if hadOld && !bytes.Equal(old.GroupID, g.GroupID) {
		if err := s.DeleteGroup(ctx, old.GroupID); err != nil {
			return err
		}
	}
	return nil
}

// GetGroup returns one group record.
func (s *Store) GetGroup(ctx context.Context, groupID []byte) (Group, error) {
	var g Group
	if len(groupID) != ids.GroupIDSize {
		return g, fmt.Errorf("localstore: group_id is %d bytes", len(groupID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getGroupLocked(ctx, groupID)
}

func (s *Store) getGroupLocked(ctx context.Context, groupID []byte) (Group, error) {
	var g Group
	var kind, state int
	var hubDevice, hubPub []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT group_id, kind, state, created_at_ms, hub_url, hub_quic_url, hub_device_id, hub_id_pub, pending_expires_at_ms
		FROM groups WHERE group_id = ?`, groupID).
		Scan(&g.GroupID, &kind, &state, &g.CreatedAtMs, &g.HubURL, &g.HubQUICURL, &hubDevice, &hubPub,
			&g.PendingExpiresAtMs)
	if errors.Is(err, sql.ErrNoRows) {
		return g, ErrNotFound
	}
	if err != nil {
		return g, fmt.Errorf("localstore: get group: %w", err)
	}
	g.Kind, g.State = GroupKind(kind), GroupState(state)
	g.HubDeviceID, g.HubIDPub = hubDevice, hubPub
	return g, nil
}

// ListGroups returns all groups ordered by creation. Expired/left groups are
// included when includeInactive is true.
func (s *Store) ListGroups(ctx context.Context, includeInactive bool) ([]Group, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	query := `SELECT group_id, kind, state, created_at_ms, hub_url, hub_quic_url, hub_device_id, hub_id_pub, pending_expires_at_ms FROM groups`
	if !includeInactive {
		query += ` WHERE state = 0`
	}
	query += ` ORDER BY created_at_ms, group_id`
	rows, err := s.db.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("localstore: list groups: %w", err)
	}
	defer rows.Close()
	out := make([]Group, 0)
	for rows.Next() {
		var g Group
		var kind, state int
		if err := rows.Scan(&g.GroupID, &kind, &state, &g.CreatedAtMs, &g.HubURL, &g.HubQUICURL,
			&g.HubDeviceID, &g.HubIDPub, &g.PendingExpiresAtMs); err != nil {
			return nil, fmt.Errorf("localstore: scan group: %w", err)
		}
		g.Kind, g.State = GroupKind(kind), GroupState(state)
		out = append(out, g)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read groups: %w", err)
	}
	return out, nil
}

// SetGroupState changes a group's lifecycle state.
func (s *Store) SetGroupState(ctx context.Context, groupID []byte, state GroupState) error {
	if len(groupID) != ids.GroupIDSize {
		return fmt.Errorf("localstore: group_id is %d bytes", len(groupID))
	}
	if state != GroupActive && state != GroupLeft && state != GroupRevoked && state != GroupPending {
		return fmt.Errorf("localstore: unknown group state %d", state)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `UPDATE groups SET state = ? WHERE group_id = ?`, int(state), groupID)
	if err != nil {
		return fmt.Errorf("localstore: set group state: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// SetPendingExpiresAt sets the deadline for an unpaired pending local group.
func (s *Store) SetPendingExpiresAt(ctx context.Context, groupID []byte, expiresAtMs int64) error {
	if len(groupID) != ids.GroupIDSize {
		return fmt.Errorf("localstore: group_id is %d bytes", len(groupID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx,
		`UPDATE groups SET pending_expires_at_ms = ? WHERE group_id = ?`, expiresAtMs, groupID)
	if err != nil {
		return fmt.Errorf("localstore: set pending expiry: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteGroup removes a group and every group-scoped row: memberships, outbox
// rows, deliveries, seen replay rows, item_groups links and pending states.
// Keystore keys live in another database and must be deleted separately.
func (s *Store) DeleteGroup(ctx context.Context, groupID []byte) error {
	if len(groupID) != ids.GroupIDSize {
		return fmt.Errorf("localstore: group_id is %d bytes", len(groupID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin delete group: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, stmt := range []string{
		`DELETE FROM groups WHERE group_id = ?`,
		`DELETE FROM group_members WHERE group_id = ?`,
		`DELETE FROM outbox WHERE group_id = ?`,
		`DELETE FROM deliveries WHERE group_id = ?`,
		`DELETE FROM seen_messages WHERE group_id = ?`,
		`DELETE FROM item_groups WHERE group_id = ?`,
		`DELETE FROM pending_item_states WHERE group_id = ?`,
		`DELETE FROM key_grants_out WHERE group_id = ?`,
	} {
		if _, err := tx.ExecContext(ctx, stmt, groupID); err != nil {
			return fmt.Errorf("localstore: delete group rows: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit delete group: %w", err)
	}
	return nil
}

// SharedGroup returns the device's single shared group, if any.
func (s *Store) SharedGroup(ctx context.Context, includeInactive bool) (Group, bool, error) {
	groups, err := s.ListGroups(ctx, includeInactive)
	if err != nil {
		return Group{}, false, err
	}
	for _, g := range groups {
		if g.Kind == GroupShared {
			return g, true, nil
		}
	}
	return Group{}, false, nil
}

// Device is the merged, group-independent view of a remote device.
type Device struct {
	DeviceID     []byte
	Name         string
	Platform     uint8
	Capabilities uint64
	JoinedAtMs   int64
	LastSeenMs   int64
	Groups       [][]byte
}

// ListDevices merges memberships by device_id so the UI can show one row per
// device regardless of how many groups it belongs to.
func (s *Store) ListDevices(ctx context.Context) ([]Device, error) {
	members, err := s.ListPeers(ctx, false)
	if err != nil {
		return nil, err
	}
	// Invitation-only local groups are not device networks: their member rows
	// (including the invite-only self row) must not appear in the device list.
	// A missing group row is treated as a legacy active membership.
	pendingGroups := map[string]struct{}{}
	if groups, gerr := s.ListGroups(ctx, true); gerr == nil {
		for _, g := range groups {
			if g.State == GroupPending {
				pendingGroups[string(g.GroupID)] = struct{}{}
			}
		}
	}
	order := make([]string, 0)
	byID := make(map[string]*Device)
	for _, m := range members {
		if _, pending := pendingGroups[string(m.GroupID)]; pending {
			continue
		}
		key := string(m.DeviceID)
		d, ok := byID[key]
		if !ok {
			d = &Device{DeviceID: append([]byte(nil), m.DeviceID...), Name: m.Name,
				Platform: m.Platform, Capabilities: m.Capabilities, JoinedAtMs: m.JoinedAtMs,
				LastSeenMs: m.LastSeenMs}
			byID[key] = d
			order = append(order, key)
		}
		if d.JoinedAtMs == 0 || (m.JoinedAtMs > 0 && m.JoinedAtMs < d.JoinedAtMs) {
			d.JoinedAtMs = m.JoinedAtMs
		}
		if m.LastSeenMs > d.LastSeenMs {
			d.LastSeenMs = m.LastSeenMs
		}
		dup := false
		for _, g := range d.Groups {
			if string(g) == string(m.GroupID) {
				dup = true
				break
			}
		}
		if !dup {
			d.Groups = append(d.Groups, append([]byte(nil), m.GroupID...))
		}
	}
	out := make([]Device, 0, len(order))
	for _, key := range order {
		out = append(out, *byID[key])
	}
	return out, nil
}

func nullableBytes(b []byte) any {
	if len(b) == 0 {
		return nil
	}
	return b
}

package localstore

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// PeerState is the local membership state.
type PeerState int

const (
	PeerActive  PeerState = 0
	PeerRevoked PeerState = 1
)

var (
	// ErrPeerConflict means an existing peer row has a different group/public
	// key. A device_id derives from its Ed25519 key, so this is never a
	// legitimate silent key change.
	ErrPeerConflict = errors.New("localstore: peer keys or group conflict with the stored member")
	// ErrPeerRevoked means the caller tried to make a revoked peer active again.
	ErrPeerRevoked = errors.New("localstore: peer is revoked")
	// ErrPeerStateConflict means UpsertPeer was used to change membership
	// state; use RevokePeer for that transition instead.
	ErrPeerStateConflict = errors.New("localstore: use RevokePeer to change peer state")
)

// Peer is the device-local view of one group member. Public keys are stored in
// the clear (they are public); private identity material lives in keystore.
type Peer struct {
	DeviceID     []byte
	GroupID      []byte
	Name         string
	Platform     uint8
	IDPub        []byte
	XPub         []byte
	Capabilities uint64
	JoinedAtMs   int64
	LastSeenMs   int64 // 0 means unknown/never seen
	State        PeerState
	RevokedAtMs  int64 // 0 means not revoked
}

// Validate checks field lengths and that DeviceID derives from IDPub.
func (p Peer) Validate() error {
	if len(p.DeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("localstore: peer device_id is %d bytes", len(p.DeviceID))
	}
	if len(p.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("localstore: peer group_id is %d bytes", len(p.GroupID))
	}
	if len(p.IDPub) != 32 || len(p.XPub) != 32 {
		return fmt.Errorf("localstore: peer id_pub/x_pub must be 32 bytes")
	}
	derived, err := ids.DeviceID(p.IDPub)
	if err != nil {
		return fmt.Errorf("localstore: peer id_pub: %w", err)
	}
	if string(derived) != string(p.DeviceID) {
		return errors.New("localstore: peer device_id does not derive from id_pub")
	}
	if p.State != PeerActive && p.State != PeerRevoked {
		return fmt.Errorf("localstore: unknown peer state %d", p.State)
	}
	if p.State == PeerRevoked && p.RevokedAtMs == 0 {
		return errors.New("localstore: revoked peer needs revoked_at_ms")
	}
	if p.State == PeerActive && p.RevokedAtMs != 0 {
		return errors.New("localstore: active peer has revoked_at_ms")
	}
	return nil
}

// UpsertMember adds or updates one group member. Mutable display fields may be
// updated, but public keys cannot change for the same (group, device) pair.
// Revoked rows are never resurrected by this method.
func (s *Store) UpsertMember(ctx context.Context, p Peer) error {
	if err := p.Validate(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin member upsert: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var oldIDPub, oldXPub []byte
	var oldState int
	err = tx.QueryRowContext(ctx,
		`SELECT id_pub, x_pub, state FROM group_members WHERE group_id = ? AND device_id = ?`,
		p.GroupID, p.DeviceID).Scan(&oldIDPub, &oldXPub, &oldState)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		_, err = tx.ExecContext(ctx, `
			INSERT INTO group_members(group_id, device_id, name, platform, id_pub, x_pub,
			                          capabilities, joined_at_ms, last_seen_ms, state, revoked_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, 0), ?, NULLIF(?, 0))`,
			p.GroupID, p.DeviceID, p.Name, p.Platform, p.IDPub, p.XPub,
			p.Capabilities, p.JoinedAtMs, p.LastSeenMs, int(p.State), p.RevokedAtMs)
		if err != nil {
			return fmt.Errorf("localstore: insert member: %w", err)
		}
	case err != nil:
		return fmt.Errorf("localstore: read member for upsert: %w", err)
	default:
		if !bytes.Equal(oldIDPub, p.IDPub) || !bytes.Equal(oldXPub, p.XPub) {
			return ErrPeerConflict
		}
		if PeerState(oldState) == PeerRevoked && p.State == PeerActive {
			return ErrPeerRevoked
		}
		if PeerState(oldState) == PeerActive && p.State == PeerRevoked {
			return ErrPeerStateConflict
		}
		// JoinedAtMs is authoritative once set; LastSeenMs only moves forward.
		_, err = tx.ExecContext(ctx, `
			UPDATE group_members SET name = ?, platform = ?, capabilities = ?,
			       last_seen_ms = CASE
			           WHEN last_seen_ms IS NULL OR last_seen_ms < ? THEN NULLIF(?, 0)
			           ELSE last_seen_ms END
			WHERE group_id = ? AND device_id = ?`,
			p.Name, p.Platform, p.Capabilities, p.LastSeenMs, p.LastSeenMs, p.GroupID, p.DeviceID)
		if err != nil {
			return fmt.Errorf("localstore: update member: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit member upsert: %w", err)
	}
	// Keep the device display row in sync (best effort; the member row is the
	// authorization record).
	if err := s.upsertDevice(ctx, p); err != nil {
		return err
	}
	return nil
}

func (s *Store) upsertDevice(ctx context.Context, p Peer) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO devices(device_id, name, platform, capabilities, last_seen_ms)
		VALUES (?, ?, ?, ?, NULLIF(?, 0))
		ON CONFLICT(device_id) DO UPDATE SET
		  name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE devices.name END,
		  platform = CASE WHEN excluded.platform <> 0 THEN excluded.platform ELSE devices.platform END,
		  capabilities = excluded.capabilities,
		  last_seen_ms = CASE WHEN excluded.last_seen_ms IS NULL THEN devices.last_seen_ms
		                      ELSE MAX(COALESCE(devices.last_seen_ms, 0), excluded.last_seen_ms) END`,
		p.DeviceID, p.Name, p.Platform, p.Capabilities, p.LastSeenMs)
	if err != nil {
		return fmt.Errorf("localstore: upsert device: %w", err)
	}
	return nil
}

// UpsertPeer is the device-unscoped compatibility entry point. The peer's
// GroupID selects the membership row.
func (s *Store) UpsertPeer(ctx context.Context, p Peer) error { return s.UpsertMember(ctx, p) }

// UpdateMemberProfile applies a member's self-reported display metadata to
// every active group membership and the merged device row. Keys, state and
// admission time are untouched. Direct LAN peers use this so a rename is
// visible without rejoining; server members already learn it through DevList.
func (s *Store) UpdateMemberProfile(ctx context.Context, deviceID []byte, name string, platform uint8, capabilities uint64) error {
	if len(deviceID) != ids.DeviceIDSize {
		return fmt.Errorf("localstore: member device_id is %d bytes", len(deviceID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin member profile update: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		UPDATE group_members SET name = ?, platform = ?, capabilities = ?
		 WHERE device_id = ? AND state = 0`,
		name, int(platform), capabilities, deviceID); err != nil {
		return fmt.Errorf("localstore: update member profile: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO devices(device_id, name, platform, capabilities)
		VALUES (?,?,?,?)
		ON CONFLICT(device_id) DO UPDATE SET
			name = excluded.name, platform = excluded.platform,
			capabilities = excluded.capabilities`,
		deviceID, name, int(platform), capabilities); err != nil {
		return fmt.Errorf("localstore: update device profile: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit member profile: %w", err)
	}
	return nil
}

// GetMember returns one member of one group (active or revoked).
func (s *Store) GetMember(ctx context.Context, groupID, deviceID []byte) (Peer, error) {
	var p Peer
	if len(deviceID) != ids.DeviceIDSize {
		return p, fmt.Errorf("localstore: member device_id is %d bytes", len(deviceID))
	}
	if len(groupID) != ids.GroupIDSize {
		return p, fmt.Errorf("localstore: member group_id is %d bytes", len(groupID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var lastSeen, revokedAt sql.NullInt64
	var state int
	err := s.db.QueryRowContext(ctx, `
		SELECT group_id, device_id, name, platform, id_pub, x_pub,
		       capabilities, joined_at_ms, last_seen_ms, state, revoked_at_ms
		FROM group_members WHERE group_id = ? AND device_id = ?`, groupID, deviceID).
		Scan(&p.GroupID, &p.DeviceID, &p.Name, &p.Platform, &p.IDPub, &p.XPub,
			&p.Capabilities, &p.JoinedAtMs, &lastSeen, &state, &revokedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return p, ErrNotFound
	}
	if err != nil {
		return p, fmt.Errorf("localstore: get member: %w", err)
	}
	p.State = PeerState(state)
	if lastSeen.Valid {
		p.LastSeenMs = lastSeen.Int64
	}
	if revokedAt.Valid {
		p.RevokedAtMs = revokedAt.Int64
	}
	return p, nil
}

// GetPeer returns the first membership row for a device across all groups.
// New group-scoped code should use GetMember.
func (s *Store) GetPeer(ctx context.Context, deviceID []byte) (Peer, error) {
	var p Peer
	if len(deviceID) != ids.DeviceIDSize {
		return p, fmt.Errorf("localstore: peer device_id is %d bytes", len(deviceID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var lastSeen, revokedAt sql.NullInt64
	var state int
	err := s.db.QueryRowContext(ctx, `
		SELECT group_id, device_id, name, platform, id_pub, x_pub,
		       capabilities, joined_at_ms, last_seen_ms, state, revoked_at_ms
		FROM group_members WHERE device_id = ?
		ORDER BY state, joined_at_ms, group_id LIMIT 1`, deviceID).
		Scan(&p.GroupID, &p.DeviceID, &p.Name, &p.Platform, &p.IDPub, &p.XPub,
			&p.Capabilities, &p.JoinedAtMs, &lastSeen, &state, &revokedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return p, ErrNotFound
	}
	if err != nil {
		return p, fmt.Errorf("localstore: get peer: %w", err)
	}
	p.State = PeerState(state)
	if lastSeen.Valid {
		p.LastSeenMs = lastSeen.Int64
	}
	if revokedAt.Valid {
		p.RevokedAtMs = revokedAt.Int64
	}
	return p, nil
}

// ListGroupMembers returns the members of one group ordered by join time.
func (s *Store) ListGroupMembers(ctx context.Context, groupID []byte, includeRevoked bool) ([]Peer, error) {
	if len(groupID) != ids.GroupIDSize {
		return nil, fmt.Errorf("localstore: member group_id is %d bytes", len(groupID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	query := `
		SELECT group_id, device_id, name, platform, id_pub, x_pub,
		       capabilities, joined_at_ms, last_seen_ms, state, revoked_at_ms
		FROM group_members WHERE group_id = ?`
	if !includeRevoked {
		query += ` AND state = 0`
	}
	query += ` ORDER BY (state != 0), joined_at_ms, device_id`
	return s.queryMembers(ctx, query, groupID)
}

// ListPeers returns members across all groups. The group-unscoped view is kept
// for compatibility; group-aware callers use ListGroupMembers.
func (s *Store) ListPeers(ctx context.Context, includeRevoked bool) ([]Peer, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	query := `
		SELECT group_id, device_id, name, platform, id_pub, x_pub,
		       capabilities, joined_at_ms, last_seen_ms, state, revoked_at_ms
		FROM group_members`
	if !includeRevoked {
		query += ` WHERE state = 0`
	}
	query += ` ORDER BY (state != 0), joined_at_ms, device_id, group_id`
	return s.queryMembers(ctx, query)
}

func (s *Store) queryMembers(ctx context.Context, query string, args ...any) ([]Peer, error) {
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("localstore: list peers: %w", err)
	}
	defer rows.Close()
	var out []Peer
	for rows.Next() {
		var p Peer
		var lastSeen, revokedAt sql.NullInt64
		var state int
		if err := rows.Scan(&p.GroupID, &p.DeviceID, &p.Name, &p.Platform, &p.IDPub, &p.XPub,
			&p.Capabilities, &p.JoinedAtMs, &lastSeen, &state, &revokedAt); err != nil {
			return nil, fmt.Errorf("localstore: scan peer: %w", err)
		}
		p.State = PeerState(state)
		if lastSeen.Valid {
			p.LastSeenMs = lastSeen.Int64
		}
		if revokedAt.Valid {
			p.RevokedAtMs = revokedAt.Int64
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read peers: %w", err)
	}
	if out == nil {
		out = []Peer{}
	}
	return out, nil
}

// SetMemberState transitions one group membership row. Revoking is idempotent.
func (s *Store) SetMemberState(ctx context.Context, groupID, deviceID []byte, state PeerState, revokedAtMs int64) error {
	if len(groupID) != ids.GroupIDSize || len(deviceID) != ids.DeviceIDSize {
		return errors.New("localstore: invalid member state key")
	}
	if state == PeerRevoked && revokedAtMs <= 0 {
		return errors.New("localstore: revoked_at_ms must be positive")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if state == PeerActive {
		res, err := s.db.ExecContext(ctx,
			`UPDATE group_members SET state = 0, revoked_at_ms = NULL
			  WHERE group_id = ? AND device_id = ?`, groupID, deviceID)
		if err != nil {
			return fmt.Errorf("localstore: activate member: %w", err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		return nil
	}
	res, err := s.db.ExecContext(ctx,
		`UPDATE group_members SET state = 1, revoked_at_ms = ?
		  WHERE group_id = ? AND device_id = ? AND state = 0`,
		revokedAtMs, groupID, deviceID)
	if err != nil {
		return fmt.Errorf("localstore: revoke member: %w", err)
	}
	if n, _ := res.RowsAffected(); n != 0 {
		return nil
	}
	var exists int
	err = s.db.QueryRowContext(ctx, `SELECT 1 FROM group_members WHERE group_id = ? AND device_id = ?`,
		groupID, deviceID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("localstore: check revoked member: %w", err)
	}
	return nil
}

// DeleteMember removes one membership row outright (used when a local pair
// is dissolved or a stale group is dropped).
func (s *Store) DeleteMember(ctx context.Context, groupID, deviceID []byte) error {
	if len(groupID) != ids.GroupIDSize || len(deviceID) != ids.DeviceIDSize {
		return errors.New("localstore: invalid member key")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.db.ExecContext(ctx,
		`DELETE FROM group_members WHERE group_id = ? AND device_id = ?`, groupID, deviceID); err != nil {
		return fmt.Errorf("localstore: delete member: %w", err)
	}
	return nil
}

// RevokePeer marks every active membership row for a device revoked. It is
// the group-unscoped compatibility helper; group-aware callers use
// SetMemberState.
func (s *Store) RevokePeer(ctx context.Context, deviceID []byte, revokedAtMs int64) error {
	if len(deviceID) != ids.DeviceIDSize {
		return fmt.Errorf("localstore: peer device_id is %d bytes", len(deviceID))
	}
	if revokedAtMs <= 0 {
		return errors.New("localstore: revoked_at_ms must be positive")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx,
		`UPDATE group_members SET state = 1, revoked_at_ms = ? WHERE device_id = ? AND state = 0`,
		revokedAtMs, deviceID)
	if err != nil {
		return fmt.Errorf("localstore: revoke peer: %w", err)
	}
	n, _ := res.RowsAffected()
	if n != 0 {
		return nil
	}
	var exists int
	err = s.db.QueryRowContext(ctx, `SELECT 1 FROM group_members WHERE device_id = ?`, deviceID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("localstore: check revoked peer: %w", err)
	}
	return nil
}

// ReactivatePeer makes a revoked peer active again after the hub's active
// DevList or a fresh pairing confirms the same group and public keys.
func (s *Store) ReactivatePeer(ctx context.Context, p Peer) error {
	if p.State != PeerActive || p.RevokedAtMs != 0 {
		return errors.New("localstore: reactivated peer must be active")
	}
	if err := p.Validate(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin peer reactivate: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var oldIDPub, oldXPub []byte
	var oldState int
	err = tx.QueryRowContext(ctx,
		`SELECT id_pub, x_pub, state FROM group_members WHERE group_id = ? AND device_id = ?`,
		p.GroupID, p.DeviceID).
		Scan(&oldIDPub, &oldXPub, &oldState)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("localstore: read peer for reactivation: %w", err)
	}
	if !bytes.Equal(oldIDPub, p.IDPub) || !bytes.Equal(oldXPub, p.XPub) {
		return ErrPeerConflict
	}
	if PeerState(oldState) == PeerActive {
		return nil
	}
	if PeerState(oldState) != PeerRevoked {
		return fmt.Errorf("localstore: unknown peer state %d", oldState)
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE group_members SET state = 0, revoked_at_ms = NULL, name = ?, platform = ?,
		        capabilities = ?, joined_at_ms = ?, last_seen_ms = ?
		  WHERE group_id = ? AND device_id = ? AND state = 1`,
		p.Name, p.Platform, p.Capabilities, p.JoinedAtMs, p.LastSeenMs, p.GroupID, p.DeviceID); err != nil {
		return fmt.Errorf("localstore: reactivate peer: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit peer reactivate: %w", err)
	}
	return nil
}

// PlatformCapabilities is a convenience guard for callers: a member row may
// carry capability bits from any platform, but unknown bits are preserved.
func (p Peer) HasCapability(c protocol.Capability) bool {
	return protocol.Capability(p.Capabilities).Has(c)
}

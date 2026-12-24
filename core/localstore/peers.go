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
	GroupID       []byte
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

// UpsertPeer adds or updates one member. Mutable display/routing fields may be
// updated, but public keys and group_id cannot change. Revoked rows are never
// resurrected by this method; callers must not silently undo a removal.
func (s *Store) UpsertPeer(ctx context.Context, p Peer) error {
	if err := p.Validate(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin peer upsert: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var oldGroup, oldIDPub, oldXPub []byte
	var oldState int
	err = tx.QueryRowContext(ctx,
		`SELECT group_id, id_pub, x_pub, state FROM peers WHERE device_id = ?`, p.DeviceID).
		Scan(&oldGroup, &oldIDPub, &oldXPub, &oldState)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		_, err = tx.ExecContext(ctx, `
			INSERT INTO peers(device_id, group_id, name, platform, id_pub, x_pub,
			                  capabilities, joined_at_ms, last_seen_ms, state, revoked_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, 0), ?, NULLIF(?, 0))`,
			p.DeviceID, p.GroupID, p.Name, p.Platform, p.IDPub, p.XPub,
			p.Capabilities, p.JoinedAtMs, p.LastSeenMs, int(p.State), p.RevokedAtMs)
		if err != nil {
			return fmt.Errorf("localstore: insert peer: %w", err)
		}
	case err != nil:
		return fmt.Errorf("localstore: read peer for upsert: %w", err)
	default:
		if string(oldGroup) != string(p.GroupID) || string(oldIDPub) != string(p.IDPub) ||
			string(oldXPub) != string(p.XPub) {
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
			UPDATE peers SET name = ?, platform = ?, capabilities = ?,
			       last_seen_ms = CASE
			           WHEN last_seen_ms IS NULL OR last_seen_ms < ? THEN NULLIF(?, 0)
			           ELSE last_seen_ms END
			WHERE device_id = ?`,
			p.Name, p.Platform, p.Capabilities, p.LastSeenMs, p.LastSeenMs, p.DeviceID)
		if err != nil {
			return fmt.Errorf("localstore: update peer: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit peer upsert: %w", err)
	}
	return nil
}

// GetPeer returns one member (active or revoked).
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
		SELECT device_id, group_id, name, platform, id_pub, x_pub,
		       capabilities, joined_at_ms, last_seen_ms, state, revoked_at_ms
		FROM peers WHERE device_id = ?`, deviceID).
		Scan(&p.DeviceID, &p.GroupID, &p.Name, &p.Platform, &p.IDPub, &p.XPub,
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

// ListPeers returns active members ordered by join time and device_id. If
// includeRevoked is true, revoked rows are included at the end.
func (s *Store) ListPeers(ctx context.Context, includeRevoked bool) ([]Peer, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	query := `
		SELECT device_id, group_id, name, platform, id_pub, x_pub,
		       capabilities, joined_at_ms, last_seen_ms, state, revoked_at_ms
		FROM peers`
	if !includeRevoked {
		query += ` WHERE state = 0`
	}
	query += ` ORDER BY (state != 0), joined_at_ms, device_id`
	rows, err := s.db.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("localstore: list peers: %w", err)
	}
	defer rows.Close()
	var out []Peer
	for rows.Next() {
		var p Peer
		var lastSeen, revokedAt sql.NullInt64
		var state int
		if err := rows.Scan(&p.DeviceID, &p.GroupID, &p.Name, &p.Platform, &p.IDPub, &p.XPub,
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

// RevokePeer marks a member revoked at revokedAtMs. Revoking an already
// revoked peer is a no-op; a missing peer returns ErrNotFound. The row is kept
// so the UI can show its history and so it is not silently re-added.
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
		`UPDATE peers SET state = 1, revoked_at_ms = ? WHERE device_id = ? AND state = 0`,
		revokedAtMs, deviceID)
	if err != nil {
		return fmt.Errorf("localstore: revoke peer: %w", err)
	}
	n, _ := res.RowsAffected()
	if n != 0 {
		return nil
	}
	var exists int
	err = s.db.QueryRowContext(ctx, `SELECT 1 FROM peers WHERE device_id = ?`, deviceID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("localstore: check revoked peer: %w", err)
	}
	return nil
}

// ReactivatePeer makes a revoked peer active again after the hub's active
// DevList or a fresh pairing confirms the same group and public keys. It is
// intentionally separate from UpsertPeer so silent resurrection stays
// impossible; callers must have received a new trusted admission.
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
	var oldGroup, oldIDPub, oldXPub []byte
	var oldState int
	err = tx.QueryRowContext(ctx,
		`SELECT group_id, id_pub, x_pub, state FROM peers WHERE device_id = ?`, p.DeviceID).
		Scan(&oldGroup, &oldIDPub, &oldXPub, &oldState)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("localstore: read peer for reactivation: %w", err)
	}
	if !bytes.Equal(oldGroup, p.GroupID) || !bytes.Equal(oldIDPub, p.IDPub) || !bytes.Equal(oldXPub, p.XPub) {
		return ErrPeerConflict
	}
	if PeerState(oldState) == PeerActive {
		return nil
	}
	if PeerState(oldState) != PeerRevoked {
		return fmt.Errorf("localstore: unknown peer state %d", oldState)
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE peers SET state = 0, revoked_at_ms = NULL, name = ?, platform = ?,
		        capabilities = ?, joined_at_ms = ?, last_seen_ms = ?
		  WHERE device_id = ? AND state = 1`,
		p.Name, p.Platform, p.Capabilities, p.JoinedAtMs, p.LastSeenMs, p.DeviceID); err != nil {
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

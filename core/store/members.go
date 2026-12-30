package store

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/liaozzzzzz/necto/core/ids"
)

var (
	// ErrNotMember means the device is not present in the hub member table.
	ErrNotMember = errors.New("store: device is not a member")
	// ErrMemberRevoked means the device exists but its state is revoked.
	ErrMemberRevoked = errors.New("store: device is revoked")
	// ErrGroupMismatch means a member or envelope belongs to another group.
	ErrGroupMismatch = errors.New("store: member belongs to another group")
	// ErrInvalidMember means a member row or lookup argument is malformed.
	ErrInvalidMember = errors.New("store: invalid member")
	// ErrInvalidEnvelope means an envelope cannot enter the hub queue.
	ErrInvalidEnvelope = errors.New("store: invalid envelope")
)

// Member is one row of the NAS member table. State is 0 for active and 1 for
// revoked. []byte fields are copies of the BLOB columns.
type Member struct {
	DeviceID     []byte
	GroupID       []byte
	Name         string
	Platform     uint8
	IDPub        []byte
	XPub         []byte
	Capabilities uint64
	JoinedAtMs   int64
	LastSeenMs   *int64
	State        int
	RevokedAtMs  *int64
	RevokedBy    []byte
}

// Active reports whether the member is currently trusted.
func (m Member) Active() bool { return m.State == 0 }

func validateMember(m Member) error {
	if len(m.DeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: device_id is %d bytes", ErrInvalidMember, len(m.DeviceID))
	}
	if len(m.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("%w: group_id is %d bytes", ErrInvalidMember, len(m.GroupID))
	}
	if len(m.IDPub) != 32 || len(m.XPub) != 32 {
		return fmt.Errorf("%w: public keys must be 32 bytes (id=%d x=%d)", ErrInvalidMember, len(m.IDPub), len(m.XPub))
	}
	if m.Name == "" {
		return fmt.Errorf("%w: empty display name", ErrInvalidMember)
	}
	if m.State != 0 && m.State != 1 {
		return fmt.Errorf("%w: state is %d", ErrInvalidMember, m.State)
	}
	if len(m.RevokedBy) != 0 && len(m.RevokedBy) != ids.DeviceIDSize {
		return fmt.Errorf("%w: revoked_by is %d bytes", ErrInvalidMember, len(m.RevokedBy))
	}
	return nil
}

const memberColumns = `device_id, group_id, name, platform, id_pub, x_pub, capabilities,
	joined_at_ms, last_seen_ms, state, revoked_at_ms, revoked_by`

type rowScanner interface{ Scan(...any) error }

func scanMember(row rowScanner) (Member, error) {
	var m Member
	var platform int
	var lastSeen, revokedAt sql.NullInt64
	if err := row.Scan(&m.DeviceID, &m.GroupID, &m.Name, &platform, &m.IDPub, &m.XPub,
		&m.Capabilities, &m.JoinedAtMs, &lastSeen, &m.State, &revokedAt, &m.RevokedBy); err != nil {
		return Member{}, err
	}
	if platform < 0 || platform > 255 {
		return Member{}, fmt.Errorf("%w: platform is %d", ErrInvalidMember, platform)
	}
	m.Platform = uint8(platform)
	if lastSeen.Valid {
		v := lastSeen.Int64
		m.LastSeenMs = &v
	}
	if revokedAt.Valid {
		v := revokedAt.Int64
		m.RevokedAtMs = &v
	}
	return m, nil
}

// CreateMember inserts a new active member. Public keys and group_id are
// immutable in this schema; changing a key requires revoking the old device
// and admitting a new one.
func (s *Store) CreateMember(ctx context.Context, m Member) error {
	if m.State == 0 && m.RevokedAtMs != nil {
		return fmt.Errorf("%w: active member has revoked_at_ms", ErrInvalidMember)
	}
	if err := validateMember(m); err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: begin member insert: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var one int
	err = tx.QueryRowContext(ctx, "SELECT 1 FROM members WHERE device_id = ?", m.DeviceID).Scan(&one)
	if err == nil {
		return ErrAlreadyExists
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("store: check member: %w", err)
	}
	var revokedAt any
	if m.RevokedAtMs != nil {
		revokedAt = *m.RevokedAtMs
	}
	var revokedBy any
	if len(m.RevokedBy) > 0 {
		revokedBy = m.RevokedBy
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO members(device_id,group_id,name,platform,id_pub,x_pub,capabilities,
		 joined_at_ms,last_seen_ms,state,revoked_at_ms,revoked_by)
		 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
		m.DeviceID, m.GroupID, m.Name, m.Platform, m.IDPub, m.XPub, m.Capabilities,
		m.JoinedAtMs, nullableInt64(m.LastSeenMs), m.State, revokedAt, revokedBy); err != nil {
		return fmt.Errorf("store: insert member: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("store: commit member insert: %w", err)
	}
	return nil
}

// DeleteMember removes a member row outright. It exists for the temporary
// bootstrap trust anchor used to admit the first real device; ordinary
// revocation must use RevokeMember so the audit/tombstone row is retained.
func (s *Store) DeleteMember(ctx context.Context, deviceID []byte) error {
	if len(deviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: device_id is %d bytes", ErrInvalidMember, len(deviceID))
	}
	res, err := s.db.ExecContext(ctx, "DELETE FROM members WHERE device_id = ?", deviceID)
	if err != nil {
		return fmt.Errorf("store: delete member: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotMember
	}
	return nil
}

// GetMember returns an active, revoked or otherwise present member by id.
func (s *Store) GetMember(ctx context.Context, deviceID []byte) (Member, error) {
	if len(deviceID) != ids.DeviceIDSize {
		return Member{}, fmt.Errorf("%w: device_id is %d bytes", ErrInvalidMember, len(deviceID))
	}
	m, err := scanMember(s.db.QueryRowContext(ctx,
		"SELECT "+memberColumns+" FROM members WHERE device_id = ?", deviceID))
	if errors.Is(err, sql.ErrNoRows) {
		return Member{}, ErrNotMember
	}
	if err != nil {
		return Member{}, fmt.Errorf("store: get member: %w", err)
	}
	return m, nil
}

// ListMembers returns all members in deterministic device-id order. Revoked
// rows are included only when includeRevoked is true.
func (s *Store) ListMembers(ctx context.Context, includeRevoked bool) ([]Member, error) {
	query := "SELECT " + memberColumns + " FROM members"
	if !includeRevoked {
		query += " WHERE state = 0"
	}
	query += " ORDER BY device_id"
	rows, err := s.db.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("store: list members: %w", err)
	}
	defer rows.Close()
	out := make([]Member, 0)
	for rows.Next() {
		m, err := scanMember(rows)
		if err != nil {
			return nil, fmt.Errorf("store: scan member: %w", err)
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list members: %w", err)
	}
	return out, nil
}

// LookupActiveMemberKey is the PeerLookup-shaped helper for handshakes: it
// returns an active member's Ed25519 public key and distinguishes unknown
// (ErrNotMember) from revoked (ErrMemberRevoked).
func (s *Store) LookupActiveMemberKey(ctx context.Context, deviceID []byte) ([]byte, error) {
	m, err := s.GetMember(ctx, deviceID)
	if err != nil {
		return nil, err
	}
	if !m.Active() {
		return nil, ErrMemberRevoked
	}
	return append([]byte(nil), m.IDPub...), nil
}

// TouchMember updates last_seen_ms for an active member. Revoked members do
// not become online again through a heartbeat.
func (s *Store) TouchMember(ctx context.Context, deviceID []byte, nowMs int64) error {
	if len(deviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: device_id is %d bytes", ErrInvalidMember, len(deviceID))
	}
	res, err := s.db.ExecContext(ctx,
		"UPDATE members SET last_seen_ms = ? WHERE device_id = ? AND state = 0", nowMs, deviceID)
	if err != nil {
		return fmt.Errorf("store: touch member: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("store: touch member rows: %w", err)
	}
	if n == 0 {
		return s.memberStateError(ctx, deviceID)
	}
	return nil
}

// ValidateDisplayName applies the shared device-name rules: trimmed, 1..120
// runes and no control characters. It returns the trimmed name.
func ValidateDisplayName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", fmt.Errorf("%w: empty display name", ErrInvalidMember)
	}
	if utf8.RuneCountInString(name) > 120 {
		return "", fmt.Errorf("%w: display name exceeds 120 characters", ErrInvalidMember)
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return "", fmt.Errorf("%w: display name contains control characters", ErrInvalidMember)
		}
	}
	return name, nil
}

// UpdateMemberProfile stores a member's self-reported display metadata. It
// only changes name/platform/capabilities: keys, admitted time and revocation
// state are immutable here, and revoked members cannot update themselves.
func (s *Store) UpdateMemberProfile(ctx context.Context, deviceID []byte, name string, platform uint8, capabilities uint64) error {
	if len(deviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: device_id is %d bytes", ErrInvalidMember, len(deviceID))
	}
	name, err := ValidateDisplayName(name)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx,
		"UPDATE members SET name = ?, platform = ?, capabilities = ? WHERE device_id = ? AND state = 0",
		name, platform, capabilities, deviceID)
	if err != nil {
		return fmt.Errorf("store: update member profile: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("store: update member profile rows: %w", err)
	}
	if n == 0 {
		return s.memberStateError(ctx, deviceID)
	}
	return nil
}

// RevokeMember marks a device revoked. It is idempotent and preserves the
// first revocation timestamp and actor on repeated calls. Unknown ids return
// ErrNotMember.
func (s *Store) RevokeMember(ctx context.Context, deviceID []byte, nowMs int64, revokedBy []byte) error {
	if len(deviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: device_id is %d bytes", ErrInvalidMember, len(deviceID))
	}
	if len(revokedBy) != 0 && len(revokedBy) != ids.DeviceIDSize {
		return fmt.Errorf("%w: revoked_by is %d bytes", ErrInvalidMember, len(revokedBy))
	}
	var actor any
	if len(revokedBy) > 0 {
		actor = revokedBy
	}
	res, err := s.db.ExecContext(ctx,
		`UPDATE members
		    SET state = 1,
		        revoked_at_ms = COALESCE(revoked_at_ms, ?),
		        revoked_by = COALESCE(revoked_by, ?)
		  WHERE device_id = ? AND state = 0`, nowMs, actor, deviceID)
	if err != nil {
		return fmt.Errorf("store: revoke member: %w", err)
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		return nil
	}
	m, err := s.GetMember(ctx, deviceID)
	if err != nil {
		return err
	}
	if m.State == 1 {
		return nil
	}
	return s.memberStateError(ctx, deviceID)
}

// ReactivateMember re-admits a previously revoked member after a fresh,
// invitation-authorized pairing. The device id, group and public keys must
// match the revoked row; profile fields and the join timestamp are refreshed.
// An already-active member is a no-op with the same identity check.
func (s *Store) ReactivateMember(ctx context.Context, m Member) error {
	if m.State != 0 {
		return fmt.Errorf("%w: reactivated member must be active", ErrInvalidMember)
	}
	if err := validateMember(m); err != nil {
		return err
	}
	if m.RevokedAtMs != nil || len(m.RevokedBy) > 0 {
		return fmt.Errorf("%w: active member has revocation fields", ErrInvalidMember)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: begin member reactivate: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var groupID, idPub, xPub []byte
	var state int
	err = tx.QueryRowContext(ctx,
		`SELECT group_id, id_pub, x_pub, state FROM members WHERE device_id = ?`, m.DeviceID).
		Scan(&groupID, &idPub, &xPub, &state)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotMember
	}
	if err != nil {
		return fmt.Errorf("store: read member for reactivation: %w", err)
	}
	if !bytes.Equal(groupID, m.GroupID) || !bytes.Equal(idPub, m.IDPub) || !bytes.Equal(xPub, m.XPub) {
		return fmt.Errorf("%w: revoked member keys or group differ", ErrInvalidMember)
	}
	if state == 0 {
		return nil
	}
	if state != 1 {
		return fmt.Errorf("%w: state is %d", ErrInvalidMember, state)
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE members
		    SET state = 0, revoked_at_ms = NULL, revoked_by = NULL,
		        name = ?, platform = ?, capabilities = ?, joined_at_ms = ?, last_seen_ms = NULL
		  WHERE device_id = ? AND state = 1`,
		m.Name, m.Platform, m.Capabilities, m.JoinedAtMs, m.DeviceID); err != nil {
		return fmt.Errorf("store: reactivate member: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("store: commit member reactivate: %w", err)
	}
	return nil
}

func (s *Store) memberStateError(ctx context.Context, deviceID []byte) error {
	m, err := s.GetMember(ctx, deviceID)
	if err != nil {
		return err
	}
	if !m.Active() {
		return ErrMemberRevoked
	}
	return nil
}

func nullableInt64(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

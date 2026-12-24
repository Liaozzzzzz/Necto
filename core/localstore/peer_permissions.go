package localstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// PeerPermissions is the local and last-known remote consent for one peer.
// Local masks are authoritative on this device. Remote masks are advisory
// snapshots signed by the peer and may lag behind while it is offline.
type PeerPermissions struct {
	PeerID         []byte
	SendMask       protocol.ContentMask
	RecvMask       protocol.ContentMask
	RemoteSendMask protocol.ContentMask
	RemoteRecvMask protocol.ContentMask
	Revision       uint64
	RemoteRevision uint64
	UpdatedAtMs    int64
}

func DefaultPeerPermissions(peerID []byte) PeerPermissions {
	return PeerPermissions{
		PeerID:         append([]byte(nil), peerID...),
		SendMask:       protocol.ContentMaskAll,
		RecvMask:       protocol.ContentMaskAll,
		RemoteSendMask: protocol.ContentMaskAll,
		RemoteRecvMask: protocol.ContentMaskAll,
	}
}

func (p PeerPermissions) Validate() error {
	if len(p.PeerID) != ids.DeviceIDSize {
		return fmt.Errorf("localstore: permission peer_id is %d bytes", len(p.PeerID))
	}
	if p.SendMask&^protocol.ContentMaskAll != 0 || p.RecvMask&^protocol.ContentMaskAll != 0 ||
		p.RemoteSendMask&^protocol.ContentMaskAll != 0 || p.RemoteRecvMask&^protocol.ContentMaskAll != 0 {
		return errors.New("localstore: permission mask contains unknown content categories")
	}
	return nil
}

// GetPeerPermissions returns the stored masks or the all-allowed default when
// the peer has not changed any permission yet.
func (s *Store) GetPeerPermissions(ctx context.Context, peerID []byte) (PeerPermissions, error) {
	if len(peerID) != ids.DeviceIDSize {
		return PeerPermissions{}, fmt.Errorf("localstore: permission peer_id is %d bytes", len(peerID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var p PeerPermissions
	var sendMask, recvMask, remoteSend, remoteRecv int
	err := s.db.QueryRowContext(ctx, `
		SELECT peer_id, send_mask, recv_mask, remote_send_mask, remote_recv_mask,
		       revision, remote_revision, updated_at_ms
		  FROM peer_permissions WHERE peer_id = ?`, peerID).
		Scan(&p.PeerID, &sendMask, &recvMask, &remoteSend, &remoteRecv,
			&p.Revision, &p.RemoteRevision, &p.UpdatedAtMs)
	if errors.Is(err, sql.ErrNoRows) {
		return DefaultPeerPermissions(peerID), nil
	}
	if err != nil {
		return PeerPermissions{}, fmt.Errorf("localstore: get peer permissions: %w", err)
	}
	p.SendMask, p.RecvMask = protocol.ContentMask(sendMask), protocol.ContentMask(recvMask)
	p.RemoteSendMask, p.RemoteRecvMask = protocol.ContentMask(remoteSend), protocol.ContentMask(remoteRecv)
	return p, nil
}

// SetLocalPeerPermissions updates this device's send/receive consent and bumps
// the local revision so policy snapshots can be ordered by receivers.
func (s *Store) SetLocalPeerPermissions(ctx context.Context, peerID []byte, sendMask, recvMask protocol.ContentMask, nowMs int64) (PeerPermissions, error) {
	if len(peerID) != ids.DeviceIDSize {
		return PeerPermissions{}, fmt.Errorf("localstore: permission peer_id is %d bytes", len(peerID))
	}
	if sendMask&^protocol.ContentMaskAll != 0 || recvMask&^protocol.ContentMaskAll != 0 {
		return PeerPermissions{}, errors.New("localstore: permission mask contains unknown content categories")
	}
	if nowMs <= 0 {
		return PeerPermissions{}, errors.New("localstore: permission timestamp must be positive")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PeerPermissions{}, fmt.Errorf("localstore: begin permission update: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	p := DefaultPeerPermissions(peerID)
	remoteSend, remoteRecv := int(protocol.ContentMaskAll), int(protocol.ContentMaskAll)
	err = tx.QueryRowContext(ctx, `
		SELECT COALESCE(revision, 0), COALESCE(remote_revision, 0),
		       COALESCE(remote_send_mask, 127), COALESCE(remote_recv_mask, 127)
		  FROM peer_permissions WHERE peer_id = ?`, peerID).
		Scan(&p.Revision, &p.RemoteRevision, &remoteSend, &remoteRecv)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return PeerPermissions{}, fmt.Errorf("localstore: read permission revision: %w", err)
	}
	p.RemoteSendMask, p.RemoteRecvMask = protocol.ContentMask(remoteSend), protocol.ContentMask(remoteRecv)
	p.SendMask, p.RecvMask = sendMask, recvMask
	p.Revision++
	p.UpdatedAtMs = nowMs
	next := p.Revision
	_, err = tx.ExecContext(ctx, `
		INSERT INTO peer_permissions(peer_id, send_mask, recv_mask, revision, updated_at_ms)
		VALUES (?,?,?,?,?)
		ON CONFLICT(peer_id) DO UPDATE SET
			send_mask = excluded.send_mask, recv_mask = excluded.recv_mask,
			revision = excluded.revision, updated_at_ms = excluded.updated_at_ms`,
		peerID, uint8(sendMask), uint8(recvMask), next, nowMs)
	if err != nil {
		return PeerPermissions{}, fmt.Errorf("localstore: update peer permissions: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return PeerPermissions{}, fmt.Errorf("localstore: commit peer permissions: %w", err)
	}
	if err := p.Validate(); err != nil {
		return PeerPermissions{}, err
	}
	return p, nil
}

// SetRemotePeerPermissions stores the newest signed snapshot received from a
// peer. Older revision replays are ignored. It returns true when the row
// changed.
func (s *Store) SetRemotePeerPermissions(ctx context.Context, peerID []byte, sendMask, recvMask protocol.ContentMask, revision uint64, nowMs int64) (bool, error) {
	if len(peerID) != ids.DeviceIDSize {
		return false, fmt.Errorf("localstore: permission peer_id is %d bytes", len(peerID))
	}
	if sendMask&^protocol.ContentMaskAll != 0 || recvMask&^protocol.ContentMaskAll != 0 {
		return false, errors.New("localstore: permission mask contains unknown content categories")
	}
	if nowMs <= 0 {
		return false, errors.New("localstore: permission timestamp must be positive")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO peer_permissions(peer_id, remote_send_mask, remote_recv_mask,
		                            remote_revision, updated_at_ms)
		VALUES (?,?,?,?,?)
		ON CONFLICT(peer_id) DO UPDATE SET
			remote_send_mask = excluded.remote_send_mask,
			remote_recv_mask = excluded.remote_recv_mask,
			remote_revision = excluded.remote_revision,
			updated_at_ms = excluded.updated_at_ms
		 WHERE excluded.remote_revision > peer_permissions.remote_revision`,
		peerID, uint8(sendMask), uint8(recvMask), revision, nowMs)
	if err != nil {
		return false, fmt.Errorf("localstore: set remote peer permissions: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// LearnRemoteReceiveDisallow lowers the cached remote receive mask after the
// peer explicitly rejected a category. It is a convergence hint only; the
// receiver remains the authority and its next signed snapshot overwrites it.
func (s *Store) LearnRemoteReceiveDisallow(ctx context.Context, peerID []byte, t protocol.ContentType, nowMs int64) error {
	if t >= protocol.ContentTypeCount {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	mask := uint8(protocol.ContentMaskAll.Without(t))
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO peer_permissions(peer_id, remote_recv_mask, updated_at_ms)
		VALUES (?, ?, ?)
		ON CONFLICT(peer_id) DO UPDATE SET
			remote_recv_mask = peer_permissions.remote_recv_mask & ?,
			updated_at_ms = ?`,
		peerID, mask, nowMs, mask, nowMs)
	if err != nil {
		return fmt.Errorf("localstore: learn remote receive mask: %w", err)
	}
	return nil
}

// ListPeerPermissions returns rows for peers with an explicit policy row. It
// does not create rows for untouched peers.
func (s *Store) ListPeerPermissions(ctx context.Context) ([]PeerPermissions, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.QueryContext(ctx, `
		SELECT peer_id, send_mask, recv_mask, remote_send_mask, remote_recv_mask,
		       revision, remote_revision, updated_at_ms
		  FROM peer_permissions ORDER BY peer_id`)
	if err != nil {
		return nil, fmt.Errorf("localstore: list peer permissions: %w", err)
	}
	defer rows.Close()
	out := make([]PeerPermissions, 0)
	for rows.Next() {
		var p PeerPermissions
		var sendMask, recvMask, remoteSend, remoteRecv int
		if err := rows.Scan(&p.PeerID, &sendMask, &recvMask, &remoteSend, &remoteRecv,
			&p.Revision, &p.RemoteRevision, &p.UpdatedAtMs); err != nil {
			return nil, fmt.Errorf("localstore: scan peer permissions: %w", err)
		}
		p.SendMask, p.RecvMask = protocol.ContentMask(sendMask), protocol.ContentMask(recvMask)
		p.RemoteSendMask, p.RemoteRecvMask = protocol.ContentMask(remoteSend), protocol.ContentMask(remoteRecv)
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read peer permissions: %w", err)
	}
	return out, nil
}

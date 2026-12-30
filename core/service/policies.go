package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"errors"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/peerpolicy"
	"github.com/liaozzzzzz/necto/core/protocol"
)

type connectionStartContextKey struct{}

// withConnectionStart marks the local wall-clock instant at which an
// authenticated connection/session was established. Envelopes sent before
// that instant and delivered afterwards are reconnect backlog for the
// catch-up switch.
func withConnectionStart(ctx context.Context, startMs int64) context.Context {
	return context.WithValue(ctx, connectionStartContextKey{}, startMs)
}

func connectionStartFromContext(ctx context.Context) int64 {
	if ctx == nil {
		return 0
	}
	start, _ := ctx.Value(connectionStartContextKey{}).(int64)
	return start
}

// isBacklog classifies an incoming envelope using the sender-marked queued
// hint. Comparing the sender's wall clock with this device's connection start
// breaks whenever the two clocks differ (a slow sender would have every live
// clip rejected as backlog, a fast sender would slip queued content through).
func (s *Service) isBacklog(backlog bool) bool {
	return backlog && !s.CatchUpEnabled()
}

// shouldMarkBacklog decides at creation time whether this device had no
// known live path to the recipient. It is only a hint for the receiver's
// catch-up policy; delivery still uses the normal paths.
func (s *Service) shouldMarkBacklog(recipient []byte) bool {
	if len(recipient) != 16 {
		return false
	}
	s.mu.Lock()
	connected := s.connected
	online := s.onlinePeers[string(recipient)] || s.directOnlinePeers[string(recipient)]
	s.mu.Unlock()
	if connected && online {
		return false
	}
	// A known LAN address means the desktop's direct worker can still try a
	// live path; that attempt decides delivery, not the catch-up policy.
	if s.lanAvailable != nil && s.lanAvailable([][]byte{recipient}) {
		return false
	}
	return true
}

// SetCatchUpEnabled controls whether content queued while no path to this
// device was available is accepted after reconnecting. With the switch off,
// such content is rejected before a body or file chunk is fetched.
func (s *Service) SetCatchUpEnabled(enabled bool) {
	s.mu.Lock()
	s.catchUpEnabled = enabled
	s.mu.Unlock()
}

// CatchUpEnabled reports the reconnect catch-up preference.
func (s *Service) CatchUpEnabled() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.catchUpEnabled
}

// SetPeerPermissions persists this device's consent for one peer and advertises
// the changed snapshot to that peer. Both masks contain seven content bits.
func (s *Service) SetPeerPermissions(ctx context.Context, peerID []byte, sendMask, recvMask protocol.ContentMask) (localstore.PeerPermissions, error) {
	peer, err := s.store.GetPeer(ctx, peerID)
	if err != nil {
		return localstore.PeerPermissions{}, err
	}
	if peer.State != localstore.PeerActive {
		return localstore.PeerPermissions{}, errors.New("service: cannot change permissions for a removed peer")
	}
	p, err := s.store.SetLocalPeerPermissions(ctx, peerID, sendMask, recvMask, s.now().UnixMilli())
	if err != nil {
		return p, err
	}
	if err := s.reconcilePendingDeliveriesForPeer(ctx, peerID); err != nil {
		s.logger.Debug("reconcile pending deliveries after local permission change failed", "error", err)
	}
	s.announcePolicyToDirectPeers(ctx, peerID)
	// The local rule takes effect immediately. Distribution is best effort and
	// is repeated on every subsequent connection; a stale receiver mask can
	// only cause an unnecessary attempt, never bypass the receiver's check.
	if client := s.currentHubClient(); client != nil {
		if err := s.announcePolicies(ctx, client); err != nil {
			s.logger.Debug("peer policy snapshot queued for reconnect", "error", err)
		}
	}
	if s.onPeersChanged != nil {
		s.onPeersChanged()
	}
	return p, nil
}

// SetPeerPermissionControl changes the per-device send/receive master
// switches. It is an all-or-nothing direction switch: turning a direction on
// selects every category and turning it off clears them all.
func (s *Service) SetPeerPermissionControl(ctx context.Context, peerID []byte, sendEnabled, recvEnabled bool) (localstore.PeerPermissions, error) {
	peer, err := s.store.GetPeer(ctx, peerID)
	if err != nil {
		return localstore.PeerPermissions{}, err
	}
	if peer.State != localstore.PeerActive {
		return localstore.PeerPermissions{}, errors.New("service: cannot change permissions for a removed peer")
	}
	p, err := s.store.SetPeerEnabled(ctx, peerID, sendEnabled, recvEnabled, s.now().UnixMilli())
	if err != nil {
		return p, err
	}
	if err := s.reconcilePendingDeliveriesForPeer(ctx, peerID); err != nil {
		s.logger.Debug("reconcile pending deliveries after permission switch failed", "error", err)
	}
	s.announcePolicyToDirectPeers(ctx, peerID)
	if client := s.currentHubClient(); client != nil {
		if err := s.announcePolicies(ctx, client); err != nil {
			s.logger.Debug("peer policy snapshot queued for reconnect", "error", err)
		}
	}
	if s.onPeersChanged != nil {
		s.onPeersChanged()
	}
	return p, nil
}

// SetGlobalContentPermissions updates the device-wide category defaults and
// resets every peer's category override to those defaults, matching the
// Android app. Per-device direction switches and remote snapshots survive.
func (s *Service) SetGlobalContentPermissions(ctx context.Context, sendMask, recvMask protocol.ContentMask) error {
	if sendMask&^protocol.ContentMaskAll != 0 || recvMask&^protocol.ContentMaskAll != 0 {
		return errors.New("service: permission mask contains unknown content categories")
	}
	if err := s.store.SetPermissionDefaults(ctx, sendMask, recvMask, s.now().UnixMilli()); err != nil {
		return err
	}
	peers, err := s.store.ListPeers(ctx, false)
	if err != nil {
		return err
	}
	seen := make(map[string]struct{}, len(peers))
	for _, peer := range peers {
		if bytes.Equal(peer.DeviceID, s.identity.DeviceID) {
			continue
		}
		key := string(peer.DeviceID)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		if err := s.reconcilePendingDeliveriesForPeer(ctx, peer.DeviceID); err != nil {
			s.logger.Debug("reconcile pending deliveries after global permission change failed", "error", err)
		}
		s.announcePolicyToDirectPeers(ctx, peer.DeviceID)
	}
	if client := s.currentHubClient(); client != nil {
		if err := s.announcePolicies(ctx, client); err != nil {
			s.logger.Debug("global peer policy snapshot queued for reconnect", "error", err)
		}
	}
	if s.onPeersChanged != nil {
		s.onPeersChanged()
	}
	return nil
}

// GetGlobalContentPermissions returns the device-wide category defaults.
func (s *Service) GetGlobalContentPermissions(ctx context.Context) (protocol.ContentMask, protocol.ContentMask, error) {
	return s.store.GetPermissionDefaults(ctx)
}

// GetPeerPermissions returns this device's and the last signed remote masks
// for a peer. Missing rows mean all categories are allowed.
func (s *Service) GetPeerPermissions(ctx context.Context, peerID []byte) (localstore.PeerPermissions, error) {
	return s.store.GetPeerPermissions(ctx, peerID)
}

// ListPeerPermissions returns only explicit permission rows.
func (s *Service) ListPeerPermissions(ctx context.Context) ([]localstore.PeerPermissions, error) {
	return s.store.ListPeerPermissions(ctx)
}

// contentReceiveAllowed reports the receiver-side permission for a category.
func (s *Service) contentReceiveAllowed(ctx context.Context, peerID []byte, t protocol.ContentType) (bool, error) {
	p, err := s.store.GetPeerPermissions(ctx, peerID)
	if err != nil {
		return false, err
	}
	return p.RecvMask.Allows(t), nil
}

// contentSendAllowed is the sender-side preflight. It returns false and a
// stable reason when local consent or the last known remote consent forbids
// the category. The receiver always performs the authoritative check.
func (s *Service) contentSendAllowed(ctx context.Context, peerID []byte, t protocol.ContentType) (bool, string, error) {
	p, err := s.store.GetPeerPermissions(ctx, peerID)
	if err != nil {
		return false, "", err
	}
	if !p.SendMask.Allows(t) {
		return false, protocol.RejectReasonSendDisabled + ":" + t.String(), nil
	}
	if !p.RemoteRecvMask.Allows(t) {
		return false, protocol.ReceiveDisabledReason(t), nil
	}
	return true, "", nil
}

// contentRecipients resolves a requested recipient list (nil/empty means all
// active members except this device) to the members whose local-send and
// last-known remote-receive masks allow the category. The blocked map keeps
// stable reasons so callers can surface why a recipient was skipped.
func (s *Service) contentRecipients(ctx context.Context, t protocol.ContentType, requested [][]byte) ([][]byte, map[string][][]byte, error) {
	if len(requested) == 0 {
		// A pending local group is only an invitation target, not a live
		// device network. Broadcast recipients therefore come exclusively from
		// active groups; the group-unscoped peer table may still hold the
		// invite-only self row and must not seed fan-out.
		groups, err := s.store.ListGroups(ctx, false)
		if err != nil {
			return nil, nil, err
		}
		seenGroups := make(map[string]struct{}, len(groups))
		requested = make([][]byte, 0)
		for _, g := range groups {
			if g.State != localstore.GroupActive {
				continue
			}
			key := string(g.GroupID)
			if _, dup := seenGroups[key]; dup {
				continue
			}
			seenGroups[key] = struct{}{}
			members, err := s.store.ListGroupMembers(ctx, g.GroupID, false)
			if err != nil {
				return nil, nil, err
			}
			for _, peer := range members {
				if peer.State == localstore.PeerActive && !bytes.Equal(peer.DeviceID, s.identity.DeviceID) {
					requested = append(requested, append([]byte(nil), peer.DeviceID...))
				}
			}
		}
		requested = uniqueDeviceIDs(requested)
	}
	allowed := make([][]byte, 0, len(requested))
	blocked := make(map[string][][]byte)
	seen := make(map[string]struct{}, len(requested))
	for _, recipient := range requested {
		key := string(recipient)
		if _, ok := seen[key]; ok || bytes.Equal(recipient, s.identity.DeviceID) {
			continue
		}
		seen[key] = struct{}{}
		ok, reason, err := s.contentSendAllowed(ctx, recipient, t)
		if err != nil {
			return nil, nil, err
		}
		if !ok {
			blocked[reason] = append(blocked[reason], append([]byte(nil), recipient...))
			continue
		}
		allowed = append(allowed, append([]byte(nil), recipient...))
	}
	return allowed, blocked, nil
}

// uniqueDeviceIDs keeps the first occurrence of each device id while
// preserving order. Broadcast recipients can appear in multiple active groups.
func uniqueDeviceIDs(ids [][]byte) [][]byte {
	if len(ids) < 2 {
		return ids
	}
	seen := make(map[string]struct{}, len(ids))
	out := ids[:0]
	for _, id := range ids {
		key := string(id)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, id)
	}
	return out
}

func clipContentType(clip clipboard.ClipPut) protocol.ContentType {
	switch clip.Kind {
	case protocol.KindHTML:
		return protocol.ContentTypeHTML
	case protocol.KindRTF:
		return protocol.ContentTypeRichText
	case protocol.KindImagePNG:
		return protocol.ContentTypeImage
	case protocol.KindFileList, protocol.KindBinary:
		return protocol.ContentTypeFile
	case protocol.KindText:
		if clip.Payload.Inline != nil {
			return protocol.ClassifyText(string(clip.Payload.Inline))
		}
	}
	return protocol.ContentTypeText
}

// announcePolicies sends the local per-peer snapshots over an authenticated
// connection. Each message is an ordinary encrypted envelope; the server only
// stores and routes it like any other envelope.
func (s *Service) announcePolicies(ctx context.Context, client hubClient) error {
	sharedID := s.sharedGroupIDFor()
	if len(sharedID) != 16 {
		return nil
	}
	members, err := s.store.ListGroupMembers(ctx, sharedID, false)
	if err != nil {
		return err
	}
	var firstErr error
	for _, peer := range members {
		if bytes.Equal(peer.DeviceID, s.identity.DeviceID) {
			continue
		}
		if err := s.sendPolicyToClientInGroup(ctx, client, sharedID, peer.DeviceID); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (s *Service) announcePolicyToPeer(ctx context.Context, client hubClient, peerID []byte) error {
	gc := s.groupForPeer(peerID, false, false)
	if gc == nil {
		return nil
	}
	return s.sendPolicyToClientInGroup(ctx, client, gc.ID, peerID)
}

func (s *Service) sendPolicyToClient(ctx context.Context, client hubClient, peerID []byte) error {
	gc := s.groupForPeer(peerID, false, false)
	if gc == nil {
		return nil
	}
	return s.sendPolicyToClientInGroup(ctx, client, gc.ID, peerID)
}

func (s *Service) sendPolicyToClientInGroup(ctx context.Context, client hubClient, groupID, peerID []byte) error {
	gc, ok := s.groupContext(groupID)
	if !ok {
		return nil
	}
	p, err := s.store.GetPeerPermissions(ctx, peerID)
	if err != nil {
		return err
	}
	snap := peerpolicy.Snapshot{
		Version: peerpolicy.Version, Revision: p.Revision,
		SendMask: p.SendMask, RecvMask: p.RecvMask,
	}
	body, err := snap.Encode()
	if err != nil {
		return err
	}
	env, err := s.sealForGroup(gc, groupSealSpec{
		Recipients: [][]byte{append([]byte(nil), peerID...)},
		BodyType:   protocol.MsgPeerPolicy, Body: body,
	})
	if err != nil {
		return err
	}
	payload, err := env.Encode()
	if err != nil {
		return err
	}
	return client.SendEnvelope(payload)
}

func (s *Service) handlePeerPolicyEnvelope(ctx context.Context, client hubClient, env envelope.Envelope, key []byte, peer localstore.Peer) error {
	opened, err := env.Open(key, ed25519.PublicKey(peer.IDPub))
	if err != nil {
		return s.settleUnusable(ctx, client, env.MsgID, "peer policy envelope verification failed")
	}
	snap, err := peerpolicy.Decode(opened.MsgBytes)
	if err != nil {
		return s.settleUnusable(ctx, client, env.MsgID, "peer policy body is invalid")
	}
	changed, err := s.store.SetRemotePeerPermissions(ctx, env.Sender, snap.SendMask, snap.RecvMask, snap.Revision, s.now().UnixMilli())
	if err != nil {
		return err
	}
	if changed && s.onPeersChanged != nil {
		s.onPeersChanged()
	}
	if changed {
		if reconcileErr := s.reconcilePendingDeliveriesForPeer(ctx, env.Sender); reconcileErr != nil {
			s.logger.Debug("reconcile pending deliveries after remote permission change failed", "error", reconcileErr)
		}
	}
	return s.sendDeliveredAck(ctx, client, env.MsgID)
}

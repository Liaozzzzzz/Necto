package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/rotation"
)

var (
	// ErrNotConnected means an operation that needs the hub connection was
	// called while the service was offline.
	ErrNotConnected = errors.New("service: hub is not connected")
	// ErrUnknownMember means a requested revocation target is not an active
	// member in the local peer table.
	ErrUnknownMember = errors.New("service: unknown active member")
	// ErrMembersNotSynced means no full DevList has been applied since the
	// current connection was established, so a rotation could omit a member.
	ErrMembersNotSynced = errors.New("service: member list is not synchronized yet")
)

// RotateOptions controls one epoch rotation. When RevokedDeviceID is non-empty
// the plan excludes that device and the hub revokes it after the transition.
type RotateOptions struct {
	RevokedDeviceID []byte
	Reason          rotation.Reason
}

// Rotate plans and applies epoch+1: it installs/persists the new knot key,
// sends one sealed KeyGrant to every remaining member, then announces
// KeyRotate (and Revoke when a member is removed) to the hub. The local epoch
// advances only after the plan key is installed. On a send error the new key
// is already local and the hub transition may be partially announced; the
// caller can retry only by revising the cluster state deliberately.
func (s *Service) Rotate(ctx context.Context, opts RotateOptions) (uint32, error) {
	if len(opts.RevokedDeviceID) != 0 && len(opts.RevokedDeviceID) != 16 {
		return 0, fmt.Errorf("%w: revoked device_id is %d bytes", ErrInvalidConfig, len(opts.RevokedDeviceID))
	}
	s.mu.Lock()
	client := s.client
	previous := s.epoch
	synced := s.membersSynced
	s.mu.Unlock()
	if client == nil {
		return previous, ErrNotConnected
	}
	if !synced {
		return previous, ErrMembersNotSynced
	}
	peers, err := s.store.ListPeers(ctx, false)
	if err != nil {
		return previous, err
	}
	recipients := make([]keygrant.Recipient, 0, len(peers))
	for _, peer := range peers {
		if bytesEqual(peer.DeviceID, s.identity.DeviceID) {
			continue
		}
		if len(opts.RevokedDeviceID) != 0 && bytesEqual(peer.DeviceID, opts.RevokedDeviceID) {
			continue
		}
		if len(peer.XPub) != 32 {
			return previous, fmt.Errorf("%w: peer %x has malformed X25519 key", ErrInvalidConfig, peer.DeviceID)
		}
		recipients = append(recipients, keygrant.Recipient{
			DeviceID: append([]byte(nil), peer.DeviceID...), XPub: append([]byte(nil), peer.XPub...),
		})
	}
	if len(opts.RevokedDeviceID) != 0 && !bytesEqual(opts.RevokedDeviceID, s.identity.DeviceID) {
		peer, err := s.store.GetPeer(ctx, opts.RevokedDeviceID)
		if err != nil || peer.State != localstore.PeerActive {
			return previous, ErrUnknownMember
		}
	}
	nowMs := s.now().UnixMilli()
	plan, err := rotation.PlanRotation(s.random, rotation.PlanRequest{
		KnotID: s.hub.KnotID, PreviousEpoch: previous,
		Recipients: recipients, Reason: opts.Reason, IssuedAtMs: nowMs,
		RevokedDeviceID: opts.RevokedDeviceID,
	})
	if err != nil {
		return previous, err
	}
	defer plan.Wipe()
	entry := keygrant.KeyEntry{Epoch: plan.Epoch, Key: plan.Key}
	if s.keyStore != nil {
		if err := s.keyStore.StoreKnotKeys(ctx, s.hub.KnotID, []keygrant.KeyEntry{entry}); err != nil {
			return previous, fmt.Errorf("service: persist rotated key: %w", err)
		}
	}
	if installer, ok := s.keys.(keyInstaller); ok {
		if err := installer.InstallKnotKeys([]keygrant.KeyEntry{entry}); err != nil {
			return previous, err
		}
	}
	// Installed locally before any network operation: after a partial send the
	// device must keep the new key for grants/announcements that did arrive.
	s.mu.Lock()
	if plan.Epoch > s.epoch {
		s.epoch = plan.Epoch
	}
	s.mu.Unlock()
	s.pruneExpiredEpochKeys(ctx)

	for i, g := range plan.Grants {
		body, err := g.Encode()
		if err != nil {
			return plan.Epoch, err
		}
		if err := client.SendMessage(frame.Message{Kind: frame.SealedKeyGrant, Payload: body}); err != nil {
			return plan.Epoch, fmt.Errorf("service: send rotation grant %d: %w", i, err)
		}
	}
	if err := client.SendControl(protocol.MsgKeyRotate, map[uint8]any{
		1: append([]byte(nil), plan.Rotate.KnotID...), 2: plan.Rotate.Epoch,
		3: plan.Rotate.PreviousEpoch, 4: plan.Rotate.IssuedAtMs, 5: uint8(plan.Rotate.Reason),
	}); err != nil {
		return plan.Epoch, fmt.Errorf("service: announce KeyRotate: %w", err)
	}
	if plan.Revoke != nil {
		if err := client.SendControl(protocol.MsgRevoke, map[uint8]any{
			1: append([]byte(nil), plan.Revoke.KnotID...), 2: append([]byte(nil), plan.Revoke.DeviceID...),
			3: plan.Revoke.Epoch, 4: plan.Revoke.PreviousEpoch, 5: plan.Revoke.IssuedAtMs,
			6: uint8(plan.Revoke.Reason),
		}); err != nil {
			return plan.Epoch, fmt.Errorf("service: announce Revoke: %w", err)
		}
		if err := s.store.RevokePeer(ctx, plan.Revoke.DeviceID, nowMs); err != nil && !errors.Is(err, localstore.ErrNotFound) {
			return plan.Epoch, fmt.Errorf("service: revoke local peer: %w", err)
		}
	}
	return plan.Epoch, nil
}

// autoRotateEligiblePlatform reports whether this implementation participates
// in automatic rotation. Android's core-ts runtime and the browser web member
// do not run this scheduler, so they are excluded from leader election.
func autoRotateEligiblePlatform(platform uint8) bool {
	switch platform {
	case uint8(protocol.PlatformWindows), uint8(protocol.PlatformMacOS), uint8(protocol.PlatformLinux):
		return true
	default:
		return false
	}
}

// autoRotateLeader reports whether this device is the lowest-id eligible
// member. Every member sees the same active peer list from DevList, so only
// one Go desktop/CLI device initiates the scheduled rotation.
func autoRotateLeader(selfID []byte, selfPlatform uint8, peers []localstore.Peer) bool {
	if !autoRotateEligiblePlatform(selfPlatform) {
		return false
	}
	leader := selfID
	for _, peer := range peers {
		if !autoRotateEligiblePlatform(peer.Platform) {
			continue
		}
		if bytes.Compare(peer.DeviceID, leader) < 0 {
			leader = peer.DeviceID
		}
	}
	return bytes.Equal(leader, selfID)
}

// tryScheduledRotation checks whether the current epoch key is older than the
// configured rotation interval and, when this device is the elected leader,
// triggers Rotate with ReasonScheduled. Failures are logged and retried on the
// next DevList or periodic tick.
func (s *Service) tryScheduledRotation(ctx context.Context) {
	if s.rotateIntervalDays <= 0 || s.keyStore == nil {
		return
	}
	if !s.autoRotateMu.TryLock() {
		return
	}
	defer s.autoRotateMu.Unlock()
	s.mu.Lock()
	current, connected, synced := s.epoch, s.connected, s.membersSynced
	s.mu.Unlock()
	if current == 0 || !connected || !synced || !autoRotateEligiblePlatform(s.platform) {
		return
	}
	peers, err := s.store.ListPeers(ctx, false)
	if err != nil {
		s.logger.Warn("scheduled rotation: list peers failed", "error", err)
		return
	}
	if !autoRotateLeader(s.identity.DeviceID, s.platform, peers) {
		return
	}
	storedAt, ok, err := s.keyStore.KnotKeyStoredAt(ctx, s.hub.KnotID, current)
	if err != nil {
		s.logger.Warn("scheduled rotation: read key age failed", "error", err)
		return
	}
	if !ok {
		return
	}
	interval := time.Duration(s.rotateIntervalDays) * 24 * time.Hour
	if s.now().Sub(time.UnixMilli(storedAt)) < interval {
		return
	}
	s.logger.Info("scheduled key rotation is due", "epoch", current, "stored_at_ms", storedAt)
	if _, err := s.Rotate(ctx, RotateOptions{Reason: rotation.ReasonScheduled}); err != nil {
		s.logger.Debug("scheduled key rotation failed", "error", err)
	}
}

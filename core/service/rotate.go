package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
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

// Rotate plans and applies epoch+1: it installs/persists the new group key,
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
	peers, err := s.store.ListGroupMembers(ctx, s.hub.GroupID, false)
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
		peer, err := s.store.GetMember(ctx, s.hub.GroupID, opts.RevokedDeviceID)
		if err != nil || peer.State != localstore.PeerActive {
			return previous, ErrUnknownMember
		}
	}
	nowMs := s.now().UnixMilli()
	plan, err := rotation.PlanRotation(s.random, rotation.PlanRequest{
		GroupID: s.hub.GroupID, PreviousEpoch: previous,
		Recipients: recipients, Reason: opts.Reason, IssuedAtMs: nowMs,
		RevokedDeviceID: opts.RevokedDeviceID,
	})
	if err != nil {
		return previous, err
	}
	defer plan.Wipe()
	entry := keygrant.KeyEntry{Epoch: plan.Epoch, Key: plan.Key}
	if s.keyStore != nil {
		if err := s.keyStore.StoreGroupKeys(ctx, s.hub.GroupID, []keygrant.KeyEntry{entry}); err != nil {
			return previous, fmt.Errorf("service: persist rotated key: %w", err)
		}
	}
	if installer, ok := s.keys.(keyInstaller); ok {
		if err := installer.InstallGroupKeys(s.hub.GroupID, []keygrant.KeyEntry{entry}); err != nil {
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

	outgoing := make([]localstore.OutgoingKeyGrant, 0, len(plan.Grants))
	expiresAtMs := nowMs + keyGrantRetryTTLMs
	for i, g := range plan.Grants {
		body, err := g.Encode()
		if err != nil {
			return plan.Epoch, err
		}
		grantID, err := g.ID()
		if err != nil {
			return plan.Epoch, err
		}
		row := localstore.OutgoingKeyGrant{
			GrantID: grantID, GroupID: append([]byte(nil), g.GroupID...), Epoch: g.Epoch,
			GrantTo: append([]byte(nil), g.GrantTo...), Body: body,
			State: localstore.OutgoingKeyGrantPending, NextTryMs: nowMs,
			CreatedAtMs: nowMs, ExpiresAtMs: expiresAtMs,
		}
		if err := s.store.SaveOutgoingKeyGrant(ctx, row); err != nil {
			return plan.Epoch, fmt.Errorf("service: persist rotation grant %d: %w", i, err)
		}
		outgoing = append(outgoing, row)
	}
	for i, row := range outgoing {
		sendErr := client.SendMessage(frame.Message{Kind: frame.SealedKeyGrant, Payload: row.Body})
		nextTry := s.now().Add(keyGrantRetryDelay(s.keyGrantRetry, 1)).UnixMilli()
		errText := ""
		if sendErr != nil {
			nextTry = s.now().Add(s.retryMin).UnixMilli()
			errText = sendErr.Error()
		}
		if _, recErr := s.store.RecordOutgoingKeyGrantAttempt(ctx, row.GrantID, nextTry, errText); recErr != nil {
			s.logger.Warn("record outgoing keygrant attempt failed", "error", recErr)
		}
		if sendErr != nil {
			return plan.Epoch, fmt.Errorf("service: send rotation grant %d: %w", i, sendErr)
		}
	}
	if err := client.SendControl(protocol.MsgKeyRotate, map[uint8]any{
		1: append([]byte(nil), plan.Rotate.GroupID...), 2: plan.Rotate.Epoch,
		3: plan.Rotate.PreviousEpoch, 4: plan.Rotate.IssuedAtMs, 5: uint8(plan.Rotate.Reason),
	}); err != nil {
		return plan.Epoch, fmt.Errorf("service: announce KeyRotate: %w", err)
	}
	if plan.Revoke != nil {
		if err := client.SendControl(protocol.MsgRevoke, map[uint8]any{
			1: append([]byte(nil), plan.Revoke.GroupID...), 2: append([]byte(nil), plan.Revoke.DeviceID...),
			3: plan.Revoke.Epoch, 4: plan.Revoke.PreviousEpoch, 5: plan.Revoke.IssuedAtMs,
			6: uint8(plan.Revoke.Reason),
		}); err != nil {
			return plan.Epoch, fmt.Errorf("service: announce Revoke: %w", err)
		}
		if err := s.store.SetMemberState(ctx, s.hub.GroupID, plan.Revoke.DeviceID, localstore.PeerRevoked, nowMs); err != nil && !errors.Is(err, localstore.ErrNotFound) {
			return plan.Epoch, fmt.Errorf("service: revoke local peer: %w", err)
		}
		// The server broadcasts a DevList with the new epoch after applying
		// Revoke. Do not report the removal as complete before that
		// confirmation: a lost control frame must not look like success.
		//
		// The exception is leaving the shared group ourselves: the server
		// evicts this connection as part of applying the Revoke, so no
		// post-revoke DevList can reach us. LeaveSharedGroup removes the local
		// group right after this returns; a lost frame is then handled like any
		// other failed leave (retry by the caller before switching groups).
		if !bytesEqual(plan.Revoke.DeviceID, s.identity.DeviceID) {
			if !s.waitForHubEpoch(ctx, plan.Epoch) {
				if err := ctx.Err(); err != nil {
					return plan.Epoch, fmt.Errorf("service: waiting for server confirmation of removal: %w", err)
				}
				return plan.Epoch, errors.New("service: waiting for server confirmation of removal timed out")
			}
		}
	}
	return plan.Epoch, nil
}

// LeaveSharedGroup removes this device from its shared group: rotate to a new
// epoch for the remaining members, announce KeyRotate + Revoke naming self,
// and finally forget the shared group and its keys locally. Local-pair groups
// are untouched. This is the only supported way to change shared groups.
func (s *Service) LeaveSharedGroup(ctx context.Context) (uint32, error) {
	g, ok, err := s.store.SharedGroup(ctx, false)
	if err != nil {
		return 0, err
	}
	if !ok {
		return 0, errors.New("service: no shared group to leave")
	}
	s.mu.Lock()
	connected := s.client != nil
	synced := s.membersSynced
	s.mu.Unlock()
	if !connected {
		return 0, ErrNotConnected
	}
	if !synced {
		return 0, ErrMembersNotSynced
	}
	epoch, err := s.Rotate(ctx, RotateOptions{
		RevokedDeviceID: append([]byte(nil), s.identity.DeviceID...),
		Reason:          rotation.ReasonDeviceRemoved,
	})
	if err != nil {
		return epoch, err
	}
	if s.keyStore != nil {
		if _, err := s.keyStore.DeleteGroupKeys(ctx, g.GroupID); err != nil {
			return epoch, fmt.Errorf("service: delete left shared group keys: %w", err)
		}
	}
	if remover, ok := s.keys.(interface{ DeleteGroup([]byte) }); ok {
		remover.DeleteGroup(g.GroupID)
	}
	if err := s.store.DeleteGroup(ctx, g.GroupID); err != nil {
		return epoch, fmt.Errorf("service: delete left shared group: %w", err)
	}
	if err := s.refreshGroups(ctx); err != nil {
		return epoch, err
	}
	return epoch, nil
}

// keyGrantRetryTTLMs bounds how long a sender keeps retrying a KeyGrant whose
// recipient never acknowledges. It matches the hub's default KeyGrant queue
// retention, so a grant is not retried after the hub has already dropped it.
const keyGrantRetryTTLMs int64 = 30 * 24 * 60 * 60 * 1000

// handleKeyAck consumes a KeyAck receipt sent by the hub for a grant this
// device issued. The hub only forwards receipts for grants already accepted
// from the named recipient, and the local ledger also checks the epoch and
// grant id, so an unrelated/stale ack cannot clear a pending row.
func (s *Service) handleKeyAck(ctx context.Context, c frame.Control) error {
	epoch, err := codec.GetUint32(c.Msg, 1)
	if err != nil {
		s.logger.Debug("ignore malformed KeyAck epoch", "error", err)
		return nil
	}
	grantID, err := codec.GetBytes(c.Msg, 2)
	if err != nil {
		s.logger.Debug("ignore malformed KeyAck grant_id", "error", err)
		return nil
	}
	ack := keygrant.KeyAck{Epoch: epoch, GrantID: grantID}
	if err := ack.Validate(); err != nil {
		s.logger.Debug("ignore malformed KeyAck", "error", err)
		return nil
	}
	changed, err := s.store.AckOutgoingKeyGrant(ctx, ack.GrantID, ack.Epoch, s.now().UnixMilli())
	if err != nil {
		return err
	}
	if changed {
		s.logger.Debug("outgoing keygrant acknowledged", "epoch", ack.Epoch, "grant_id", fmt.Sprintf("%x", ack.GrantID))
	}
	return nil
}

// retryPendingKeyGrants resends pending grant bodies. A forced sweep runs
// immediately after connecting; scheduled sweeps only send rows whose backoff
// is due. Retrying the identical body is idempotent at the hub and causes a
// lost KeyAck receipt to be re-armed and replayed to this device.
func (s *Service) retryPendingKeyGrants(ctx context.Context, force bool) {
	s.keyGrantRetryMu.Lock()
	defer s.keyGrantRetryMu.Unlock()
	s.mu.Lock()
	client, connected := s.client, s.connected
	s.mu.Unlock()
	if client == nil || !connected {
		return
	}
	nowMs := s.now().UnixMilli()
	if _, err := s.store.ExpireOutgoingKeyGrants(ctx, nowMs); err != nil {
		s.logger.Warn("expire outgoing keygrants failed", "error", err)
		return
	}
	var (
		items []localstore.OutgoingKeyGrant
		err   error
	)
	if force {
		items, err = s.store.ListPendingOutgoingKeyGrants(ctx, nowMs, 64)
	} else {
		items, err = s.store.ListDueOutgoingKeyGrants(ctx, nowMs, 64)
	}
	if err != nil {
		s.logger.Warn("list outgoing keygrants failed", "error", err)
		return
	}
	for _, item := range items {
		if err := ctx.Err(); err != nil {
			return
		}
		sendErr := client.SendMessage(frame.Message{Kind: frame.SealedKeyGrant, Payload: item.Body})
		nextTry := s.now().Add(keyGrantRetryDelay(s.keyGrantRetry, item.Attempts+1)).UnixMilli()
		errText := ""
		if sendErr != nil {
			nextTry = s.now().Add(s.retryMin).UnixMilli()
			errText = sendErr.Error()
		}
		if _, recErr := s.store.RecordOutgoingKeyGrantAttempt(ctx, item.GrantID, nextTry, errText); recErr != nil {
			s.logger.Warn("record outgoing keygrant retry failed", "error", recErr)
		}
		if sendErr != nil {
			s.logger.Debug("retry outgoing keygrant failed", "error", sendErr)
			return
		}
	}
}

// keyGrantRetryDelay grows the retry interval exponentially from base up to
// one hour. The TTL still bounds the total retry window for an unreachable
// recipient, while an occasional lost KeyAck is usually recovered quickly.
func keyGrantRetryDelay(base time.Duration, attempt int) time.Duration {
	if base <= 0 {
		base = 30 * time.Second
	}
	if attempt < 1 {
		attempt = 1
	}
	delay := base
	for i := 1; i < attempt; i++ {
		if delay >= time.Hour/2 {
			return time.Hour
		}
		delay *= 2
	}
	if delay > time.Hour {
		return time.Hour
	}
	return delay
}

// KeyGrantDeliveries returns this device's sender-side KeyGrant ledger for
// one epoch. A zero epoch selects the current epoch.
func (s *Service) KeyGrantDeliveries(ctx context.Context, epoch uint32) ([]localstore.OutgoingKeyGrant, error) {
	if epoch == 0 {
		s.mu.Lock()
		epoch = s.epoch
		s.mu.Unlock()
	}
	return s.store.ListOutgoingKeyGrants(ctx, epoch, 200)
}

// KeyGrantDeliverySummary returns pending/acked/expired counts for one epoch.
func (s *Service) KeyGrantDeliverySummary(ctx context.Context, epoch uint32) (localstore.OutgoingKeyGrantSummary, error) {
	if epoch == 0 {
		s.mu.Lock()
		epoch = s.epoch
		s.mu.Unlock()
	}
	return s.store.OutgoingKeyGrantSummaryForEpoch(ctx, epoch)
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
	// Only the shared group's members take part in rotation leadership. A
	// pending local group may still carry an invite-only self row and must
	// never affect shared-group key rotation.
	peers, err := s.store.ListGroupMembers(ctx, s.hub.GroupID, false)
	if err != nil {
		s.logger.Warn("scheduled rotation: list peers failed", "error", err)
		return
	}
	if !autoRotateLeader(s.identity.DeviceID, s.platform, peers) {
		return
	}
	storedAt, ok, err := s.keyStore.GroupKeyStoredAt(ctx, s.hub.GroupID, current)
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

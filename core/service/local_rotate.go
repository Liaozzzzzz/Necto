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

// RotateLocal revokes one member of a server-less LAN group. Without a hub
// there is no coordinator: the operation only proceeds when every remaining
// member has a currently authenticated direct session, so all of them can
// receive the next epoch key. Otherwise it fails before changing the key.
func (s *Service) RotateLocal(ctx context.Context, opts RotateOptions) (uint32, error) {
	if len(opts.RevokedDeviceID) != 16 {
		return 0, fmt.Errorf("%w: revoked device_id is %d bytes", ErrInvalidConfig, len(opts.RevokedDeviceID))
	}
	if bytes.Equal(opts.RevokedDeviceID, s.identity.DeviceID) {
		return 0, errors.New("service: cannot revoke self")
	}
	s.mu.Lock()
	previous := s.epoch
	s.mu.Unlock()
	peers, err := s.store.ListPeers(ctx, false)
	if err != nil {
		return previous, err
	}
	target := false
	recipients := make([]keygrant.Recipient, 0, len(peers))
	remaining := make([][]byte, 0, len(peers))
	for _, peer := range peers {
		if bytesEqual(peer.DeviceID, s.identity.DeviceID) {
			continue
		}
		if bytesEqual(peer.DeviceID, opts.RevokedDeviceID) {
			target = true
			continue
		}
		if len(peer.XPub) != 32 {
			return previous, fmt.Errorf("%w: peer %x has malformed X25519 key", ErrInvalidConfig, peer.DeviceID)
		}
		recipients = append(recipients, keygrant.Recipient{
			DeviceID: append([]byte(nil), peer.DeviceID...),
			XPub:     append([]byte(nil), peer.XPub...),
		})
		remaining = append(remaining, append([]byte(nil), peer.DeviceID...))
	}
	if !target {
		return previous, ErrUnknownMember
	}
	clients := make(map[string][]hubClient, len(remaining))
	for _, peerID := range remaining {
		connected := s.directClientsFor(peerID)
		if len(connected) == 0 {
			return previous, fmt.Errorf("%w: peer %x has no live direct session; await all remaining members before removing",
				ErrNotConnected, peerID)
		}
		clients[string(peerID)] = connected
	}
	targetClients := s.directClientsFor(opts.RevokedDeviceID)

	nowMs := s.now().UnixMilli()
	plan, err := rotation.PlanRotation(s.random, rotation.PlanRequest{
		GroupID: s.hub.GroupID, PreviousEpoch: previous, Recipients: recipients,
		Reason: opts.Reason, IssuedAtMs: nowMs, RevokedDeviceID: opts.RevokedDeviceID,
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
			return plan.Epoch, fmt.Errorf("service: persist local rotation grant %d: %w", i, err)
		}
		outgoing = append(outgoing, row)
	}
	for _, row := range outgoing {
		list := clients[string(row.GrantTo)]
		if len(list) == 0 {
			return plan.Epoch, fmt.Errorf("%w: peer %x disconnected during rotation", ErrNotConnected, row.GrantTo)
		}
		sendErr := list[0].SendMessage(frame.Message{Kind: frame.SealedKeyGrant, Payload: row.Body})
		nextTry := s.now().Add(keyGrantRetryDelay(s.keyGrantRetry, 1)).UnixMilli()
		errText := ""
		if sendErr != nil {
			nextTry = s.now().Add(s.retryMin).UnixMilli()
			errText = sendErr.Error()
		}
		if _, recErr := s.store.RecordOutgoingKeyGrantAttempt(ctx, row.GrantID, nextTry, errText); recErr != nil {
			s.logger.Warn("record local outgoing keygrant attempt failed", "error", recErr)
		}
		if sendErr != nil {
			return plan.Epoch, fmt.Errorf("service: send local rotation grant: %w", sendErr)
		}
	}
	if err := s.store.RevokePeer(ctx, opts.RevokedDeviceID, nowMs); err != nil && !errors.Is(err, localstore.ErrNotFound) {
		return plan.Epoch, fmt.Errorf("service: revoke local peer: %w", err)
	}
	// Tell remaining members the new roster. The roster carries the removed
	// member as an explicit tombstone; receivers do not infer removals from a
	// missing active entry. The KeyGrant above already gave them the new epoch.
	roster := s.localRosterControl(ctx)
	// include_offline=true is kept only for older peers which do not know
	// field 4 yet. Current local-only receivers ignore the omission rule and
	// apply the explicit tombstone instead.
	roster.Msg[2] = true
	for _, list := range clients {
		if len(list) == 0 {
			continue
		}
		if err := list[0].SendControl(protocol.MsgDevList, roster.Msg); err != nil {
			s.logger.Debug("send local post-removal roster failed", "error", err)
		}
	}
	if plan.Revoke != nil {
		// Best effort: tell the removed member too, so its own device list does
		// not keep showing a group that no longer accepts it. No live direct
		// channel means there is no server-less way to reach it right now.
		msg := map[uint8]any{
			1: append([]byte(nil), plan.Revoke.GroupID...), 2: append([]byte(nil), plan.Revoke.DeviceID...),
			3: plan.Revoke.Epoch, 4: plan.Revoke.PreviousEpoch, 5: plan.Revoke.IssuedAtMs,
			6: uint8(plan.Revoke.Reason),
		}
		for _, client := range targetClients {
			if err := client.SendControl(protocol.MsgRevoke, msg); err != nil {
				s.logger.Debug("send local revocation notice failed", "error", err)
			}
		}
	}
	s.notifyPeersChanged()
	if !s.waitForLocalGrantAcks(ctx, plan.Epoch, 3*time.Second) {
		return plan.Epoch, errors.New("service: remaining members did not acknowledge the new epoch")
	}
	return plan.Epoch, nil
}

func (s *Service) waitForLocalGrantAcks(ctx context.Context, epoch uint32, timeout time.Duration) bool {
	waitCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	for {
		grants, err := s.store.ListOutgoingKeyGrants(waitCtx, epoch, 100)
		if err == nil {
			pending := 0
			for _, grant := range grants {
				if grant.State == localstore.OutgoingKeyGrantPending {
					pending++
				}
			}
			if pending == 0 {
				return true
			}
		}
		select {
		case <-waitCtx.Done():
			return false
		case <-ticker.C:
		}
	}
}

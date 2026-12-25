package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// A pending local group is only a prepared invitation target: it is not
// loaded into the active GroupContext registry and disappears when the invite
// expires. Creating a group and consuming its invite extend the deadline.
const (
	pendingLocalGroupTTLMs    = int64(30 * 60 * 1000)
	pendingLocalInviteGraceMs = int64(60 * 1000)
)

// CreateLocalGroup creates a new two-device local-pair group (epoch 1, fresh
// group_id and group key). It never resets shared-group state or any other
// local group.
func (s *Service) CreateLocalGroup(ctx context.Context) (localstore.Group, error) {
	groupID, err := ids.NewGroupID()
	if err != nil {
		return localstore.Group{}, err
	}
	key, err := keygrant.NewGroupKey(s.random)
	if err != nil {
		return localstore.Group{}, err
	}
	if s.keyStore != nil {
		if err := s.keyStore.StoreGroupKeys(ctx, groupID, []keygrant.KeyEntry{{Epoch: 1, Key: key}}); err != nil {
			return localstore.Group{}, fmt.Errorf("service: persist local group key: %w", err)
		}
	}
	if installer, ok := s.keys.(keyInstaller); ok {
		if err := installer.InstallGroupKeys(groupID, []keygrant.KeyEntry{{Epoch: 1, Key: key}}); err != nil {
			return localstore.Group{}, err
		}
	}
	nowMs := s.now().UnixMilli()
	g := localstore.Group{
		GroupID: append([]byte(nil), groupID...), Kind: localstore.GroupLocalPair,
		State: localstore.GroupPending, CreatedAtMs: nowMs,
		PendingExpiresAtMs: nowMs + pendingLocalGroupTTLMs,
	}
	if err := s.store.UpsertGroup(ctx, g); err != nil {
		return localstore.Group{}, err
	}
	if err := s.store.UpsertMember(ctx, localstore.Peer{
		DeviceID: append([]byte(nil), s.identity.DeviceID...), GroupID: groupID,
		Name: s.deviceName, Platform: s.platform, Capabilities: s.capabilities,
		IDPub:      append([]byte(nil), s.identity.Ed25519Public...),
		XPub:       append([]byte(nil), s.identity.X25519Public...),
		JoinedAtMs: nowMs,
	}); err != nil {
		return localstore.Group{}, fmt.Errorf("service: persist local group self member: %w", err)
	}
	if err := s.refreshGroups(ctx); err != nil {
		return localstore.Group{}, err
	}
	return g, nil
}

// CreateLocalInvitation creates a one-time necto://pair invitation for a
// local-pair group. groupID nil selects the most recently created local group
// (pending or active). The invitation carries no hub coordinates and requires
// no server.
func (s *Service) CreateLocalInvitation(ctx context.Context, groupID []byte, opts InvitationOptions) (InvitationView, error) {
	if len(groupID) == 0 {
		groups, err := s.store.ListGroups(ctx, true)
		if err != nil {
			return InvitationView{}, err
		}
		for i := len(groups) - 1; i >= 0; i-- {
			if groups[i].Kind == localstore.GroupLocalPair &&
				(groups[i].State == localstore.GroupPending || groups[i].State == localstore.GroupActive) {
				groupID = groups[i].GroupID
				break
			}
		}
	}
	if len(groupID) != ids.GroupIDSize {
		return InvitationView{}, errors.New("service: no local group")
	}
	g, err := s.store.GetGroup(ctx, groupID)
	if err != nil {
		return InvitationView{}, err
	}
	if g.Kind != localstore.GroupLocalPair {
		return InvitationView{}, errors.New("service: not a local group")
	}
	// A local group is permanently closed after the second device joins.
	members, err := s.store.ListGroupMembers(ctx, groupID, false)
	if err != nil {
		return InvitationView{}, err
	}
	remote := 0
	for _, m := range members {
		if m.State == localstore.PeerActive && !bytesEqual(m.DeviceID, s.identity.DeviceID) {
			remote++
		}
	}
	if remote >= 1 {
		return InvitationView{}, errors.New("service: local group already has two devices")
	}
	key, err := s.keys.GroupKey(groupID, 1)
	if err != nil && s.keyStore != nil {
		entries, loadErr := s.keyStore.LoadGroupKeys(ctx, groupID)
		if loadErr != nil {
			return InvitationView{}, loadErr
		}
		if installer, ok := s.keys.(keyInstaller); ok {
			_ = installer.InstallGroupKeys(groupID, entries)
		}
		key, err = s.keys.GroupKey(groupID, 1)
	}
	if err != nil {
		return InvitationView{}, err
	}
	inv, token, err := pairing.NewInvitation(pairing.InvitationConfig{
		Identity: s.identity, GroupID: groupID,
		KeyEntries: []keygrant.KeyEntry{{Epoch: 1, Key: append([]byte(nil), key...)}},
		Epoch:      1, TTL: opts.TTL, Now: s.now, Rand: s.random,
	})
	if err != nil {
		return InvitationView{}, err
	}
	fingerprint := opts.Fingerprint
	if len(fingerprint) == 0 {
		fingerprint = s.identity.Fingerprint()
	}
	uri, err := inv.URI(token, pairing.URIOptions{
		Host: opts.Host, WebPort: opts.WebPort, QUICPort: opts.QUICPort, Fingerprint: fingerprint,
	})
	if err != nil {
		return InvitationView{}, err
	}
	s.pair.mu.Lock()
	s.pair.invitations = []*pairing.Invitation{inv}
	s.pair.servers = make(map[string]*pairing.Server)
	s.pair.mu.Unlock()
	if g.State == localstore.GroupPending {
		if err := s.store.SetPendingExpiresAt(ctx, groupID, inv.ExpiresAtMs()+pendingLocalInviteGraceMs); err != nil {
			return InvitationView{}, err
		}
	}
	return InvitationView{URI: uri, ExpiresAtMs: inv.ExpiresAtMs()}, nil
}

// LeaveLocalGroup dissolves one local-pair group: the group row, its
// memberships, outbox/deliveries and keys are removed, and the group id is
// removed from every item_group union. Other groups are unaffected. A
// best-effort leave notice is sent to any connected peer using the old key.
func (s *Service) LeaveLocalGroup(ctx context.Context, groupID []byte) error {
	g, err := s.store.GetGroup(ctx, groupID)
	if err != nil {
		return err
	}
	if g.Kind != localstore.GroupLocalPair {
		return errors.New("service: not a local group")
	}
	// Inform connected peers before the keys and group rows disappear. The
	// notice is a normal group envelope sealed with the old group key, so a
	// device from another group cannot forge a dissolution notice.
	if gc, ok := s.groupContext(groupID); ok {
		for _, m := range gc.Members {
			if bytesEqual(m.DeviceID, s.identity.DeviceID) || m.State != localstore.PeerActive {
				continue
			}
			if key, keyErr := s.keys.GroupKey(groupID, 1); keyErr == nil {
				if body, bodyErr := codec.Encode(map[uint8]any{
					1: append([]byte(nil), groupID...), 2: append([]byte(nil), m.DeviceID...),
				}); bodyErr == nil {
					nowMs := s.now().UnixMilli()
					if msgID, idErr := ids.NewMsgID(nowMs); idErr == nil {
						if env, sealErr := envelope.SealCBOR(envelope.Header{
							Version: envelope.Version, GroupID: append([]byte(nil), groupID...), Epoch: 1,
							Sender: append([]byte(nil), s.identity.DeviceID...), MsgID: msgID, SentAtMs: nowMs,
							TTLMs: 5 * 60 * 1000, Recipients: [][]byte{append([]byte(nil), m.DeviceID...)},
							BodyType: protocol.MsgRevoke,
						}, key, s.identity.Ed25519Private, body, s.random); sealErr == nil {
							if payload, encErr := env.Encode(); encErr == nil {
								for _, client := range s.directClientsForLAN(m.DeviceID) {
									_ = client.SendEnvelope(payload)
								}
							}
						}
					}
				}
				corecrypto.Wipe(key)
			}
		}
	}
	if s.keyStore != nil {
		if _, err := s.keyStore.DeleteGroupKeys(ctx, groupID); err != nil {
			return err
		}
	}
	if err := s.store.DeleteGroup(ctx, groupID); err != nil {
		return err
	}
	if err := s.refreshGroups(ctx); err != nil {
		return err
	}
	if s.onPeersChanged != nil {
		s.onPeersChanged()
	}
	return nil
}

// handleLocalLeaveEnvelope consumes a group-encrypted dissolution notice. The
// regular envelope checks already proved the sender is an active member of
// this local group. It only deletes the named pair, never another group.
func (s *Service) handleLocalLeaveEnvelope(ctx context.Context, client hubClient, env envelope.Envelope, key []byte, peer localstore.Peer) error {
	gc, ok := s.groupContext(env.GroupID)
	if !ok || gc.Kind != localstore.GroupLocalPair {
		return s.settleUnusable(ctx, client, env.MsgID, "local leave notice for non-local group")
	}
	opened, err := env.Open(key, ed25519.PublicKey(peer.IDPub))
	if err != nil {
		return s.settleUnusable(ctx, client, env.MsgID, "local leave notice verification failed")
	}
	value, err := codec.Decode(opened.MsgBytes)
	body, ok := value.(map[uint8]any)
	if err != nil || !ok {
		return s.settleUnusable(ctx, client, env.MsgID, "malformed local leave notice")
	}
	groupID, err := codec.GetBytes(body, 1)
	if err != nil || !bytes.Equal(groupID, env.GroupID) {
		return s.settleUnusable(ctx, client, env.MsgID, "local leave group mismatch")
	}
	target, err := codec.GetBytes(body, 2)
	if err != nil || !bytes.Equal(target, s.identity.DeviceID) {
		return nil
	}
	if s.keyStore != nil {
		if _, err := s.keyStore.DeleteGroupKeys(ctx, groupID); err != nil {
			return err
		}
	}
	if err := s.store.DeleteGroup(ctx, groupID); err != nil {
		return err
	}
	if err := s.refreshGroups(ctx); err != nil {
		return err
	}
	if s.onPeersChanged != nil {
		s.onPeersChanged()
	}
	if s.onSelfRevoked != nil {
		go s.onSelfRevoked()
	}
	return nil
}

// localPairWithPeer reports whether an active local pair already exists
// between this device and peerID, other than exceptGroupID.
func (s *Service) localPairWithPeer(ctx context.Context, peerID, exceptGroupID []byte) (*localstore.Group, error) {
	groups, err := s.store.ListGroups(ctx, false)
	if err != nil {
		return nil, err
	}
	for i := range groups {
		g := &groups[i]
		if g.Kind != localstore.GroupLocalPair || bytes.Equal(g.GroupID, exceptGroupID) {
			continue
		}
		m, merr := s.store.GetMember(ctx, g.GroupID, peerID)
		if merr == nil && m.State == localstore.PeerActive {
			return g, nil
		}
	}
	return nil, nil
}

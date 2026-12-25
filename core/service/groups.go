package service

import (
	"bytes"
	"context"
	"errors"

	"github.com/liaozzzzzz/necto/core/localstore"
)

// GroupContext is the runtime view of one group. The single Service instance
// holds one context per active group; content is always sealed and verified
// against the context selected by the envelope's GroupID.
type GroupContext struct {
	ID      []byte
	Kind    localstore.GroupKind
	State   localstore.GroupState
	Members []localstore.Peer
	// Epoch is the shared group's current epoch. Local-pair groups always use
	// epoch 1 and do not rotate.
	Epoch uint32
}

// GroupID returns a copy of the context's group id.
func (g *GroupContext) GroupID() []byte { return append([]byte(nil), g.ID...) }

func (g *GroupContext) member(deviceID []byte) (localstore.Peer, bool) {
	for _, m := range g.Members {
		if m.State == localstore.PeerActive && bytes.Equal(m.DeviceID, deviceID) {
			return m, true
		}
	}
	return localstore.Peer{}, false
}

// pruneExpiredPendingLocalGroups removes invitation-only local groups whose
// deadline passed. An unpaired pending group is not an active group, so it
// never fans out; removing its row and key prevents abandoned invitations
// from accumulating.
func (s *Service) pruneExpiredPendingLocalGroups(ctx context.Context, nowMs int64) {
	groups, err := s.store.ListGroups(ctx, true)
	if err != nil {
		return
	}
	for _, g := range groups {
		if g.Kind != localstore.GroupLocalPair || g.State != localstore.GroupPending {
			continue
		}
		expires := g.PendingExpiresAtMs
		if expires == 0 {
			expires = g.CreatedAtMs + pendingLocalGroupTTLMs
		}
		if expires > nowMs {
			continue
		}
		if s.keyStore != nil {
			if _, err := s.keyStore.DeleteGroupKeys(ctx, g.GroupID); err != nil {
				s.logger.Debug("delete pending local group key failed", "error", err)
			}
		}
		if remover, ok := s.keys.(interface{ DeleteGroup([]byte) }); ok {
			remover.DeleteGroup(g.GroupID)
		}
		if err := s.store.DeleteGroup(ctx, g.GroupID); err != nil {
			s.logger.Debug("delete expired pending local group failed", "error", err)
		}
	}
}

// refreshGroups reloads the group registry and memberships from the store.
func (s *Service) refreshGroups(ctx context.Context) error {
	s.pruneExpiredPendingLocalGroups(ctx, s.now().UnixMilli())
	groups, err := s.store.ListGroups(ctx, false)
	if err != nil {
		return err
	}
	next := make(map[string]*GroupContext, len(groups))
	for _, g := range groups {
		if g.State != localstore.GroupActive {
			continue
		}
		members, err := s.store.ListGroupMembers(ctx, g.GroupID, false)
		if err != nil {
			return err
		}
		gc := &GroupContext{ID: append([]byte(nil), g.GroupID...), Kind: g.Kind, State: g.State, Members: members}
		if g.Kind == localstore.GroupShared {
			s.mu.Lock()
			gc.Epoch = s.epoch
			s.mu.Unlock()
		} else {
			gc.Epoch = 1
		}
		next[string(g.GroupID)] = gc
	}
	s.groupsMu.Lock()
	s.groups = next
	s.groupsMu.Unlock()
	return nil
}

// groupContext returns the active runtime context for groupID.
func (s *Service) groupContext(groupID []byte) (*GroupContext, bool) {
	s.groupsMu.RLock()
	defer s.groupsMu.RUnlock()
	gc, ok := s.groups[string(groupID)]
	return gc, ok
}

// activeGroupContexts returns snapshots of every active group.
func (s *Service) activeGroupContexts() []*GroupContext {
	s.groupsMu.RLock()
	defer s.groupsMu.RUnlock()
	out := make([]*GroupContext, 0, len(s.groups))
	for _, gc := range s.groups {
		clone := *gc
		clone.ID = append([]byte(nil), gc.ID...)
		clone.Members = append([]localstore.Peer(nil), gc.Members...)
		out = append(out, &clone)
	}
	return out
}

// SharedGroupID returns the currently configured shared group id, or nil when
// this device has no shared group.
func (s *Service) SharedGroupID() []byte {
	if gc, ok := s.groupContext(s.hub.GroupID); ok && gc.Kind == localstore.GroupShared {
		return append([]byte(nil), gc.ID...)
	}
	s.groupsMu.RLock()
	defer s.groupsMu.RUnlock()
	for _, gc := range s.groups {
		if gc.Kind == localstore.GroupShared {
			return append([]byte(nil), gc.ID...)
		}
	}
	return nil
}

// GroupIDs returns every active group id.
func (s *Service) GroupIDs() [][]byte {
	groups := s.activeGroupContexts()
	out := make([][]byte, 0, len(groups))
	for _, gc := range groups {
		out = append(out, append([]byte(nil), gc.ID...))
	}
	return out
}

// ensureSharedGroupFromConfig registers the shared group described by the
// legacy HubConfig. Group-aware callers can create groups directly in the
// store; this keeps existing desktop pairing paths working during migration.
func (s *Service) ensureSharedGroupFromConfig(ctx context.Context) error {
	if len(s.hub.GroupID) != 16 {
		return nil
	}
	if len(s.hub.DeviceID) != 16 || len(s.hub.Ed25519Public) != 32 ||
		(s.hub.URL == "" && s.hub.QUICURL == "") {
		// Local-only runtime: the group id is only a primary-group hint, there
		// is no hub identity to register as a shared binding.
		return nil
	}
	_, err := s.store.GetGroup(ctx, s.hub.GroupID)
	if err == nil {
		// A synthetic local-only binding uses the first local group's id as
		// its transport hint. It must not be rewritten into a shared group.
		return nil
	}
	if !errors.Is(err, localstore.ErrNotFound) {
		return err
	}
	return s.store.UpsertGroup(ctx, localstore.Group{
		GroupID: s.hub.GroupID, Kind: localstore.GroupShared, State: localstore.GroupActive,
		CreatedAtMs: s.now().UnixMilli(), HubURL: s.hub.URL, HubQUICURL: s.hub.QUICURL,
		HubDeviceID: s.hub.DeviceID, HubIDPub: s.hub.Ed25519Public,
	})
}

// sharedGroupIDFor returns the shared group context id, or nil when absent.
func (s *Service) sharedGroupIDFor() []byte { return s.SharedGroupID() }

// RefreshGroups reloads the active group contexts from the store. Desktop
// callers use it after group lifecycle operations.
func (s *Service) RefreshGroups(ctx context.Context) error { return s.refreshGroups(ctx) }

// isSharedGroupID reports whether groupID is a registered shared group. Empty
// and all-zero ids are not a group; treating them as shared would let a
// malformed row inherit server-only capabilities such as chunk upload.
func (s *Service) isSharedGroupID(groupID []byte) bool {
	gc, ok := s.groupContext(groupID)
	return ok && gc.Kind == localstore.GroupShared
}

func isZeroGroupID(id []byte) bool {
	for _, b := range id {
		if b != 0 {
			return false
		}
	}
	return len(id) == 16
}

// groupForPeer returns an active group that both this device and peerID belong
// to. preferLocal selects a local-pair group when one exists; sharedOnly
// restricts the search to the shared group.
func (s *Service) groupForPeer(peerID []byte, preferLocal, sharedOnly bool) *GroupContext {
	var shared, local *GroupContext
	for _, gc := range s.activeGroupContexts() {
		if sharedOnly && gc.Kind != localstore.GroupShared {
			continue
		}
		if _, ok := gc.member(peerID); !ok {
			continue
		}
		if gc.Kind == localstore.GroupShared {
			if shared == nil {
				shared = gc
			}
		} else if local == nil {
			local = gc
		}
	}
	if preferLocal && local != nil {
		return local
	}
	if shared != nil {
		return shared
	}
	return local
}

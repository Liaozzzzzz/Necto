package service

import (
	"bytes"
	"context"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// localRosterControl builds a DevList-shaped roster of every active member
// this device knows, plus explicit tombstones for members it has removed. It
// is only exchanged on authenticated LAN direct sessions in server-less
// groups. Active entries are unioned; removals are explicit records rather
// than an absent entry in a "complete" snapshot, so a stale or partial view
// cannot revoke somebody by omission.
func (s *Service) localRosterControl(ctx context.Context) frame.Control {
	peers, err := s.store.ListPeers(ctx, true)
	if err != nil {
		peers = nil
	}
	nowMs := s.now().UnixMilli()
	epoch := s.currentEpoch()
	items := make([]any, 0, len(peers)+1)
	removed := make([]any, 0)
	add := func(fields map[uint8]any) { items = append(items, fields) }
	add(map[uint8]any{
		1: append([]byte(nil), s.identity.DeviceID...), 2: s.deviceName, 3: false,
		4: nowMs, 5: s.capabilities, 6: s.platform, 8: epoch,
		9:  append([]byte(nil), s.identity.Ed25519Public...),
		10: append([]byte(nil), s.identity.X25519Public...),
	})
	for _, peer := range peers {
		if !bytes.Equal(peer.GroupID, s.hub.GroupID) {
			// Rows from a previous group can linger after a local reset or a
			// rebind. They must never leak back into this group's roster.
			continue
		}
		if peer.State == localstore.PeerRevoked {
			// Field 4 is an append-only tombstone list. Receivers merge it
			// independently of the active-entry union and never infer a
			// removal from a missing active entry.
			removed = append(removed, append([]byte(nil), peer.DeviceID...))
			continue
		}
		if peer.State != localstore.PeerActive || len(peer.IDPub) != 32 || len(peer.XPub) != 32 {
			continue
		}
		add(map[uint8]any{
			1: append([]byte(nil), peer.DeviceID...), 2: peer.Name, 3: false,
			4: peer.LastSeenMs, 5: peer.Capabilities, 6: peer.Platform, 8: epoch,
			9: append([]byte(nil), peer.IDPub...), 10: append([]byte(nil), peer.XPub...),
		})
	}
	return frame.Control{
		Type: protocol.MsgDevList,
		Msg:  map[uint8]any{1: items, 2: false, 3: nowMs, 4: removed},
	}
}

// sendLocalRoster announces the current local-group member list over an
// authenticated direct session. It is called on every fresh session so peers
// that joined through an inviter eventually learn one another.
func (s *Service) sendLocalRoster(ctx context.Context, client hubClient) {
	if client == nil {
		return
	}
	control := s.localRosterControl(ctx)
	if err := client.SendControl(control.Type, control.Msg); err != nil {
		s.logger.Debug("direct local roster send failed", "error", err)
	}
}

// AnnounceLocalRoster sends the server-less roster on an outbound authenticated
// direct session too. The accepted side sends it from serveDirectPeer; desktop
// outbound sends are one-shot clients that do not run that server loop, so the
// dialer has to announce its own view explicitly for tombstones and additions
// to flow in both directions.
func (s *Service) AnnounceLocalRoster(ctx context.Context, client hubClient) {
	if !s.localOnlyGroup {
		return
	}
	s.sendLocalRoster(ctx, client)
}

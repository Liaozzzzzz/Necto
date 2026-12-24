package service

import (
	"bytes"
	"context"

	"github.com/liaozzzzzz/necto/core/localstore"
)

// flushLocalOutbox offers pending local-pair outbox rows to any already
// connected direct device session. Local-pair rows never go to the hub.
func (s *Service) flushLocalOutbox(ctx context.Context) {
	nowMs := s.now().UnixMilli()
	groups := s.activeGroupContexts()
	for _, gc := range groups {
		if gc.Kind != localstore.GroupLocalPair {
			continue
		}
		items, err := s.store.PendingOutboxForGroup(ctx, gc.ID, nowMs, 64)
		if err != nil {
			s.logger.Debug("list local outbox failed", "error", err)
			continue
		}
		for _, entry := range items {
			rows, err := s.store.DeliveriesForMessage(ctx, entry.MsgID)
			if err != nil {
				continue
			}
			pendingPeer := false
			for _, row := range rows {
				if row.State.Terminal() {
					continue
				}
				pendingPeer = true
				clients := s.directClientsFor(row.PeerID)
				if len(clients) == 0 {
					continue
				}
				for _, client := range clients {
					if sendErr := client.SendEnvelope(entry.Payload); sendErr != nil {
						s.logger.Debug("local outbox send failed", "error", sendErr)
						continue
					}
					break
				}
			}
			_ = pendingPeer
		}
	}
}

// flushOutboxToPeer sends every pending local-pair row addressed to one
// authenticated direct peer. It is called right after a direct session is
// established so offline local-pair copies catch up when the peer appears.
func (s *Service) flushOutboxToPeer(ctx context.Context, peerID []byte) {
	nowMs := s.now().UnixMilli()
	groups := s.activeGroupContexts()
	for _, gc := range groups {
		if gc.Kind != localstore.GroupLocalPair {
			continue
		}
		member := false
		for _, m := range gc.Members {
			if m.State == localstore.PeerActive && bytes.Equal(m.DeviceID, peerID) {
				member = true
				break
			}
		}
		if !member {
			continue
		}
		items, err := s.store.PendingOutboxForGroup(ctx, gc.ID, nowMs, 64)
		if err != nil {
			continue
		}
		clients := s.directClientsFor(peerID)
		if len(clients) == 0 {
			continue
		}
		for _, entry := range items {
			rows, err := s.store.DeliveriesForMessage(ctx, entry.MsgID)
			if err != nil {
				continue
			}
			for _, row := range rows {
				if !bytes.Equal(row.PeerID, peerID) || row.State.Terminal() {
					continue
				}
				if err := clients[0].SendEnvelope(entry.Payload); err != nil {
					s.logger.Debug("local catch-up send failed", "error", err)
				}
				break
			}
		}
	}
}

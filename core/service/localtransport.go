package service

import (
	"bytes"
	"context"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/localstore"
)

// runLocalMaintenance owns local-pair outbox expiry and retries
// independently of the hub connection. Server reachability must not stop
// local-pair TTL cleanup or LAN delivery attempts.
func (s *Service) runLocalMaintenance(ctx context.Context) {
	ticker := time.NewTicker(s.fileRetry)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			nowMs := s.now().UnixMilli()
			if _, err := s.store.ExpireOutbox(ctx, nowMs); err != nil {
				s.logger.Debug("expire local outbox failed", "error", err)
			}
			if _, err := s.store.ExpireDeliveries(ctx, nowMs); err != nil {
				s.logger.Debug("expire local deliveries failed", "error", err)
			}
			s.flushLocalOutbox(ctx)
		}
	}
}

// localTargets returns the copy's recipients. Copies that carry per-device
// delivery rows use those rows; ItemState and file-control folders use one
// envelope addressed to several group members and therefore have no rows.
// Their signed envelope header is the authoritative recipient list.
func localTargets(entry localstore.OutboxEntry, gc *GroupContext, rows []localstore.Delivery) [][]byte {
	if len(rows) > 0 {
		out := make([][]byte, 0, len(rows))
		for _, row := range rows {
			if !row.State.Terminal() {
				out = append(out, append([]byte(nil), row.PeerID...))
			}
		}
		return out
	}
	env, err := envelope.Decode(entry.Payload)
	if err != nil || !bytes.Equal(env.GroupID, gc.ID) {
		return nil
	}
	if len(env.Recipients) > 0 {
		return env.Recipients
	}
	out := make([][]byte, 0, len(gc.Members))
	for _, member := range gc.Members {
		if member.State == localstore.PeerActive && !bytes.Equal(member.DeviceID, env.Sender) {
			out = append(out, append([]byte(nil), member.DeviceID...))
		}
	}
	return out
}

func localTargetIsMember(gc *GroupContext, peerID []byte) bool {
	for _, member := range gc.Members {
		if member.State == localstore.PeerActive && bytes.Equal(member.DeviceID, peerID) {
			return true
		}
	}
	return false
}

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
			sent := false
			for _, peerID := range localTargets(entry, gc, rows) {
				if !localTargetIsMember(gc, peerID) {
					continue
				}
				// Local-pair copies may only use a real LAN session. A
				// server-relayed "direct" client must never carry them.
				clients := s.directClientsForLAN(peerID)
				if len(clients) == 0 {
					continue
				}
				for _, client := range clients {
					if sendErr := client.SendEnvelope(entry.Payload); sendErr != nil {
						s.logger.Debug("local outbox send failed", "error", sendErr)
						continue
					}
					sent = true
					break
				}
			}
			if sent {
				// The peer's EnvelopeAck still settles the row immediately. If
				// the ack is lost, back off instead of re-sending every sweep.
				next := s.now().Add(keyGrantRetryDelay(s.deliveryRetry, entry.Attempts+1))
				_ = s.store.DeferOutbox(ctx, entry.MsgID, next.UnixMilli(), "")
			}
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
		if gc.Kind == localstore.GroupLocalPair {
			clients = s.directClientsForLAN(peerID)
		}
		if len(clients) == 0 {
			continue
		}
		for _, entry := range items {
			rows, err := s.store.DeliveriesForMessage(ctx, entry.MsgID)
			if err != nil {
				continue
			}
			wanted := false
			if len(rows) > 0 {
				for _, row := range rows {
					if bytes.Equal(row.PeerID, peerID) && !row.State.Terminal() {
						wanted = true
						break
					}
				}
			} else {
				for _, target := range localTargets(entry, gc, nil) {
					if bytes.Equal(target, peerID) {
						wanted = true
						break
					}
				}
			}
			if !wanted {
				continue
			}
			if err := clients[0].SendEnvelope(entry.Payload); err != nil {
				s.logger.Debug("local catch-up send failed", "error", err)
			} else {
				next := s.now().Add(keyGrantRetryDelay(s.deliveryRetry, entry.Attempts+1))
				_ = s.store.DeferOutbox(ctx, entry.MsgID, next.UnixMilli(), "")
			}
		}
	}
}

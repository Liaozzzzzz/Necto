package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	clipsync "github.com/liaozzzzzz/necto/core/sync"
)

// clipDeliveryRetryTTLMs matches the hub's default clipboard envelope TTL.
// Once the hub would have expired the envelope there is no point retrying the
// local delivery ledger.
const clipDeliveryRetryTTLMs int64 = 7 * 24 * 60 * 60 * 1000

// completeClipEnvelope records a ClipAck for the original sender and settles
// the hub's delivery row. The ClipAck itself is a signed, encrypted Envelope
// addressed only to the event origin and is queued in the durable outbox.
func (s *Service) completeClipEnvelope(ctx context.Context, client hubClient, env envelope.Envelope, clip clipboard.ClipPut, key []byte, result clipboard.AckResult, reason string, appliedAtMs int64) error {
	if err := s.enqueueClipAck(ctx, env, clip, key, result, reason, appliedAtMs); err != nil {
		return err
	}
	return s.sendDeliveredAck(ctx, client, env.MsgID)
}

func (s *Service) enqueueClipAck(ctx context.Context, env envelope.Envelope, clip clipboard.ClipPut, key []byte, result clipboard.AckResult, reason string, appliedAtMs int64) error {
	nowMs := s.now().UnixMilli()
	if appliedAtMs <= 0 {
		appliedAtMs = nowMs
	}
	var reasonPtr *string
	if reason != "" {
		r := reason
		reasonPtr = &r
	}
	ack := clipboard.ClipAck{
		EventID: append([]byte(nil), clip.EventID...), Origin: append([]byte(nil), clip.Origin...),
		OriginID: append([]byte(nil), clip.OriginID...),
		Seq:      clip.Seq, Result: result, Reason: reasonPtr, AppliedAtMs: appliedAtMs,
	}
	// Use the envelope's epoch key: the origin already proved it has that key
	// by sending under it, and a just-rotated current epoch might not yet be
	// available on the other side.
	gc, ok := s.groupContext(env.GroupID)
	if !ok {
		return fmt.Errorf("service: ClipAck for unknown group %x", env.GroupID)
	}
	ackBody, err := ack.Encode()
	if err != nil {
		return err
	}
	ackEnv, err := s.sealForGroup(gc, groupSealSpec{
		Epoch: env.Epoch, Key: key, TTLMs: 0,
		Recipients: [][]byte{append([]byte(nil), clip.Origin...)},
		BodyType:   protocol.MsgClipAck, SentAtMs: nowMs, Body: ackBody,
	})
	if err != nil {
		return err
	}
	payload, err := ackEnv.Encode()
	if err != nil {
		return err
	}
	// When this ClipPut arrived over an authenticated direct session, send
	// the application acknowledgement back on that same session. Waiting for
	// the hub outbox would mean a LAN-only receiver never reports acceptance
	// to the sender, leaving its ledger stuck even though it applied the clip.
	if direct := directPeerReply(ctx); direct != nil {
		if err := direct.SendEnvelope(payload); err == nil {
			return nil
		}
		// The session may have just dropped. Persisting the ack for the server
		// path is still useful, so fall through to the durable outbox.
	}
	if err := s.store.EnqueueOutbox(ctx, localstore.OutboxEntry{
		MsgID: append([]byte(nil), ackEnv.MsgID...), GroupID: append([]byte(nil), env.GroupID...), Kind: "clip_ack", Recipients: 1, Payload: payload, CreatedAtMs: nowMs,
		ExpiresAtMs: nowMs + clipDeliveryTTLMs,
	}); err != nil {
		return err
	}
	if err := s.flushOutbox(ctx); err != nil {
		s.logger.Debug("ClipAck queued; immediate send deferred", "error", err)
	}
	s.flushLocalOutbox(ctx)
	return nil
}

// handleClipAckEnvelope applies an application-level acknowledgement to the
// local delivery ledger. It always settles the hub's row once the envelope is
// verified, even when the event/peer is unknown, so a stale ack cannot block
// the queue.
func (s *Service) handleClipAckEnvelope(ctx context.Context, client hubClient, env envelope.Envelope, key []byte, peer localstore.Peer) error {
	ack, err := clipsync.OpenClipAck(env, key, ed25519.PublicKey(peer.IDPub))
	if err != nil {
		return s.settleUnusable(ctx, client, env.MsgID, "ClipAck envelope verification failed")
	}
	if !bytes.Equal(ack.Origin, s.identity.DeviceID) {
		return s.settleUnusable(ctx, client, env.MsgID, "ClipAck origin is not self")
	}
	reason := ""
	if ack.Reason != nil {
		reason = *ack.Reason
	}
	ackEventID := ack.EventID
	if len(ack.OriginID) == ids.GroupIDSize {
		// origin_id is the authoritative item identity. Prefer it over the
		// legacy local event-id wire field so a sender can still settle the
		// delivery even when a group copy used a different event id.
		if item, itemErr := s.store.GetItem(ctx, s.identity.DeviceID, ack.OriginID); itemErr == nil {
			ackEventID = item.EventID
		} else if !errors.Is(itemErr, localstore.ErrNotFound) {
			return itemErr
		}
	}
	changed, err := s.store.AckDeliveryForGroup(ctx, ackEventID, env.GroupID, env.Sender, uint8(ack.Result), reason, s.now().UnixMilli())
	if err != nil {
		return err
	}
	route := "server"
	if direct := directPeerReply(ctx); direct != nil && !s.isRelayClient(client) {
		route = "lan"
	}
	s.markDeliveryRoute(ackEventID, env.Sender, route)
	if changed {
		s.logger.Debug("clip delivery acknowledged", "peer", fmt.Sprintf("%x", env.Sender),
			"result", ack.Result.String())
		if s.onDeliveryChanged != nil {
			s.onDeliveryChanged()
		}
		if ack.Result == clipboard.AckRejected && s.onPeersChanged != nil {
			s.onPeersChanged()
		}
	}
	return s.sendDeliveredAck(ctx, client, env.MsgID)
}

// retryPendingDeliveries resends the original signed envelope for deliveries
// that still have a non-terminal recipient. The hub deduplicates by
// (sender,msg_id) and re-pushes it to recipients that have not yet produced an
// application-level ClipAck. The envelope is never re-encrypted.
func (s *Service) retryPendingDeliveries(ctx context.Context, force bool) {
	s.deliveryRetryMu.Lock()
	defer s.deliveryRetryMu.Unlock()
	s.mu.Lock()
	client, connected := s.client, s.connected
	s.mu.Unlock()
	if client == nil || !connected {
		return
	}
	nowMs := s.now().UnixMilli()
	if _, err := s.store.ExpireDeliveries(ctx, nowMs); err != nil {
		s.logger.Warn("expire deliveries failed", "error", err)
		return
	}
	var (
		msgIDs [][]byte
		err    error
	)
	if force {
		msgIDs, err = s.store.PendingDeliveryMessages(ctx, nowMs, 64)
	} else {
		msgIDs, err = s.store.DueDeliveryMessages(ctx, nowMs, 64)
	}
	if err != nil {
		s.logger.Warn("list pending delivery messages failed", "error", err)
		return
	}
	for _, msgID := range msgIDs {
		if err := ctx.Err(); err != nil {
			return
		}
		entry, err := s.store.GetOutbox(ctx, msgID)
		if errors.Is(err, localstore.ErrOutboxNotFound) {
			_, _ = s.store.FailDeliveriesByMessage(ctx, msgID, "outbox entry is missing", nowMs)
			continue
		}
		if err != nil {
			s.logger.Warn("read outbox for delivery retry failed", "error", err)
			continue
		}
		if len(entry.GroupID) == 16 && !bytes.Equal(entry.GroupID, s.hub.GroupID) {
			// Local-pair copies never travel through the server; the LAN
			// transport owns their retries.
			continue
		}
		if entry.State == localstore.OutboxFailed {
			_, _ = s.store.FailDeliveriesByMessage(ctx, msgID, "outbox entry failed", nowMs)
			continue
		}
		// flushOutbox (which runs just before this sweep on the same ticker)
		// owns every row the hub has not acknowledged yet; resending it here
		// would bypass the outbox send window and double the attempts counter.
		if entry.State == localstore.OutboxPending {
			continue
		}
		rows, err := s.store.DeliveriesForMessage(ctx, msgID)
		if err != nil {
			s.logger.Warn("read deliveries for retry failed", "error", err)
			continue
		}
		maxAttempts := 0
		pending := false
		for _, row := range rows {
			if row.State.Terminal() {
				continue
			}
			pending = true
			if row.Attempts > maxAttempts {
				maxAttempts = row.Attempts
			}
		}
		if !pending {
			continue
		}
		sendErr := client.SendEnvelope(entry.Payload)
		nextTry := s.now().Add(keyGrantRetryDelay(s.deliveryRetry, maxAttempts+1)).UnixMilli()
		errText := ""
		if sendErr != nil {
			nextTry = s.now().Add(s.retryMin).UnixMilli()
			errText = sendErr.Error()
		}
		if _, err := s.store.DeferDeliveriesByMessage(ctx, msgID, nextTry, errText, s.now().UnixMilli()); err != nil {
			s.logger.Warn("record delivery retry failed", "error", err)
		}
		if sendErr != nil {
			s.logger.Debug("delivery retry send failed", "error", sendErr)
			return
		}
	}
}

// EventDeliveries returns the sender-side per-recipient ledger for a local
// event id. Unknown ids are not an error: they simply return no rows.
func (s *Service) EventDeliveries(ctx context.Context, eventID string) ([]localstore.Delivery, error) {
	u, err := uuid.Parse(eventID)
	if err != nil {
		return nil, fmt.Errorf("service: parse event id: %w", err)
	}
	return s.store.DeliveriesForEvent(ctx, u[:])
}

// HistorySentTo returns local events that were delivered or attempted to one
// peer. It is the core-side recipient history filter; the desktop UI can build
// its selector on top of this API without reading the deliveries table.
func (s *Service) HistorySentTo(ctx context.Context, peerID []byte, limit int) ([]localstore.Event, error) {
	return s.store.ListEventsSentTo(ctx, peerID, limit)
}

// RetryDelivery resets one recipient's application-level delivery state and
// immediately offers the original signed envelope to the hub again. It works
// while offline too: the durable ledger will be picked up after connecting.
func (s *Service) RetryDelivery(ctx context.Context, eventID string, peerID []byte) error {
	u, err := uuid.Parse(eventID)
	if err != nil {
		return fmt.Errorf("service: parse event id: %w", err)
	}
	nowMs := s.now().UnixMilli()
	if _, err := s.store.RetryDelivery(ctx, u[:], peerID, nowMs, nowMs,
		nowMs+clipDeliveryRetryTTLMs); err != nil {
		return err
	}
	if s.onDeliveryChanged != nil {
		s.onDeliveryChanged()
	}
	s.retryPendingDeliveries(ctx, true)
	return nil
}

// RetryRetryableDelivery is the user-facing retry: it resets only group copies
// that are still queued/sent/failed and leaves already successful, skipped or
// deliberately rejected copies untouched.
func (s *Service) RetryRetryableDelivery(ctx context.Context, eventID string, peerID []byte) error {
	u, err := uuid.Parse(eventID)
	if err != nil {
		return fmt.Errorf("service: parse event id: %w", err)
	}
	nowMs := s.now().UnixMilli()
	if _, err := s.store.RetryRetryableDelivery(ctx, u[:], peerID, nowMs, nowMs,
		nowMs+clipDeliveryRetryTTLMs); err != nil {
		return err
	}
	if s.onDeliveryChanged != nil {
		s.onDeliveryChanged()
	}
	s.retryPendingDeliveries(ctx, true)
	return nil
}

// clipAckOutcomeForStoredClip reconstructs the application result for a
// duplicate ClipPut. A previously applied event can be acknowledged again as
// applied; an event that was never stored (sensitive/unsupported) is skipped.
// The stored flag reports whether an event with this clip's event_id exists
// locally; when it is false the (origin, seq) hit came from different content
// and the caller may treat the clip as new.
func (s *Service) clipAckOutcomeForStoredClip(ctx context.Context, clip clipboard.ClipPut) (clipboard.AckResult, string, int64, bool, error) {
	u, err := uuid.FromBytes(clip.EventID)
	if err != nil {
		return clipboard.AckSkipped, "malformed event id", 0, false, nil
	}
	ev, err := s.store.GetEvent(ctx, u.String())
	if errors.Is(err, localstore.ErrNotFound) {
		return clipboard.AckSkipped, "duplicate or already handled", 0, false, nil
	}
	if err != nil {
		return clipboard.AckSkipped, "", 0, false, err
	}
	if ev.ApplyState == 1 {
		return clipboard.AckApplied, "", ev.AppliedAtMs, true, nil
	}
	if !s.clipAutoApplyAllowed(clip.CreatedAtMs) {
		return clipboard.AckStored, staleClipReason, 0, true, nil
	}
	if ev.ApplyState == 2 && ev.Sensitive {
		return clipboard.AckStored, "sensitive: stored; manual confirmation required", 0, true, nil
	}
	if ev.ApplyState == 0 {
		// Stored in history but never written to the clipboard (the device
		// had no applier or went offline before applying). The content is
		// present on the receiver, so report it as stored rather than failed.
		return clipboard.AckStored, "stored in history; not applied", 0, true, nil
	}
	return clipboard.AckFailed, "clipboard apply did not complete", 0, true, nil
}

package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/clipboard"
	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/itemstate"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// tombstoneTTLMs keeps a delete tombstone at least as long as the maximum
// message TTL plus clock skew.
const tombstoneTTLMs int64 = 30 * 24 * 60 * 60 * 1000

// compareTuple orders state records by (lamport, actor, action_id).
func compareTuple(lamport uint64, actor, action []byte, otherLamport uint64, otherActor, otherAction []byte) int {
	if lamport != otherLamport {
		if lamport < otherLamport {
			return -1
		}
		return 1
	}
	if c := bytes.Compare(actor, otherActor); c != 0 {
		return c
	}
	return bytes.Compare(action, otherAction)
}

// mergeItemState applies one ItemState record to an item's merged state.
// pin/unpin are LWW by (lamport, actor, action_id); read is monotonic OR;
// delete is a permanent tombstone that dominates later pin/read records.
func mergeItemState(st localstore.ItemState, m itemstate.ItemState) localstore.ItemState {
	if m.Lamport > st.MaxLamport {
		st.MaxLamport = m.Lamport
	}
	switch m.Op {
	case itemstate.OpDelete:
		if compareTuple(m.Lamport, m.Actor, m.ActionID, st.DeleteLamport, st.DeleteActor, st.DeleteAction) >= 0 {
			st.Deleted = true
			st.DeleteLamport, st.DeleteActor, st.DeleteAction = m.Lamport, append([]byte(nil), m.Actor...), append([]byte(nil), m.ActionID...)
		}
	case itemstate.OpPin, itemstate.OpUnpin:
		if st.Deleted {
			return st
		}
		if compareTuple(m.Lamport, m.Actor, m.ActionID, st.PinLamport, st.PinActor, st.PinAction) > 0 {
			st.Pinned = m.Op == itemstate.OpPin
			st.PinLamport, st.PinActor, st.PinAction = m.Lamport, append([]byte(nil), m.Actor...), append([]byte(nil), m.ActionID...)
		}
	case itemstate.OpRead:
		if !st.Deleted {
			st.Read = true
		}
	}
	return st
}

// sendItemStateToGroup seals one ItemState body under groupID and queues one
// copy addressed to every other active member of that group.
func (s *Service) sendItemStateToGroup(ctx context.Context, groupID []byte, m itemstate.ItemState) error {
	gc, ok := s.groupContext(groupID)
	if !ok || gc.State != localstore.GroupActive {
		return nil
	}
	recipients := make([][]byte, 0, len(gc.Members))
	for _, member := range gc.Members {
		if member.State != localstore.PeerActive || bytes.Equal(member.DeviceID, s.identity.DeviceID) {
			continue
		}
		recipients = append(recipients, append([]byte(nil), member.DeviceID...))
	}
	if len(recipients) == 0 {
		return nil
	}
	epoch, key, err := s.keyForGroupSend(gc)
	if err != nil {
		return err
	}
	defer corecrypto.Wipe(key)
	body, err := m.Encode()
	if err != nil {
		return err
	}
	nowMs := s.now().UnixMilli()
	msgID, err := ids.NewMsgID(nowMs)
	if err != nil {
		return err
	}
	env, err := envelope.SealCBOR(envelope.Header{
		Version: envelope.Version, GroupID: append([]byte(nil), groupID...), Epoch: epoch,
		Sender: append([]byte(nil), s.identity.DeviceID...), MsgID: msgID, SentAtMs: nowMs,
		TTLMs: uint64(clipDeliveryTTLMs), Recipients: recipients, BodyType: protocol.MsgItemState,
	}, key, s.identity.Ed25519Private, body, s.random)
	if err != nil {
		return err
	}
	payload, err := env.Encode()
	if err != nil {
		return err
	}
	if err := s.store.EnqueueOutbox(ctx, localstore.OutboxEntry{
		MsgID: msgID, GroupID: append([]byte(nil), groupID...), Kind: "item_state",
		Recipients: len(recipients), Payload: payload, CreatedAtMs: nowMs,
		ExpiresAtMs: nowMs + clipDeliveryTTLMs,
	}); err != nil {
		return err
	}
	if err := s.flushOutbox(ctx); err != nil {
		s.logger.Debug("item state queued; immediate send deferred", "error", err)
	}
	s.flushLocalOutbox(ctx)
	return nil
}

// sendItemStateToItemGroups sends one user action to every still-active group
// the item has appeared in. Received state events never call this.
func (s *Service) sendItemStateToItemGroups(ctx context.Context, item localstore.Item, m itemstate.ItemState) error {
	var firstErr error
	for _, groupID := range item.Groups {
		if err := s.sendItemStateToGroup(ctx, groupID, m); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// resendItemStateOnGroupJoin replays the current winning state records (with
// their original action ids and lamports) to a group that was just added to
// the item's group union. It never re-sends content copies.
func (s *Service) resendItemStateOnGroupJoin(ctx context.Context, originDevice, originID, groupID []byte) error {
	st, err := s.store.GetItemState(ctx, originDevice, originID)
	if errors.Is(err, localstore.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	var firstErr error
	send := func(m itemstate.ItemState) {
		m.OriginDevice = append([]byte(nil), originDevice...)
		m.OriginID = append([]byte(nil), originID...)
		if err := s.sendItemStateToGroup(ctx, groupID, m); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if st.PinLamport > 0 && len(st.PinAction) == 16 {
		op := itemstate.OpUnpin
		if st.Pinned {
			op = itemstate.OpPin
		}
		send(itemstate.ItemState{Op: op, Lamport: st.PinLamport, Actor: append([]byte(nil), st.PinActor...), ActionID: append([]byte(nil), st.PinAction...)})
	}
	if st.Deleted && len(st.DeleteAction) == 16 {
		send(itemstate.ItemState{Op: itemstate.OpDelete, Lamport: st.DeleteLamport, Actor: append([]byte(nil), st.DeleteActor...), ActionID: append([]byte(nil), st.DeleteAction...)})
	}
	return firstErr
}

// applyPendingItemStates applies state events that arrived before content.
func (s *Service) applyPendingItemStates(ctx context.Context, originDevice, originID []byte, nowMs int64) error {
	pending, err := s.store.ListPendingItemStates(ctx, originDevice, originID, nowMs)
	if err != nil {
		return err
	}
	item, err := s.store.GetItem(ctx, originDevice, originID)
	if err != nil {
		return nil
	}
	groups := make(map[string]struct{}, len(item.Groups))
	for _, g := range item.Groups {
		groups[string(g)] = struct{}{}
	}
	for _, p := range pending {
		if _, ok := groups[string(p.GroupID)]; !ok {
			continue
		}
		m, err := itemstate.Decode(p.Body)
		if err != nil {
			_ = s.store.DeletePendingItemState(ctx, p.GroupID, p.OriginDevice, p.OriginID, p.ActionID)
			continue
		}
		if _, err := s.applyItemState(ctx, originDevice, originID, p.Body, nowMs); err != nil {
			return err
		}
		_ = m
		_ = s.store.DeletePendingItemState(ctx, p.GroupID, p.OriginDevice, p.OriginID, p.ActionID)
	}
	return nil
}

// applyItemState merges one decoded state body into the item's persistent
// state. It never forwards the state to any other group (invariant 6).
func (s *Service) applyItemState(ctx context.Context, originDevice, originID, body []byte, nowMs int64) (bool, error) {
	// RecordItemAction and the state read/merge/write are one logical
	// transition. Serializing them prevents concurrent pin/delete deliveries
	// from overwriting each other (and from resurrecting a deleted item) after
	// their action ids have already been recorded.
	s.itemStateMu.Lock()
	defer s.itemStateMu.Unlock()
	m, err := itemstate.Decode(body)
	if err != nil {
		return false, err
	}
	recorded, err := s.store.RecordItemAction(ctx, originDevice, originID, m.ActionID, nowMs)
	if err != nil {
		return false, err
	}
	if !recorded {
		return false, nil
	}
	st, err := s.store.GetItemState(ctx, originDevice, originID)
	if err != nil && !errors.Is(err, localstore.ErrNotFound) {
		return false, err
	}
	if errors.Is(err, localstore.ErrNotFound) {
		st = localstore.ItemState{OriginDevice: originDevice, OriginID: originID}
	}
	merged := mergeItemState(st, m)
	merged.OriginDevice, merged.OriginID = originDevice, originID
	merged.UpdatedAtMs = nowMs
	if err := s.store.PutItemState(ctx, merged); err != nil {
		return false, err
	}
	if merged.Deleted {
		if err := s.store.PutTombstone(ctx, originDevice, originID, nowMs+tombstoneTTLMs); err != nil {
			return false, err
		}
		// Delete removes the local history row (UI view) but keeps the item
		// row, state and tombstone for late copies and state catch-up.
		if err := s.deleteItemEventRow(ctx, originDevice, originID); err != nil && !errors.Is(err, localstore.ErrNotFound) {
			return false, err
		}
	}
	// Keep the local history view's pin flag aligned for both local and remote
	// state actions.
	if evID, err := s.itemEventID(ctx, originDevice, originID); err == nil {
		if u, err := uuid.Parse(evID); err == nil {
			_, _ = s.store.SetPinned(ctx, u.String(), merged.Pinned)
		}
	}
	if s.onClipControl != nil {
		s.onClipControl()
	}
	if s.onTransferChanged != nil {
		if item, itemErr := s.store.GetItem(ctx, originDevice, originID); itemErr == nil {
			if _, transferErr := s.store.GetTransfer(ctx, item.EventID); transferErr == nil {
				s.onTransferChanged()
			}
		}
	}
	return true, nil
}

func (s *Service) itemEventID(ctx context.Context, originDevice, originID []byte) (string, error) {
	it, err := s.store.GetItem(ctx, originDevice, originID)
	if err != nil {
		return "", err
	}
	u, err := uuid.FromBytes(it.EventID)
	if err != nil {
		return "", err
	}
	return u.String(), nil
}

func (s *Service) deleteItemEventRow(ctx context.Context, originDevice, originID []byte) error {
	item, err := s.store.GetItem(ctx, originDevice, originID)
	if err != nil {
		return err
	}
	// File items share the item table but have no clipboard-history row. Their
	// transfer rows stay intact; GetFileHistory hides items whose deleted bit
	// is set, so the file remains on disk while leaving the history view.
	if _, transferErr := s.store.GetTransfer(ctx, item.EventID); transferErr == nil {
		return nil
	}
	id, err := s.itemEventID(ctx, originDevice, originID)
	if err != nil {
		return err
	}
	if err := s.store.DeleteEvent(ctx, id); err != nil && !errors.Is(err, localstore.ErrNotFound) {
		return err
	}
	return nil
}

// handleItemStateEnvelope verifies and applies one MsgItemState. Received
// state is applied to the item only; it is never re-broadcast to another group.
func (s *Service) handleItemStateEnvelope(ctx context.Context, client hubClient, env envelope.Envelope, key []byte, peer localstore.Peer) error {
	opened, err := env.Open(key, ed25519.PublicKey(peer.IDPub))
	if err != nil {
		return s.settleUnusable(ctx, client, env.MsgID, "ItemState verification failed")
	}
	m, err := itemstate.Decode(opened.MsgBytes)
	if err != nil {
		return s.settleUnusable(ctx, client, env.MsgID, "malformed ItemState")
	}
	// A device may replay another device's winning record to a newly joined
	// group (design §9.4). In that case the envelope sender is the replaying
	// member while actor still names the device that performed the action;
	// actor therefore cannot be required to equal the envelope sender.
	if len(m.Actor) == 0 {
		m.Actor = append([]byte(nil), env.Sender...)
	}
	nowMs := s.now().UnixMilli()
	// Message replay window is per group.
	seen, err := s.store.HasGroupSeen(ctx, env.GroupID, env.MsgID, nowMs)
	if err != nil {
		return err
	}
	if seen {
		return s.sendDeliveredAck(ctx, client, env.MsgID)
	}
	markSeen := func() error {
		// Record seen only after the durable pending/apply write. If that write
		// fails, a retry must be processed rather than swallowed by the replay
		// window; action_id deduplication keeps a successful retry harmless.
		return s.store.RecordGroupSeen(ctx, env.GroupID, env.MsgID, nowMs, nowMs+localstoreSeenTTLMs)
	}
	originDevice := m.OriginDevice
	if len(originDevice) == 0 {
		originDevice = env.Sender
	}
	pendingExpiresAtMs := nowMs + clipDeliveryTTLMs
	if env.TTLMs > 0 {
		envelopeExpiresAtMs := env.SentAtMs + int64(env.TTLMs)
		if envelopeExpiresAtMs < pendingExpiresAtMs {
			pendingExpiresAtMs = envelopeExpiresAtMs
		}
	}
	item, err := s.store.GetItem(ctx, originDevice, m.OriginID)
	if err != nil {
		if !errors.Is(err, localstore.ErrNotFound) {
			return err
		}
		// Unknown item: keep the state event pending until its content copy
		// arrives. A state event never widens item.groups.
		body, encErr := m.Encode()
		if encErr != nil {
			return s.settleUnusable(ctx, client, env.MsgID, "malformed ItemState")
		}
		if err := s.store.PutPendingItemState(ctx, localstore.PendingItemState{
			GroupID: append([]byte(nil), env.GroupID...), OriginDevice: originDevice, OriginID: m.OriginID,
			ActionID: m.ActionID, Body: body, ExpiresAtMs: pendingExpiresAtMs,
		}); err != nil {
			return err
		}
		if err := markSeen(); err != nil {
			return err
		}
		return s.sendDeliveredAck(ctx, client, env.MsgID)
	}
	// The state event is only actionable for groups this item has already
	// appeared in. Otherwise keep it pending until that group's copy lands.
	inGroup := false
	for _, g := range item.Groups {
		if bytes.Equal(g, env.GroupID) {
			inGroup = true
			break
		}
	}
	if !inGroup {
		body, encErr := m.Encode()
		if encErr != nil {
			return s.settleUnusable(ctx, client, env.MsgID, "malformed ItemState")
		}
		if err := s.store.PutPendingItemState(ctx, localstore.PendingItemState{
			GroupID: append([]byte(nil), env.GroupID...), OriginDevice: originDevice, OriginID: m.OriginID,
			ActionID: m.ActionID, Body: body, ExpiresAtMs: pendingExpiresAtMs,
		}); err != nil {
			return err
		}
		if err := markSeen(); err != nil {
			return err
		}
		return s.sendDeliveredAck(ctx, client, env.MsgID)
	}
	body, err := m.Encode()
	if err != nil {
		return err
	}
	if _, err := s.applyItemState(ctx, originDevice, m.OriginID, body, nowMs); err != nil {
		return err
	}
	if err := markSeen(); err != nil {
		return err
	}
	return s.sendDeliveredAck(ctx, client, env.MsgID)
}

// localstoreSeenTTLMs mirrors clipboard.DefaultSeenTTLMs (8 days).
const localstoreSeenTTLMs int64 = 8 * 24 * 60 * 60 * 1000

// itemStateLocalAction builds and applies one local ItemState action, then
// fans the resulting state event out to item.groups.
func (s *Service) itemStateLocalAction(ctx context.Context, eventID string, op itemstate.Op) error {
	u, err := uuid.Parse(eventID)
	if err != nil {
		return err
	}
	item, err := s.store.GetItemByEventID(ctx, u[:])
	if err != nil {
		return err
	}
	return s.itemStateLocalActionForItem(ctx, item.OriginDevice, item.OriginID, op)
}

func (s *Service) itemStateLocalActionForItem(ctx context.Context, originDevice, originID []byte, op itemstate.Op) error {
	if _, err := s.store.GetItem(ctx, originDevice, originID); err != nil {
		return err
	}
	st, err := s.store.GetItemState(ctx, originDevice, originID)
	if err != nil && !errors.Is(err, localstore.ErrNotFound) {
		return err
	}
	lamport := st.MaxLamport + 1
	actionID, err := ids.RandomID(16)
	if err != nil {
		return err
	}
	nowMs := s.now().UnixMilli()
	m := itemstate.ItemState{
		OriginID: append([]byte(nil), originID...), OriginDevice: append([]byte(nil), originDevice...),
		Op: op, Lamport: lamport, Actor: append([]byte(nil), s.identity.DeviceID...), ActionID: actionID,
	}
	body, err := m.Encode()
	if err != nil {
		return err
	}
	if _, err := s.applyItemState(ctx, originDevice, originID, body, nowMs); err != nil {
		return err
	}
	item, err := s.store.GetItem(ctx, originDevice, originID)
	if err != nil {
		return err
	}
	return s.sendItemStateToItemGroups(ctx, item, m)
}

// SendItemState is exposed for tests/tools; it never accepts a group list from
// wire data.
func (s *Service) sendItemState(ctx context.Context, originDevice, originID []byte, m itemstate.ItemState) error {
	item, err := s.store.GetItem(ctx, originDevice, originID)
	if err != nil {
		return fmt.Errorf("service: item: %w", err)
	}
	return s.sendItemStateToItemGroups(ctx, item, m)
}

// handleExistingItemContent applies the item-level idempotence rule to a
// content copy whose (origin_device, origin_id) already exists. It only unions
// the group id (and optionally replays current state to that group); content,
// history row and clipboard are never touched again. The bool result reports
// whether the copy was fully handled.
func (s *Service) handleExistingItemContent(ctx context.Context, client hubClient, env envelope.Envelope,
	clip clipboard.ClipPut, key []byte, nowMs int64) (bool, error) {
	item, err := s.store.GetItem(ctx, clip.Origin, clip.OriginID)
	if errors.Is(err, localstore.ErrNotFound) {
		expires, ok, terr := s.store.GetTombstone(ctx, clip.Origin, clip.OriginID)
		if terr != nil {
			return false, terr
		}
		if ok && expires > nowMs {
			_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
			added, aerr := s.store.AddItemGroup(ctx, clip.Origin, clip.OriginID, env.GroupID, nowMs)
			if aerr != nil {
				return false, aerr
			}
			if added {
				if rerr := s.resendItemStateOnGroupJoin(ctx, clip.Origin, clip.OriginID, env.GroupID); rerr != nil {
					s.logger.Debug("resend state to tombstoned item group failed", "error", rerr)
				}
			}
			return true, s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
				"item was deleted", 0)
		}
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if len(item.ContentID) == 32 && !bytes.Equal(item.ContentID, clip.ContentID) {
		_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
		return true, s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckRejected,
			"content_id mismatch for existing item", 0)
	}
	_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
	added, err := s.store.AddItemGroup(ctx, clip.Origin, clip.OriginID, env.GroupID, nowMs)
	if err != nil {
		return false, err
	}
	if added {
		// A state event for this group may have arrived before the content
		// copy that makes the group actionable. Apply it before replaying the
		// merged state back to the group.
		if perr := s.applyPendingItemStates(ctx, clip.Origin, clip.OriginID, nowMs); perr != nil {
			return false, perr
		}
		item, err = s.store.GetItem(ctx, clip.Origin, clip.OriginID)
		if err != nil {
			return false, err
		}
		if rerr := s.resendItemStateOnGroupJoin(ctx, clip.Origin, clip.OriginID, env.GroupID); rerr != nil {
			s.logger.Debug("resend state on group join failed", "error", rerr)
		}
	}
	if item.Deleted {
		return true, s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
			"item was deleted", 0)
	}
	result, reason, appliedAtMs, _, err := s.clipAckOutcomeForStoredClip(ctx, clip)
	if err != nil {
		return false, err
	}
	return true, s.completeClipEnvelope(ctx, client, env, clip, key, result, reason, appliedAtMs)
}

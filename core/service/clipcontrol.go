package service

import (
	"context"
	"fmt"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/itemstate"
	"github.com/liaozzzzzz/necto/core/localstore"
)

// SetPinned updates the local item and broadcasts a per-item ItemState pin or
// unpin action to every group recorded in item.groups. The local change is
// kept even if the broadcast cannot be queued; the returned error reports that
// remote groups were not notified.
func (s *Service) SetPinned(ctx context.Context, eventID string, pinned bool) (localstore.Event, error) {
	u, err := uuid.Parse(eventID)
	if err != nil {
		return localstore.Event{}, err
	}
	ev, err := s.store.SetPinned(ctx, eventID, pinned)
	if err != nil {
		return ev, err
	}
	op := itemstate.OpUnpin
	if pinned {
		op = itemstate.OpPin
	}
	if err := s.itemStateLocalAction(ctx, eventID, op); err != nil {
		return ev, fmt.Errorf("service: pin saved locally but state broadcast not queued: %w", err)
	}
	// A local state action has already updated the state table; refresh the
	// returned local event so pinned matches.
	if got, getErr := s.store.GetEvent(ctx, u.String()); getErr == nil {
		ev = got.Event
	}
	if s.onClipControl != nil {
		s.onClipControl()
	}
	return ev, nil
}

// DeleteClipboardEvent removes the local history row immediately and records a
// permanent delete tombstone, then broadcasts an ItemState delete to every
// group the item appeared in. Clear-history and retention pruning stay local.
func (s *Service) DeleteClipboardEvent(ctx context.Context, eventID string) error {
	u, err := uuid.Parse(eventID)
	if err != nil {
		return err
	}
	// Capture the item identity before the event row disappears.
	item, itemErr := s.store.GetItemByEventID(ctx, u[:])
	if err := s.store.DeleteEvent(ctx, eventID); err != nil {
		return err
	}
	if itemErr != nil {
		// Legacy event without an item row: keep the local delete only.
		if s.onClipControl != nil {
			s.onClipControl()
		}
		return nil
	}
	st, err := s.store.GetItemState(ctx, item.OriginDevice, item.OriginID)
	if err != nil {
		return err
	}
	lamport := st.MaxLamport + 1
	actionID, err := uuid.NewRandom()
	if err != nil {
		return err
	}
	m := itemstate.ItemState{
		OriginID: append([]byte(nil), item.OriginID...), OriginDevice: append([]byte(nil), item.OriginDevice...),
		Op: itemstate.OpDelete, Lamport: lamport, Actor: append([]byte(nil), s.identity.DeviceID...),
		ActionID: append([]byte(nil), actionID[:]...),
	}
	body, err := m.Encode()
	if err != nil {
		return err
	}
	nowMs := s.now().UnixMilli()
	if _, err := s.applyItemState(ctx, item.OriginDevice, item.OriginID, body, nowMs, false); err != nil {
		return err
	}
	item, err = s.store.GetItem(ctx, item.OriginDevice, item.OriginID)
	if err != nil {
		return err
	}
	if err := s.sendItemStateToItemGroups(ctx, item, m); err != nil {
		return fmt.Errorf("service: event deleted locally but state broadcast not queued: %w", err)
	}
	if s.onClipControl != nil {
		s.onClipControl()
	}
	return nil
}

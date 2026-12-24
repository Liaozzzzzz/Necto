package service

import (
	"context"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/protocol"
)

// deliveryContentType maps a local clipboard event to the seven-category
// permission class. Large rich clips keep their kind even when the local
// content row no longer has an inline payload.
func (s *Service) deliveryContentType(ctx context.Context, eventID []byte) (protocol.ContentType, bool) {
	u, err := uuid.FromBytes(eventID)
	if err != nil {
		return protocol.ContentTypeText, false
	}
	kind, inline, err := s.store.GetEventContent(ctx, u.String())
	if err != nil {
		return protocol.ContentTypeText, false
	}
	return protocol.ContentTypeForClip(protocol.ClipKind(kind), inline), true
}

// reconcilePendingDeliveriesForPeer cancels content that has not been
// delivered yet after either side's permissions are narrowed. Retrying the
// original signed envelope would bypass the new consent: the send preflight
// only ran when the event was created.
func (s *Service) reconcilePendingDeliveriesForPeer(ctx context.Context, peerID []byte) error {
	rows, err := s.store.PendingDeliveriesForPeer(ctx, peerID)
	if err != nil {
		return err
	}
	changed := false
	nowMs := s.now().UnixMilli()
	for _, row := range rows {
		contentType, ok := s.deliveryContentType(ctx, row.EventID)
		if !ok {
			continue
		}
		allowed, reason, err := s.contentSendAllowed(ctx, peerID, contentType)
		if err != nil {
			return err
		}
		if allowed {
			continue
		}
		acked, err := s.store.AckDelivery(ctx, row.EventID, peerID, 4, reason, nowMs)
		if err != nil {
			return err
		}
		if acked {
			changed = true
		}
	}
	if changed && s.onDeliveryChanged != nil {
		s.onDeliveryChanged()
	}
	return nil
}

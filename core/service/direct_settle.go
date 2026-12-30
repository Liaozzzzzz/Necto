package service

import (
	"context"

	"github.com/liaozzzzzz/necto/core/localstore"
)

// FailDirectDelivery settles the local ledger for an envelope that a LAN peer
// explicitly discarded over a direct session (its DeliveredAck for an unusable
// envelope). Without this the LAN fallback worker keeps re-dialling the peer
// for every retry tick until the delivery row expires, because a direct
// DeliveredAck is otherwise indistinguishable from "no answer yet".
func (s *Service) FailDirectDelivery(ctx context.Context, msgID []byte, reason string) error {
	if err := s.store.FailOutbox(ctx, msgID, reason); err != nil && !isNotFoundErr(err) {
		return err
	}
	if _, err := s.store.FailDeliveriesByMessage(ctx, msgID, reason, s.now().UnixMilli()); err != nil &&
		!isNotFoundErr(err) {
		return err
	}
	if s.onDeliveryChanged != nil {
		s.onDeliveryChanged()
	}
	return nil
}

func isNotFoundErr(err error) bool {
	return err == localstore.ErrOutboxNotFound || err == localstore.ErrNotFound
}

package service

import (
	"context"
	"testing"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// A transient hub refusal (storage busy, quota) must keep the delivery
// pending for a later retry; only a permanent refusal may fail it.
func TestEnvelopeRejectRetryability(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := make([]byte, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)

	ctx := context.Background()
	ev, err := a.svc.PublishText(ctx, "queued while offline")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := a.svc.EventDeliveries(ctx, ev.ID)
	if err != nil || len(rows) != 1 || len(rows[0].MsgID) == 0 {
		t.Fatalf("deliveries = %+v, %v", rows, err)
	}
	msgID := rows[0].MsgID
	reject := func(code protocol.ErrorCode, reason string) error {
		return a.svc.handleControl(ctx, &countingHubClient{}, frame.Control{
			Type: protocol.MsgEnvelopeReject,
			Msg:  map[uint8]any{1: msgID, 2: uint64(code), 3: reason},
		})
	}
	if err := reject(protocol.ErrInternal, "database is busy"); err != nil {
		t.Fatal(err)
	}
	entry, err := a.ls.GetOutbox(ctx, msgID)
	if err != nil || entry.State != localstore.OutboxPending {
		t.Fatalf("transient reject changed the outbox row: %+v, %v", entry, err)
	}
	rows, _ = a.svc.EventDeliveries(ctx, ev.ID)
	if rows[0].State.Terminal() {
		t.Fatalf("transient reject made the delivery terminal: %+v", rows[0])
	}
	if err := reject(protocol.ErrNotMember, "not a member"); err != nil {
		t.Fatal(err)
	}
	rows, _ = a.svc.EventDeliveries(ctx, ev.ID)
	if rows[0].State != localstore.DeliveryFailed {
		t.Fatalf("permanent reject delivery state = %v, want failed", rows[0].State)
	}
}

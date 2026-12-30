package service

import (
	"bytes"
	"context"
	cryptorand "crypto/rand"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	clipsync "github.com/liaozzzzzz/necto/core/sync"
)

func deliveryStates(rows []localstore.Delivery) map[string]localstore.DeliveryState {
	out := make(map[string]localstore.DeliveryState, len(rows))
	for _, row := range rows {
		out[string(row.PeerID)] = row.State
	}
	return out
}

func TestClipAckPerRecipientDeliveryLedger(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	addHubMember(t, h, cID, "C")
	key := bytes.Repeat([]byte{0x66}, 32)
	deliveryChanges := make(chan struct{}, 4)
	a := newDevice(t, h, aID, nil, key, func(o *Options) {
		o.OnDeliveryChanged = func() {
			select {
			case deliveryChanges <- struct{}{}:
			default:
			}
		}
	})
	b := newDevice(t, h, bID, nil, key)
	c := newDevice(t, h, cID, nil, key)
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 2
	}, "A to learn its two recipients")

	ev, err := a.svc.PublishText(ctx, "fanout text")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := a.svc.EventDeliveries(ctx, ev.ID)
	if err != nil || len(rows) != 2 {
		t.Fatalf("initial delivery ledger = %+v, %v", rows, err)
	}
	for _, row := range rows {
		if row.State.Terminal() || row.MsgID == nil || row.Attempts != 0 {
			t.Fatalf("initial delivery row = %+v", row)
		}
	}

	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitApplied(t, b.applied, "fanout text")
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		if err != nil || len(rows) != 2 {
			return false
		}
		states := deliveryStates(rows)
		return states[string(bID.DeviceID)] == localstore.DeliveryAcked &&
			(states[string(cID.DeviceID)] == localstore.DeliverySent ||
				states[string(cID.DeviceID)] == localstore.DeliveryQueued)
	}, "A to mark B acked while C remains pending")

	stopC := startService(t, c.svc)
	defer stopC()
	waitConnected(t, c.svc)
	waitApplied(t, c.applied, "fanout text")
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		if err != nil || len(rows) != 2 {
			return false
		}
		states := deliveryStates(rows)
		return states[string(bID.DeviceID)] == localstore.DeliveryAcked &&
			states[string(cID.DeviceID)] == localstore.DeliveryAcked
	}, "A to receive ClipAck from both recipients")
	waitFor(t, func() bool { return len(deliveryChanges) >= 2 },
		"A delivery-change callback for both ClipAcks")

	// The receiver's ledger is not confused with its own sender-side history.
	for _, d := range []*device{b, c} {
		list, err := d.ls.List(ctx, localstore.HistoryQuery{})
		if err != nil || len(list) != 1 || list[0].Preview != "fanout text" {
			t.Fatalf("recipient history = %+v, %v", list, err)
		}
	}
}

func TestClipAckUsesOriginIDForDeliveryLookup(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	key := bytes.Repeat([]byte{0x68}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	ev, err := a.svc.PublishText(ctx, "ack by item identity")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := a.svc.EventDeliveries(ctx, ev.ID)
	if err != nil || len(rows) != 1 {
		t.Fatalf("initial deliveries = %+v, %v", rows, err)
	}
	nowMs := time.Now().UnixMilli()
	ack := clipboard.ClipAck{
		// Deliberately not the local event id: origin_id must identify the item.
		EventID:     bytes.Repeat([]byte{0xfe}, 16),
		Origin:      aID.DeviceID,
		OriginID:    eventOriginID(ev),
		Seq:         ev.Seq,
		Result:      clipboard.AckApplied,
		AppliedAtMs: nowMs,
	}
	msgID, err := ids.NewMsgID(nowMs)
	if err != nil {
		t.Fatal(err)
	}
	env, err := clipsync.SealClipAck(envelope.Header{
		Version: envelope.Version, GroupID: h.rt.GroupID(), Epoch: h.rt.Epoch(),
		Sender: bID.DeviceID, MsgID: msgID, SentAtMs: nowMs, TTLMs: 0,
		Recipients: [][]byte{aID.DeviceID}, BodyType: protocol.MsgClipAck,
	}, key, bID.Ed25519Private, ack, cryptorand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	peer, err := a.ls.GetMember(ctx, h.rt.GroupID(), bID.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.svc.handleClipAckEnvelope(ctx, &countingHubClient{}, env, key, peer); err != nil {
		t.Fatal(err)
	}
	rows, err = a.svc.EventDeliveries(ctx, ev.ID)
	if err != nil || len(rows) != 1 || rows[0].State != localstore.DeliveryAcked {
		t.Fatalf("origin-id ack did not settle the delivery: %+v, %v", rows, err)
	}
}

func TestClipAckFailureAndSkippedOutcomes(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	addHubMember(t, h, cID, "C")
	key := bytes.Repeat([]byte{0x67}, 32)
	a := newDevice(t, h, aID, nil, key)
	failApply := func(o *Options) {
		o.ApplyText = func(context.Context, string) error { return errors.New("clipboard busy") }
	}
	noApply := func(o *Options) { o.ApplyText = nil }
	b := newDevice(t, h, bID, nil, key, failApply)
	c := newDevice(t, h, cID, nil, key, noApply)
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 2
	}, "A to learn its two recipients")
	ev, err := a.svc.PublishText(ctx, "cannot apply")
	if err != nil {
		t.Fatal(err)
	}
	stopB := startService(t, b.svc)
	defer stopB()
	stopC := startService(t, c.svc)
	defer stopC()
	waitConnected(t, b.svc)
	waitConnected(t, c.svc)
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		if err != nil || len(rows) != 2 {
			return false
		}
		states := deliveryStates(rows)
		return states[string(bID.DeviceID)] == localstore.DeliveryFailed &&
			states[string(cID.DeviceID)] == localstore.DeliverySkipped
	}, "A to record failed and skipped ClipAck outcomes")
	rows, _ := a.svc.EventDeliveries(ctx, ev.ID)
	reasons := make(map[string]string)
	for _, row := range rows {
		reasons[string(row.PeerID)] = row.Reason
		if row.NextTryMs != 0 {
			t.Fatalf("terminal delivery still has next_try_ms: %+v", row)
		}
	}
	if reasons[string(bID.DeviceID)] != "clipboard apply failed" {
		t.Fatalf("failed reason = %q", reasons[string(bID.DeviceID)])
	}
	if reasons[string(cID.DeviceID)] != "no clipboard applier configured" {
		t.Fatalf("skipped reason = %q", reasons[string(cID.DeviceID)])
	}
	list, err := b.ls.List(ctx, localstore.HistoryQuery{})
	if err != nil || len(list) != 1 || list[0].ApplyState != 0 {
		t.Fatalf("failed apply history = %+v, %v", list, err)
	}
}

func TestRetryDeliveryRecoversDuplicateClipAck(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	key := bytes.Repeat([]byte{0x68}, 32)
	a := newDevice(t, h, aID, nil, key)
	b := newDevice(t, h, bID, nil, key)
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 1
	}, "A to learn B")
	ev, err := a.svc.PublishText(ctx, "retry me")
	if err != nil {
		t.Fatal(err)
	}
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitApplied(t, b.applied, "retry me")
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryAcked
	}, "first ClipAck to reach A")
	before, err := b.ls.ListOutbox(ctx, "clip_ack", 20)
	if err != nil || len(before) != 1 {
		t.Fatalf("B clip_ack outbox before retry = %d, %v", len(before), err)
	}

	// Manual retry resets A's ledger and re-offers the same signed envelope.
	// The hub re-pushes the duplicate and B must answer with another ClipAck
	// without applying the event to its clipboard twice.
	if err := a.svc.RetryDelivery(ctx, ev.ID, bID.DeviceID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		after, err := b.ls.ListOutbox(ctx, "clip_ack", 20)
		return err == nil && len(after) == 2
	}, "B to answer the duplicate envelope with a new ClipAck")
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryAcked
	}, "A to record the recovered ClipAck")
	select {
	case got := <-b.applied:
		t.Fatalf("duplicate ClipPut was applied again: %q", got)
	case <-time.After(80 * time.Millisecond):
	}
	if list, _ := b.ls.List(ctx, localstore.HistoryQuery{}); len(list) != 1 {
		t.Fatalf("duplicate delivery created %d events, want 1", len(list))
	}
}

func TestDeliveryAckIsReplayedAfterSenderReconnect(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	key := bytes.Repeat([]byte{0x69}, 32)
	a := newDevice(t, h, aID, nil, key)
	b := newDevice(t, h, bID, nil, key)
	stopA := startService(t, a.svc)
	activeA := true
	defer func() {
		if activeA {
			stopA()
		}
	}()
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 1
	}, "A to learn B")
	ev, err := a.svc.PublishText(ctx, "ack while offline")
	if err != nil {
		t.Fatal(err)
	}
	// Take A offline after the hub accepted its envelope but before B applies.
	waitFor(t, func() bool {
		entry, err := a.ls.GetOutbox(ctx, outboxMsgID(t, a, ctx, ev.ID))
		return err == nil && entry.State == localstore.OutboxAcked
	}, "hub to accept A's outbox envelope")
	stopA()
	activeA = false

	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitApplied(t, b.applied, "ack while offline")
	waitFor(t, func() bool {
		queued, err := h.st.ListQueuedEnvelopes(ctx, aID.DeviceID, time.Now().UnixMilli(), 10)
		return err == nil && len(queued) == 1
	}, "hub to queue B's ClipAck for offline A")
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State != localstore.DeliveryAcked
	}, "A's delivery to remain pending while offline")

	stopA = startService(t, a.svc)
	activeA = true
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryAcked
	}, "A to consume the queued ClipAck after reconnecting")
}

func outboxMsgID(t *testing.T, d *device, ctx context.Context, eventID string) []byte {
	t.Helper()
	rows, err := d.ls.DeliveriesForEvent(ctx, mustEventBytes(t, eventID))
	if err != nil || len(rows) != 1 {
		t.Fatalf("deliveries for %s = %+v, %v", eventID, rows, err)
	}
	return rows[0].MsgID
}

func mustEventBytes(t *testing.T, eventID string) []byte {
	t.Helper()
	u, err := uuid.Parse(eventID)
	if err != nil {
		t.Fatal(err)
	}
	return u[:]
}

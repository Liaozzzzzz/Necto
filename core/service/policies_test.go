package service

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestPeerReceivePermissionSkipsUpload(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x41}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	ctx := context.Background()
	deny := protocol.ContentMaskAll.Without(protocol.ContentTypeText)
	if _, err := b.svc.SetPeerPermissions(ctx, aID.DeviceID, protocol.ContentMaskAll, deny); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		p, err := a.svc.GetPeerPermissions(ctx, bID.DeviceID)
		return err == nil && !p.RemoteRecvMask.Allows(protocol.ContentTypeText)
	}, "sender to learn the receiver's receive policy")

	ev, err := a.svc.PublishText(ctx, "must not leave the sender")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := a.svc.EventDeliveries(ctx, ev.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].State != localstore.DeliveryRejected ||
		rows[0].Reason != protocol.ReceiveDisabledReason(protocol.ContentTypeText) {
		t.Fatalf("delivery rows = %+v, want one preflight receive-disabled rejection", rows)
	}
	select {
	case got := <-b.applied:
		t.Fatalf("receiver unexpectedly applied %q", got)
	case <-time.After(250 * time.Millisecond):
	}
}

func TestReceiverEnforcesPermissionAndRejectsStaleSender(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x42}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	ctx := context.Background()
	// Change only the receiver's local table: no policy envelope is sent, so
	// the sender still believes text is allowed and must be authoritatively
	// rejected by the receiver before storage or application.
	_, err := b.ls.SetLocalPeerPermissions(ctx, aID.DeviceID, protocol.ContentMaskAll,
		protocol.ContentMaskAll.Without(protocol.ContentTypeText), time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	ev, err := a.svc.PublishText(ctx, "stale sender, valid receiver rejection")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryRejected
	}, "sender to receive the receiver's explicit rejection")
	rows, _ := a.svc.EventDeliveries(ctx, ev.ID)
	if rows[0].Reason != protocol.ReceiveDisabledReason(protocol.ContentTypeText) {
		t.Fatalf("rejection reason = %q", rows[0].Reason)
	}
	list, err := b.ls.List(ctx, localstore.HistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 0 {
		t.Fatalf("rejected content was stored locally: %+v", list)
	}
}

func TestCatchUpDisabledRejectsOfflineBacklog(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x43}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)
	b.svc.SetCatchUpEnabled(false)
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)

	ctx := context.Background()
	ev, err := a.svc.PublishText(ctx, "missed while offline")
	if err != nil {
		t.Fatal(err)
	}
	// Let the hub queue the envelope for the offline recipient.
	time.Sleep(80 * time.Millisecond)
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryRejected &&
			rows[0].Reason == protocol.RejectReasonCatchUpDisabled
	}, "catch-up-disabled rejection to reach the sender")
	list, err := b.ls.List(ctx, localstore.HistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 0 {
		t.Fatalf("catch-up disabled still stored content: %+v", list)
	}
	select {
	case got := <-b.applied:
		t.Fatalf("catch-up disabled still applied %q", got)
	default:
	}
}

func TestClipboardCreatesOneEnvelopePerRecipientForLanFirstRouting(t *testing.T) {
	h := newTestHub(t)
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	addHubMember(t, h, cID, "Tablet")
	key := bytes.Repeat([]byte{0x44}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID, cID}, key, func(o *Options) {
		o.LANAvailable = func([][]byte) bool { return true }
	})
	ev, err := a.svc.PublishText(context.Background(), "one clip, two recipients")
	if err != nil {
		t.Fatal(err)
	}
	items, err := a.ls.PendingOutbox(context.Background(), time.Now().Add(time.Hour).UnixMilli(), 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 {
		t.Fatalf("pending outbox rows = %d, want one per recipient (2)", len(items))
	}
	seen := map[string]bool{}
	for _, item := range items {
		env, err := envelope.Decode(item.Payload)
		if err != nil {
			t.Fatal(err)
		}
		if len(env.Recipients) != 1 {
			t.Fatalf("per-recipient envelope has %d recipients", len(env.Recipients))
		}
		seen[string(env.Recipients[0])] = true
	}
	if !seen[string(bID.DeviceID)] || !seen[string(cID.DeviceID)] {
		t.Fatalf("per-recipient envelopes did not cover both peers: %v", seen)
	}
	rows, err := a.svc.EventDeliveries(context.Background(), ev.ID)
	if err != nil || len(rows) != 2 {
		t.Fatalf("deliveries = %+v, %v", rows, err)
	}
}

// A retry of an already-applied envelope must keep its original Applied
// outcome even after the receiver later forbids that content type. Policy
// checks used to run before dedupe, which turned the sender's ledger from
// "confirmed" to "rejected".
func TestRetryAfterPolicyChangeKeepsAppliedOutcome(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x44}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	ctx := context.Background()
	ev, err := a.svc.PublishText(ctx, "applied before policy flip")
	if err != nil {
		t.Fatal(err)
	}
	waitApplied(t, b.applied, "applied before policy flip")
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryAcked
	}, "first ClipAck to reach the sender")

	// Receiver now forbids text; the sender has not learned it yet.
	if _, err := b.ls.SetLocalPeerPermissions(ctx, aID.DeviceID, protocol.ContentMaskAll,
		protocol.ContentMaskAll.Without(protocol.ContentTypeText), time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := a.svc.RetryDelivery(ctx, ev.ID, bID.DeviceID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryAcked
	}, "retry to keep the applied outcome")
	select {
	case got := <-b.applied:
		t.Fatalf("retry applied the clip again: %q", got)
	case <-time.After(100 * time.Millisecond):
	}
}

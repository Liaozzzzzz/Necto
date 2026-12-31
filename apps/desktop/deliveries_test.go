//go:build windows || darwin

package main

import (
	"testing"

	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestDeliveryOutcomeMapping(t *testing.T) {
	got := []string{
		deliveryOutcomeForLocalState(localstore.DeliveryQueued, "", ""),
		deliveryOutcomeForLocalState(localstore.DeliverySent, "", ""),
		deliveryOutcomeForLocalState(localstore.DeliveryAcked, "", ""),
		deliveryOutcomeForLocalState(localstore.DeliverySkipped, "", ""),
		deliveryOutcomeForLocalState(localstore.DeliveryFailed, "", ""),
		deliveryOutcomeForLocalState(localstore.DeliveryStored, "", ""),
		deliveryOutcomeForLocalState(localstore.DeliveryRejected, "recipient_declined", ""),
	}
	want := []string{"pending", "sending", "delivered", "skipped", "failed", "delivered", "declined"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("outcome %d = %q, want %q", i, got[i], want[i])
		}
	}
	env := newAppTestEnv(t)
	rows, err := env.app.GetEventDeliveries("019b3dc0-0000-7000-8000-000000000001")
	if err != nil || len(rows) != 0 {
		t.Fatalf("no-service deliveries = %+v, %v", rows, err)
	}
	if err := env.app.RetryEventDelivery("019b3dc0-0000-7000-8000-000000000001", "00000000000000000000000000000000"); err == nil {
		t.Fatal("retry without a sync service succeeded")
	}
	if _, err := env.app.GetHistorySentTo("not-a-device-id", 10); err == nil {
		t.Fatal("invalid recipient filter id accepted")
	}
	historyRows, err := env.app.GetHistorySentTo("11111111111111111111111111111111", 10)
	if err != nil || len(historyRows) != 0 {
		t.Fatalf("no-service recipient history = %+v, %v", historyRows, err)
	}
}

func TestDeliveryCopiesAggregatePerDevice(t *testing.T) {
	peer := []byte("0123456789abcdef")
	groupA := make([]byte, 16)
	groupB := make([]byte, 16)
	groupA[0], groupB[0] = 1, 2
	rows := []localstore.Delivery{
		{PeerID: peer, GroupID: groupA, State: localstore.DeliveryFailed, LastError: "delivery retry window expired", Attempts: 3, ExpiresAtMs: 100},
		{PeerID: peer, GroupID: groupB, State: localstore.DeliveryStored, Attempts: 1, AckedAtMs: 90},
	}
	got := aggregateDeliveryCopies(hexID(peer), "Phone", rows)
	if got.State != "partial_expired" || got.RetryCount != 3 || got.AckedAtMs != 90 {
		t.Fatalf("aggregated delivery = %+v", got)
	}
	if len(got.Copies) != 2 || got.Copies[hexID(groupA)].State != "expired" ||
		got.Copies[hexID(groupB)].State != "delivered" {
		t.Fatalf("group copies = %+v", got.Copies)
	}

	rows = []localstore.Delivery{
		{PeerID: peer, GroupID: groupA, State: localstore.DeliveryFailed, LastError: "delivery retry window expired"},
		{PeerID: peer, GroupID: groupB, State: localstore.DeliveryFailed, LastError: "peer rejected"},
	}
	if got := aggregateDeliveryCopies(hexID(peer), "Phone", rows); got.State != "partial_expired" {
		t.Fatalf("expired + failed copies = %+v, want partial_expired", got)
	}
	rows = []localstore.Delivery{
		{PeerID: peer, GroupID: groupA, State: localstore.DeliveryAcked, Attempts: 2},
		{PeerID: peer, GroupID: groupB, State: localstore.DeliverySkipped, Attempts: 1},
	}
	if got := aggregateDeliveryCopies(hexID(peer), "Phone", rows); got.State != "delivered" {
		t.Fatalf("acked + skipped device state = %q, want delivered", got.State)
	}
	rows = []localstore.Delivery{
		{PeerID: peer, GroupID: groupA, State: localstore.DeliverySent},
		{PeerID: peer, GroupID: groupB, State: localstore.DeliveryQueued},
	}
	if got := aggregateDeliveryCopies(hexID(peer), "Phone", rows); got.State != "pending" {
		t.Fatalf("queued copy must keep the device pending, got %q", got.State)
	}
}

func TestFileDeliveryAggregationUsesLogicalRecipients(t *testing.T) {
	copies := map[string]DesktopDeliveryCopy{
		"group-a": {State: "delivered"},
		"group-b": {State: "failed", Reason: "retry_limit"},
	}
	if state, reason := aggregateFileDeliveryCopyStates(copies); state != "delivered" || reason != "" {
		t.Fatalf("delivered duplicate group copy = %q/%q, want delivered", state, reason)
	}
	if state, _ := aggregateFileDeliveryCopyStates(map[string]DesktopDeliveryCopy{
		"group-a": {State: "pending"},
		"group-b": {State: "sending"},
	}); state != "sending" {
		t.Fatalf("pending + sending group copies = %q, want sending", state)
	}
	targets := []DesktopFileTarget{
		{PeerID: "peer-a", State: "delivered"},
		{PeerID: "peer-b", State: "failed", Reason: "retry_limit"},
	}
	if state, reason := aggregateFileDeliveryTargets(targets); state != "partial_delivered" || reason != "" {
		t.Fatalf("mixed recipients = %q/%q, want partial_delivered", state, reason)
	}
	if state, _ := aggregateFileDeliveryTargets([]DesktopFileTarget{
		{PeerID: "peer-a", State: "delivered"},
		{PeerID: "peer-b", State: "sending"},
	}); state != "sending" {
		t.Fatalf("active recipient summary = %q, want sending", state)
	}
}

func TestChooseDeliveryRoutePrefersConnectedLAN(t *testing.T) {
	route, state := chooseDeliveryRoute([]desktopDeviceRoute{
		{Transport: "server", State: "connected"},
		{Transport: "lan", State: "discovered"},
	})
	if route != "server" || state != "connected" {
		t.Fatalf("a connected server route should beat a discovered LAN hint: %q/%q", route, state)
	}
	route, state = chooseDeliveryRoute([]desktopDeviceRoute{
		{Transport: "server", State: "connected"},
		{Transport: "lan", State: "connected"},
	})
	if route != "lan" || state != "connected" {
		t.Fatalf("connected LAN route = %q/%q", route, state)
	}
	if route, _ := chooseDeliveryRoute([]desktopDeviceRoute{{Transport: "lan", State: "unknown"}}); route != "" {
		t.Fatalf("unknown route should not be advertised: %q", route)
	}
}

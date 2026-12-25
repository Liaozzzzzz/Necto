//go:build windows || darwin

package main

import (
	"testing"

	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestDeliveryStateNames(t *testing.T) {
	got := []string{
		deliveryStateName(localstore.DeliveryQueued),
		deliveryStateName(localstore.DeliverySent),
		deliveryStateName(localstore.DeliveryAcked),
		deliveryStateName(localstore.DeliverySkipped),
		deliveryStateName(localstore.DeliveryFailed),
	}
	want := []string{"queued", "sent", "acked", "skipped", "failed"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("state %d = %q, want %q", i, got[i], want[i])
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
	rows := []localstore.Delivery{
		{PeerID: peer, State: localstore.DeliveryFailed, LastError: "delivery retry window expired", Attempts: 3, ExpiresAtMs: 100},
		{PeerID: peer, State: localstore.DeliveryAcked, Attempts: 1, AckedAtMs: 90},
	}
	got := aggregateDeliveryCopies(hexID(peer), "Phone", rows)
	if got.State != "partial_expired" || got.Attempts != 3 || got.AckedAtMs != 90 {
		t.Fatalf("aggregated delivery = %+v", got)
	}
	rows = []localstore.Delivery{
		{PeerID: peer, State: localstore.DeliveryFailed, LastError: "delivery retry window expired"},
		{PeerID: peer, State: localstore.DeliveryFailed, LastError: "peer rejected"},
	}
	if got := aggregateDeliveryCopies(hexID(peer), "Phone", rows); got.State != "partial_expired" {
		t.Fatalf("expired + failed copies = %+v, want partial_expired", got)
	}
	rows = []localstore.Delivery{
		{PeerID: peer, State: localstore.DeliveryAcked, Attempts: 2},
		{PeerID: peer, State: localstore.DeliverySkipped, Attempts: 1},
	}
	if got := aggregateDeliveryCopies(hexID(peer), "Phone", rows); got.State != "acked" {
		t.Fatalf("all-terminal device state = %q, want acked", got.State)
	}
	rows = []localstore.Delivery{
		{PeerID: peer, State: localstore.DeliverySent},
		{PeerID: peer, State: localstore.DeliveryAcked},
	}
	if got := aggregateDeliveryCopies(hexID(peer), "Phone", rows); got.State != "sent" {
		t.Fatalf("one pending copy must keep the device pending, got %q", got.State)
	}
}

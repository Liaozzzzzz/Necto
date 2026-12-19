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

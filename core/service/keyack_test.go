package service

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestOutgoingKeyGrantTrackingRetryAndOfflineReceiptReplay(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	addHubMember(t, h, cID, "C")
	oldKey := bytes.Repeat([]byte{0x5a}, 32)
	a := newDevice(t, h, aID, nil, oldKey)
	b := newDevice(t, h, bID, nil, oldKey)
	c := newDevice(t, h, cID, nil, oldKey)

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
		return err == nil && len(peers) == 2 && a.svc.MembersSynced()
	}, "A to learn B and C before rotating")

	if epoch, err := a.svc.Rotate(ctx, RotateOptions{}); err != nil || epoch != 2 {
		t.Fatalf("Rotate = %d, %v", epoch, err)
	}
	// B and C are offline, so both grants are durable and pending on A.
	summary, err := a.svc.KeyGrantDeliverySummary(ctx, 2)
	if err != nil || summary.Total != 2 || summary.Pending != 2 || summary.Acked != 0 {
		t.Fatalf("initial sender summary = %+v, %v", summary, err)
	}
	rows, err := a.svc.KeyGrantDeliveries(ctx, 2)
	if err != nil || len(rows) != 2 {
		t.Fatalf("sender ledger = %+v, %v", rows, err)
	}
	for _, row := range rows {
		if row.State != localstore.OutgoingKeyGrantPending || row.Attempts != 1 {
			t.Fatalf("pending grant after first send = %+v", row)
		}
	}

	// A retry with B still offline is idempotent and is counted. It also
	// exercises the hub's duplicate-grant path without any ack receipt yet.
	a.svc.retryPendingKeyGrants(ctx, true)
	rows, _ = a.svc.KeyGrantDeliveries(ctx, 2)
	for _, row := range rows {
		if row.Attempts != 2 || row.State != localstore.OutgoingKeyGrantPending {
			t.Fatalf("grant after retry = %+v", row)
		}
	}

	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		s, err := a.svc.KeyGrantDeliverySummary(ctx, 2)
		return err == nil && s.Acked == 1 && s.Pending == 1
	}, "A to observe B's KeyAck receipt")

	// Take A offline, let C join and acknowledge: the hub must retain the
	// receipt for A instead of dropping it with C's connection.
	stopA()
	activeA = false
	stopC := startService(t, c.svc)
	defer stopC()
	waitConnected(t, c.svc)
	waitFor(t, func() bool {
		remaining, err := h.st.ListPendingKeyGrants(ctx, cID.DeviceID, time.Now().UnixMilli(), 10)
		return err == nil && len(remaining) == 0
	}, "C to install epoch 2 and acknowledge its grant")
	waitFor(t, func() bool {
		r, err := h.st.ListPendingKeyAckReceipts(ctx, aID.DeviceID, 10)
		return err == nil && len(r) == 1
	}, "hub to retain C's ack receipt for offline A")
	waitFor(t, func() bool {
		s, err := a.svc.KeyGrantDeliverySummary(ctx, 2)
		return err == nil && s.Acked == 1 && s.Pending == 1
	}, "A to remain pending while offline")

	stopA = startService(t, a.svc)
	activeA = true
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		s, err := a.svc.KeyGrantDeliverySummary(ctx, 2)
		return err == nil && s.Total == 2 && s.Acked == 2 && s.Pending == 0 && s.Expired == 0
	}, "A to replay its receipts after reconnecting")
	rows, _ = a.svc.KeyGrantDeliveries(ctx, 2)
	for _, row := range rows {
		if row.State != localstore.OutgoingKeyGrantAcked || row.AckedAtMs == 0 {
			t.Fatalf("acked grant row = %+v", row)
		}
	}
	waitFor(t, func() bool {
		r, err := h.st.ListPendingKeyAckReceipts(ctx, aID.DeviceID, 10)
		return err == nil && len(r) == 0
	}, "hub receipts to be marked delivered")
}

func TestKeyGrantRetryDelayBackoff(t *testing.T) {
	base := 30 * time.Second
	for _, tc := range []struct {
		attempt int
		want    time.Duration
	}{
		{0, base},
		{1, base},
		{2, 2 * base},
		{3, 4 * base},
		{20, time.Hour},
	} {
		if got := keyGrantRetryDelay(base, tc.attempt); got != tc.want {
			t.Fatalf("keyGrantRetryDelay(%v, %d) = %v, want %v", base, tc.attempt, got, tc.want)
		}
	}
	if got := keyGrantRetryDelay(0, 1); got != base {
		t.Fatalf("zero base delay = %v, want %v", got, base)
	}
}

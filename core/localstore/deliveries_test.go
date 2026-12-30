package localstore

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
)

func TestDeliveryLifecycleAndAckResults(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	eventID := bytes.Repeat([]byte{0x31}, 16)
	msgID := bytes.Repeat([]byte{0x41}, 16)
	peerA := bytes.Repeat([]byte{0x51}, 16)
	peerB := bytes.Repeat([]byte{0x52}, 16)
	err := st.EnqueueOutboxWithDeliveries(ctx, OutboxEntry{
		MsgID: msgID, GroupID: bytes.Repeat([]byte{0x61}, 16), Kind: "clip",
		Payload: []byte{0xa1, 0x01, 0x02}, CreatedAtMs: 1000,
	}, eventID, [][]byte{peerA, peerB, peerA}, 1100, 5000)
	if err != nil {
		t.Fatal(err)
	}
	// Duplicate peers are collapsed; both rows begin queued.
	rows, err := st.DeliveriesForEvent(ctx, eventID)
	if err != nil || len(rows) != 2 || rows[0].State != DeliveryQueued {
		t.Fatalf("deliveries after enqueue = %+v, %v", rows, err)
	}
	if due, err := st.DueDeliveryMessages(ctx, 1099, 10); err != nil || len(due) != 0 {
		t.Fatalf("not-yet-due delivery messages = %x, %v", due, err)
	}
	due, err := st.DueDeliveryMessages(ctx, 1100, 10)
	if err != nil || len(due) != 1 || !bytes.Equal(due[0], msgID) {
		t.Fatalf("due delivery messages = %x, %v", due, err)
	}
	if n, err := st.MarkDeliveriesSent(ctx, msgID, 1200); err != nil || n != 2 {
		t.Fatalf("mark sent = %d, %v", n, err)
	}
	if n, err := st.DeferDeliveriesByMessage(ctx, msgID, 2000, "network down", 1500); err != nil || n != 2 {
		t.Fatalf("defer deliveries = %d, %v", n, err)
	}
	rows, _ = st.DeliveriesForEvent(ctx, eventID)
	if rows[0].State != DeliverySent || rows[0].Attempts != 1 || rows[0].LastError != "network down" || rows[0].NextTryMs != 2000 {
		t.Fatalf("delivery after retry = %+v", rows[0])
	}
	if changed, err := st.AckDelivery(ctx, eventID, bytes.Repeat([]byte{0x53}, 16), 0, "", 2100); err != nil || changed {
		t.Fatalf("ack for untargeted peer = %v, %v", changed, err)
	}
	if changed, err := st.AckDelivery(ctx, eventID, peerA, 0, "applied", 2100); err != nil || !changed {
		t.Fatalf("applied ack = %v, %v", changed, err)
	}
	if changed, err := st.AckDelivery(ctx, eventID, peerA, 0, "", 2200); err != nil || changed {
		t.Fatalf("duplicate ack = %v, %v", changed, err)
	}
	if changed, err := st.AckDelivery(ctx, eventID, peerB, 1, "sensitive", 2200); err != nil || !changed {
		t.Fatalf("skipped ack = %v, %v", changed, err)
	}
	rows, _ = st.DeliveriesForEvent(ctx, eventID)
	if rows[0].PeerID[0] != peerA[0] || rows[0].State != DeliveryAcked || rows[0].AckedAtMs != 2100 {
		t.Fatalf("acked row = %+v", rows[0])
	}
	if rows[1].State != DeliverySkipped || rows[1].Reason != "sensitive" || rows[1].AckedAtMs != 2200 {
		t.Fatalf("skipped row = %+v", rows[1])
	}
	if due, err := st.DueDeliveryMessages(ctx, 3000, 10); err != nil || len(due) != 0 {
		t.Fatalf("terminal rows still due: %x, %v", due, err)
	}
}

func TestDeliveryExpiryAndHubRejection(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	eventID := bytes.Repeat([]byte{0x32}, 16)
	msgID := bytes.Repeat([]byte{0x42}, 16)
	peer := bytes.Repeat([]byte{0x54}, 16)
	if err := st.EnqueueOutboxWithDeliveries(ctx, OutboxEntry{
		MsgID: msgID, GroupID: bytes.Repeat([]byte{0x62}, 16), Kind: "clip",
		Payload: []byte{0xa0}, CreatedAtMs: 1000,
	}, eventID, [][]byte{peer}, 1100, 2000); err != nil {
		t.Fatal(err)
	}
	if n, err := st.ExpireDeliveries(ctx, 2000); err != nil || n != 1 {
		t.Fatalf("expire deliveries = %d, %v", n, err)
	}
	rows, _ := st.DeliveriesForEvent(ctx, eventID)
	if rows[0].State != DeliveryExpired || rows[0].LastError == "" {
		t.Fatalf("expired delivery = %+v", rows[0])
	}
	if due, err := st.PendingDeliveryMessages(ctx, 2000, 10); err != nil || len(due) != 0 {
		t.Fatalf("expired message still pending: %x, %v", due, err)
	}

	event2 := bytes.Repeat([]byte{0x33}, 16)
	msg2 := bytes.Repeat([]byte{0x43}, 16)
	if err := st.EnqueueOutbox(ctx, OutboxEntry{
		MsgID: msg2, GroupID: bytes.Repeat([]byte{0x64}, 16), Kind: "clip",
		Payload: []byte{0xa0}, CreatedAtMs: 3000,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertDeliveries(ctx, event2, msg2, [][]byte{peer}, 3000, 3100, 9000); err != nil {
		t.Fatal(err)
	}
	if n, err := st.FailDeliveriesByMessage(ctx, msg2, "hub rejected", 3200); err != nil || n != 1 {
		t.Fatalf("fail deliveries = %d, %v", n, err)
	}
	rows, _ = st.DeliveriesForEvent(ctx, event2)
	if rows[0].State != DeliveryFailed || rows[0].LastError != "hub rejected" {
		t.Fatalf("rejected delivery = %+v", rows[0])
	}
	// Re-inserting the same event/peer must not reset a terminal row.
	if n, err := st.InsertDeliveries(ctx, event2, msg2, [][]byte{peer}, 3300, 3400, 9000); err != nil || n != 0 {
		t.Fatalf("reinsert terminal delivery = %d, %v", n, err)
	}
	rows, _ = st.DeliveriesForEvent(ctx, event2)
	if rows[0].State != DeliveryFailed {
		t.Fatalf("terminal delivery was reset: %+v", rows[0])
	}
}

func TestDeliveryUnknownResultIsFailed(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	eventID := bytes.Repeat([]byte{0x34}, 16)
	msgID := bytes.Repeat([]byte{0x44}, 16)
	peer := bytes.Repeat([]byte{0x55}, 16)
	if err := st.EnqueueOutbox(ctx, OutboxEntry{
		MsgID: msgID, GroupID: bytes.Repeat([]byte{0x65}, 16), Kind: "clip",
		Payload: []byte{0xa0}, CreatedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertDeliveries(ctx, eventID, msgID, [][]byte{peer}, 1000, 1100, 5000); err != nil {
		t.Fatal(err)
	}
	if changed, err := st.AckDelivery(ctx, eventID, peer, 99, "", 1200); err != nil || !changed {
		t.Fatalf("unknown result ack = %v, %v", changed, err)
	}
	rows, _ := st.DeliveriesForEvent(ctx, eventID)
	if rows[0].State != DeliveryFailed || rows[0].Reason != "unknown ClipAck result" {
		t.Fatalf("unknown result delivery = %+v", rows[0])
	}
}

func TestDeliveryStoredAckIsTerminal(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	eventID := bytes.Repeat([]byte{0x35}, 16)
	msgID := bytes.Repeat([]byte{0x45}, 16)
	peer := bytes.Repeat([]byte{0x56}, 16)
	if err := st.EnqueueOutboxWithDeliveries(ctx, OutboxEntry{
		MsgID: msgID, GroupID: bytes.Repeat([]byte{0x63}, 16), Kind: "clip",
		Payload: []byte{0xa0}, CreatedAtMs: 1000,
	}, eventID, [][]byte{peer}, 1100, 5000); err != nil {
		t.Fatal(err)
	}
	if changed, err := st.AckDelivery(ctx, eventID, peer, 3, "sensitive: stored", 1200); err != nil || !changed {
		t.Fatalf("stored ack = %v, %v", changed, err)
	}
	rows, err := st.DeliveriesForEvent(ctx, eventID)
	if err != nil || len(rows) != 1 {
		t.Fatalf("stored delivery rows = %+v, %v", rows, err)
	}
	if rows[0].State != DeliveryStored || !rows[0].State.Terminal() || rows[0].AckedAtMs != 1200 {
		t.Fatalf("stored delivery = %+v", rows[0])
	}
	if err := rows[0].Validate(); err != nil {
		t.Fatalf("stored delivery validation = %v", err)
	}
	if due, err := st.DueDeliveryMessages(ctx, 1300, 10); err != nil || len(due) != 0 {
		t.Fatalf("stored delivery still due: %x, %v", due, err)
	}
}

func TestListEventsSentToPeer(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	first, err := st.InsertText(ctx, "first", 1000)
	if err != nil {
		t.Fatal(err)
	}
	second, err := st.InsertText(ctx, "second", 2000)
	if err != nil {
		t.Fatal(err)
	}
	peerA := bytes.Repeat([]byte{0x61}, 16)
	peerB := bytes.Repeat([]byte{0x62}, 16)
	for i, ev := range []Event{first, second} {
		u, err := uuid.Parse(ev.ID)
		if err != nil {
			t.Fatal(err)
		}
		msgID := bytes.Repeat([]byte{byte(0x70 + i)}, 16)
		if err := st.EnqueueOutbox(ctx, OutboxEntry{
			MsgID: msgID, GroupID: bytes.Repeat([]byte{byte(0x80 + i)}, 16), Kind: "clip",
			Payload: []byte{0xa0}, CreatedAtMs: 3000,
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := st.InsertDeliveries(ctx, u[:], msgID, [][]byte{peerA}, 3000, 3100, 9000); err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			if _, err := st.InsertDeliveries(ctx, u[:], msgID, [][]byte{peerB}, 3000, 3100, 9000); err != nil {
				t.Fatal(err)
			}
		}
	}
	events, err := st.ListEventsSentTo(ctx, peerA, 10)
	if err != nil || len(events) != 2 || events[0].Preview != "second" || events[1].Preview != "first" {
		t.Fatalf("events sent to peer A = %+v, %v", events, err)
	}
	events, err = st.ListEventsSentTo(ctx, peerB, 10)
	if err != nil || len(events) != 1 || events[0].Preview != "first" {
		t.Fatalf("events sent to peer B = %+v, %v", events, err)
	}
	if _, err := st.ListEventsSentTo(ctx, []byte{1}, 10); err == nil {
		t.Fatal("short peer id accepted")
	}
}

func TestRetryRetryableDeliveryLeavesAckedGroupCopiesTerminal(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	eventID := bytes.Repeat([]byte{0x71}, 16)
	peer := bytes.Repeat([]byte{0x72}, 16)
	groupA := bytes.Repeat([]byte{0x73}, 16)
	groupB := bytes.Repeat([]byte{0x74}, 16)
	msgA := bytes.Repeat([]byte{0x75}, 16)
	msgB := bytes.Repeat([]byte{0x76}, 16)
	for _, m := range []struct {
		msgID   []byte
		groupID []byte
	}{{msgA, groupA}, {msgB, groupB}} {
		if err := st.EnqueueOutboxWithDeliveries(ctx, OutboxEntry{
			MsgID: m.msgID, GroupID: m.groupID, Kind: "clip", Payload: []byte{0xa0},
			CreatedAtMs: 1000,
		}, eventID, [][]byte{peer}, 1100, 5000); err != nil {
			t.Fatal(err)
		}
	}
	if changed, err := st.AckDeliveryForGroup(ctx, eventID, groupA, peer, 0, "", 1500); err != nil || !changed {
		t.Fatalf("ack group A = %v, %v", changed, err)
	}
	if n, err := st.FailDeliveriesByMessage(ctx, msgB, "delivery retry window expired", 2000); err != nil || n != 1 {
		t.Fatalf("fail group B = %d, %v", n, err)
	}
	if changed, err := st.RetryRetryableDelivery(ctx, eventID, peer, 3000, 3000, 9000); err != nil || !changed {
		t.Fatalf("retry delivery = %v, %v", changed, err)
	}
	rows, err := st.DeliveriesForEvent(ctx, eventID)
	if err != nil {
		t.Fatal(err)
	}
	states := make(map[string]DeliveryState, len(rows))
	for _, row := range rows {
		states[string(row.GroupID)] = row.State
	}
	if states[string(groupA)] != DeliveryAcked {
		t.Fatalf("acked group copy was reset: %+v", states)
	}
	if states[string(groupB)] != DeliveryQueued {
		t.Fatalf("failed group copy was not reset: %+v", states)
	}
}

func TestRetryRetryableDeliveryDoesNotReviveAnExpiredCopy(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	eventID := bytes.Repeat([]byte{0x81}, 16)
	msgID := bytes.Repeat([]byte{0x82}, 16)
	peer := bytes.Repeat([]byte{0x83}, 16)
	if err := st.EnqueueOutboxWithDeliveries(ctx, OutboxEntry{
		MsgID: msgID, GroupID: bytes.Repeat([]byte{0x84}, 16), Kind: "clip",
		Payload: []byte{0xa0}, CreatedAtMs: 1000,
	}, eventID, [][]byte{peer}, 1100, 2000); err != nil {
		t.Fatal(err)
	}
	if n, err := st.ExpireDeliveries(ctx, 2000); err != nil || n != 1 {
		t.Fatalf("expire deliveries = %d, %v", n, err)
	}
	changed, err := st.RetryRetryableDelivery(ctx, eventID, peer, 3000, 3000, 9000)
	if changed || !errors.Is(err, ErrNotFound) {
		t.Fatalf("manual retry revived an expired copy: changed=%v err=%v", changed, err)
	}
	rows, err := st.DeliveriesForEvent(ctx, eventID)
	if err != nil || len(rows) != 1 {
		t.Fatalf("expired rows = %+v, %v", rows, err)
	}
	if rows[0].State != DeliveryExpired || rows[0].ExpiresAtMs != 2000 {
		t.Fatalf("expired copy was rewritten: %+v", rows[0])
	}
}

func TestEventSentToDeviceReflectsDeliveryLedger(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	ev, err := st.InsertText(ctx, "sent to phone", 1000)
	if err != nil {
		t.Fatal(err)
	}
	if ev.SentToDevice {
		t.Fatal("a fresh local event already reported as sent to a device")
	}
	before, err := st.GetEvent(ctx, ev.ID)
	if err != nil || before.SentToDevice {
		t.Fatalf("event before delivery = %+v, %v", before, err)
	}
	eventID, err := uuid.Parse(ev.ID)
	if err != nil {
		t.Fatal(err)
	}
	peer := bytes.Repeat([]byte{0x51}, 16)
	msgID := bytes.Repeat([]byte{0x41}, 16)
	if err := st.EnqueueOutboxWithDeliveries(ctx, OutboxEntry{
		MsgID: msgID, GroupID: bytes.Repeat([]byte{0x61}, 16), Kind: "clip",
		Payload: []byte{0xa1, 0x01, 0x02}, CreatedAtMs: 1000,
	}, eventID[:], [][]byte{peer}, 1100, 5000); err != nil {
		t.Fatal(err)
	}
	list, err := st.List(ctx, HistoryQuery{})
	if err != nil || len(list) != 1 || !list[0].SentToDevice {
		t.Fatalf("listed event after delivery = %+v, %v", list, err)
	}
	after, err := st.GetEvent(ctx, ev.ID)
	if err != nil || !after.SentToDevice {
		t.Fatalf("event after delivery = %+v, %v", after, err)
	}
}

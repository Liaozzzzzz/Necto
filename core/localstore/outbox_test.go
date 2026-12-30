package localstore

import (
	"bytes"
	"context"
	"errors"
	"testing"
)

func outboxMsg(b byte) []byte {
	v := bytes.Repeat([]byte{b}, 16)
	return v
}

func TestOutboxEnqueueDeferAndAck(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	first := OutboxEntry{
		MsgID: outboxMsg(0x11), Kind: "clip", Payload: []byte("envelope one"),
		GroupID: outboxMsg(0x71), CreatedAtMs: 1000, State: OutboxPending,
	}
	secondNext := int64(3000)
	second := OutboxEntry{
		MsgID: outboxMsg(0x22), Kind: "clip", Payload: []byte("envelope two"),
		GroupID: outboxMsg(0x72), CreatedAtMs: 2000, State: OutboxPending, NextTryMs: &secondNext,
	}
	if err := st.EnqueueOutbox(ctx, first); err != nil {
		t.Fatal(err)
	}
	if err := st.EnqueueOutbox(ctx, second); err != nil {
		t.Fatal(err)
	}
	if err := st.EnqueueOutbox(ctx, first); err == nil {
		t.Fatal("duplicate outbox msg_id accepted")
	}
	got, err := st.GetOutbox(ctx, first.MsgID)
	if err != nil || got.Kind != "clip" || !bytes.Equal(got.Payload, first.Payload) ||
		got.State != OutboxPending || got.Attempts != 0 {
		t.Fatalf("GetOutbox = %+v, %v", got, err)
	}
	pending, err := st.PendingOutbox(ctx, 1500, 10)
	if err != nil || len(pending) != 1 || !bytes.Equal(pending[0].MsgID, first.MsgID) {
		t.Fatalf("pending at 1500 = %+v, %v", pending, err)
	}
	limited, err := st.PendingOutbox(ctx, 3000, 1)
	if err != nil || len(limited) != 1 || !bytes.Equal(limited[0].MsgID, first.MsgID) {
		t.Fatalf("limited pending = %+v, %v", limited, err)
	}
	if err := st.DeferOutbox(ctx, first.MsgID, 5000, "hub offline"); err != nil {
		t.Fatal(err)
	}
	got, _ = st.GetOutbox(ctx, first.MsgID)
	if got.Attempts != 1 || got.NextTryMs == nil || *got.NextTryMs != 5000 || got.LastError != "hub offline" {
		t.Fatalf("deferred outbox = %+v", got)
	}
	pending, _ = st.PendingOutbox(ctx, 4999, 10)
	if len(pending) != 1 || !bytes.Equal(pending[0].MsgID, second.MsgID) {
		t.Fatalf("pending before retry = %+v", pending)
	}
	pending, _ = st.PendingOutbox(ctx, 5000, 10)
	if len(pending) != 2 || !bytes.Equal(pending[0].MsgID, first.MsgID) ||
		!bytes.Equal(pending[1].MsgID, second.MsgID) {
		t.Fatalf("pending at retry = %+v", pending)
	}
	if err := st.AckOutbox(ctx, first.MsgID); err != nil {
		t.Fatal(err)
	}
	got, _ = st.GetOutbox(ctx, first.MsgID)
	if got.State != OutboxAcked {
		t.Fatalf("acked state = %d", got.State)
	}
	if err := st.DeferOutbox(ctx, first.MsgID, 7000, "late failure"); !errors.Is(err, ErrOutboxNotFound) {
		t.Fatalf("defer after ack error = %v", err)
	}
	got, _ = st.GetOutbox(ctx, first.MsgID)
	if got.State != OutboxAcked {
		t.Fatalf("defer resurrected acked outbox row: %+v", got)
	}
	pending, _ = st.PendingOutbox(ctx, 6000, 10)
	if len(pending) != 1 || !bytes.Equal(pending[0].MsgID, second.MsgID) {
		t.Fatalf("pending after ack = %+v", pending)
	}
	if err := st.AckOutbox(ctx, outboxMsg(0x99)); !errors.Is(err, ErrOutboxNotFound) {
		t.Fatalf("unknown ack error = %v", err)
	}
	if err := st.DeferOutbox(ctx, outboxMsg(0x99), 0, ""); !errors.Is(err, ErrOutboxNotFound) {
		t.Fatalf("unknown defer error = %v", err)
	}
}

func TestOutboxSendLeaseAndDuplicateAck(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	first := OutboxEntry{
		MsgID: outboxMsg(0x31), Kind: "clip", Payload: []byte("envelope one"),
		GroupID: outboxMsg(0x73), CreatedAtMs: 1000, State: OutboxPending,
	}
	second := OutboxEntry{
		MsgID: outboxMsg(0x32), Kind: "clip", Payload: []byte("envelope two"),
		GroupID: outboxMsg(0x74), CreatedAtMs: 2000, State: OutboxPending,
	}
	if err := st.EnqueueOutbox(ctx, first); err != nil {
		t.Fatal(err)
	}
	if err := st.EnqueueOutbox(ctx, second); err != nil {
		t.Fatal(err)
	}
	// A successful send leases the row until its ack timeout, so the next
	// pending query for another row's ack does not send it again.
	if err := st.DeferOutbox(ctx, first.MsgID, 5000, ""); err != nil {
		t.Fatal(err)
	}
	if n, err := st.CountOutboxAwaitingAck(ctx, 4999); err != nil || n != 1 {
		t.Fatalf("CountOutboxAwaitingAck before expiry = %d, %v", n, err)
	}
	if n, err := st.CountOutboxAwaitingAck(ctx, 5000); err != nil || n != 0 {
		t.Fatalf("CountOutboxAwaitingAck at expiry = %d, %v", n, err)
	}
	pending, err := st.PendingOutbox(ctx, 4999, 10)
	if err != nil || len(pending) != 1 || !bytes.Equal(pending[0].MsgID, second.MsgID) {
		t.Fatalf("pending before lease expiry = %+v, %v", pending, err)
	}
	if n, err := st.ResetOutboxSendLeases(ctx); err != nil || n != 1 {
		t.Fatalf("ResetOutboxSendLeases = %d, %v", n, err)
	}
	pending, err = st.PendingOutbox(ctx, 1000, 10)
	if err != nil || len(pending) != 2 {
		t.Fatalf("pending after clearing send leases = %+v, %v", pending, err)
	}
	if err := st.AckOutbox(ctx, first.MsgID); err != nil {
		t.Fatal(err)
	}
	if err := st.AckOutbox(ctx, first.MsgID); !errors.Is(err, ErrOutboxNotFound) {
		t.Fatalf("duplicate ack error = %v, want ErrOutboxNotFound", err)
	}
}

func TestOutboxValidation(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	bad := []OutboxEntry{
		{MsgID: []byte{1}, Kind: "clip", Payload: []byte{1}},
		{MsgID: outboxMsg(1), Kind: "", Payload: []byte{1}},
		{MsgID: outboxMsg(1), Kind: "clip", Payload: nil},
		{MsgID: outboxMsg(1), Kind: "clip", Payload: []byte{1}, State: 9},
	}
	for i, e := range bad {
		if err := st.EnqueueOutbox(ctx, e); err == nil {
			t.Errorf("invalid outbox %d accepted", i)
		}
	}
	for i, groupID := range [][]byte{nil, make([]byte, 16)} {
		if err := st.EnqueueOutbox(ctx, OutboxEntry{
			MsgID: outboxMsg(byte(0x91 + i)), GroupID: groupID, Kind: "clip",
			Payload: []byte{1}, CreatedAtMs: 1000, State: OutboxPending,
		}); err == nil {
			t.Errorf("zero/missing outbox group %d accepted", i)
		}
	}
	if _, err := st.GetOutbox(ctx, []byte{1}); err == nil {
		t.Fatal("short msg id accepted by GetOutbox")
	}
}

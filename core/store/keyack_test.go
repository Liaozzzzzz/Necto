package store

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
)

func TestKeyAckReceiptAndSenderRetryRearm(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	recipient, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	actor := memberID(0x77)
	g := testGrant(t, recipient)
	rec, _, err := st.EnqueueKeyGrant(ctx, g, actor, 1000, 5000)
	if err != nil {
		t.Fatal(err)
	}
	if r, err := st.ListPendingKeyAckReceipts(ctx, actor, 10); err != nil || len(r) != 0 {
		t.Fatalf("receipt before ack = %+v, %v", r, err)
	}
	if _, _, err := st.AckKeyGrantWithReceipt(ctx, memberID(0x88), rec.GrantID, rec.Epoch, 1100); !errors.Is(err, ErrInvalidEnvelope) {
		t.Fatalf("wrong-recipient ack error = %v", err)
	}
	if _, _, err := st.AckKeyGrantWithReceipt(ctx, recipient.DeviceID, rec.GrantID, rec.Epoch+1, 1100); !errors.Is(err, ErrInvalidEnvelope) {
		t.Fatalf("wrong-epoch ack error = %v", err)
	}
	receipt, changed, err := st.AckKeyGrantWithReceipt(ctx, recipient.DeviceID, rec.GrantID, rec.Epoch, 1200)
	if err != nil || !changed || !bytes.Equal(receipt.Actor, actor) || receipt.Epoch != rec.Epoch {
		t.Fatalf("ack = %+v changed=%v err=%v", receipt, changed, err)
	}
	pending, err := st.ListPendingKeyAckReceipts(ctx, actor, 10)
	if err != nil || len(pending) != 1 || !bytes.Equal(pending[0].GrantID, rec.GrantID) {
		t.Fatalf("pending receipts = %+v, %v", pending, err)
	}
	if err := st.MarkKeyAckReceiptsDelivered(ctx, [][]byte{rec.GrantID}, 1250); err != nil {
		t.Fatal(err)
	}
	if r, err := st.ListPendingKeyAckReceipts(ctx, actor, 10); err != nil || len(r) != 0 {
		t.Fatalf("receipts after delivery = %+v, %v", r, err)
	}
	// A duplicate ack (or sender retry after a lost receipt) re-arms it.
	if _, changed, err := st.AckKeyGrantWithReceipt(ctx, recipient.DeviceID, rec.GrantID, rec.Epoch, 1300); err != nil || changed {
		t.Fatalf("duplicate ack changed=%v err=%v", changed, err)
	}
	if r, err := st.ListPendingKeyAckReceipts(ctx, actor, 10); err != nil || len(r) != 1 {
		t.Fatalf("re-armed receipts = %+v, %v", r, err)
	}
	if err := st.MarkKeyAckReceiptsDelivered(ctx, [][]byte{rec.GrantID}, 1350); err != nil {
		t.Fatal(err)
	}
	_, duplicate, err := st.EnqueueKeyGrant(ctx, g, actor, 1400, 5000)
	if err != nil || !duplicate {
		t.Fatalf("duplicate enqueue = %v, %v", duplicate, err)
	}
	if r, err := st.ListPendingKeyAckReceipts(ctx, actor, 10); err != nil || len(r) != 1 {
		t.Fatalf("receipts after sender retry = %+v, %v", r, err)
	}
	// The grant stays acked; the retry only re-arms the receipt.
	if pending, err := st.ListPendingKeyGrants(ctx, recipient.DeviceID, 1400, 10); err != nil || len(pending) != 0 {
		t.Fatalf("acked grant re-queued: %+v, %v", pending, err)
	}
}

func TestKeyAckReceiptIsNotCreatedForSelfGrant(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	recipient, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	g := testGrant(t, recipient)
	rec, _, err := st.EnqueueKeyGrant(ctx, g, recipient.DeviceID, 1000, 0)
	if err != nil {
		t.Fatal(err)
	}
	receipt, changed, err := st.AckKeyGrantWithReceipt(ctx, recipient.DeviceID, rec.GrantID, rec.Epoch, 1100)
	if err != nil || !changed || len(receipt.Actor) != 0 {
		t.Fatalf("self ack = %+v changed=%v err=%v", receipt, changed, err)
	}
	if r, err := st.ListPendingKeyAckReceipts(ctx, recipient.DeviceID, 10); err != nil || len(r) != 0 {
		t.Fatalf("self receipt = %+v, %v", r, err)
	}
	if _, _, err := st.AckKeyGrantWithReceipt(ctx, recipient.DeviceID, memberID(0x55), rec.Epoch, 1100); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown grant error = %v", err)
	}
}

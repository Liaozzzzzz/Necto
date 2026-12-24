package localstore

import (
	"bytes"
	"context"
	"testing"
)

func outgoingGrantFixture(recipient byte, epoch uint32, now int64) OutgoingKeyGrant {
	return OutgoingKeyGrant{
		GrantID:     bytes.Repeat([]byte{recipient}, 16),
		GroupID:      bytes.Repeat([]byte{0x11}, 16),
		Epoch:       epoch,
		GrantTo:     bytes.Repeat([]byte{recipient}, 16),
		Body:        []byte{0xa1, 0x01, 0x02},
		State:       OutgoingKeyGrantPending,
		Attempts:    0,
		NextTryMs:   now,
		CreatedAtMs: now,
		ExpiresAtMs: now + 1000,
	}
}

func TestOutgoingKeyGrantDeliveryLifecycle(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	g := outgoingGrantFixture(0x21, 2, 1000)
	if err := st.SaveOutgoingKeyGrant(ctx, g); err != nil {
		t.Fatal(err)
	}
	// Re-saving must not reset progress.
	if _, err := st.RecordOutgoingKeyGrantAttempt(ctx, g.GrantID, 1100, "network down"); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveOutgoingKeyGrant(ctx, g); err != nil {
		t.Fatal(err)
	}
	due, err := st.ListDueOutgoingKeyGrants(ctx, 1100, 10)
	if err != nil || len(due) != 1 || due[0].Attempts != 1 || due[0].LastError != "network down" {
		t.Fatalf("due grants = %+v, %v", due, err)
	}
	if due, err := st.ListDueOutgoingKeyGrants(ctx, 1099, 10); err != nil || len(due) != 0 {
		t.Fatalf("not-yet-due grants = %+v, %v", due, err)
	}
	if changed, err := st.AckOutgoingKeyGrant(ctx, g.GrantID, 3, 1150); err != nil || changed {
		t.Fatalf("wrong-epoch ack = %v, %v", changed, err)
	}
	if changed, err := st.AckOutgoingKeyGrant(ctx, g.GrantID, 2, 1150); err != nil || !changed {
		t.Fatalf("ack = %v, %v", changed, err)
	}
	if changed, err := st.AckOutgoingKeyGrant(ctx, g.GrantID, 2, 1160); err != nil || changed {
		t.Fatalf("second ack = %v, %v", changed, err)
	}
	rows, err := st.ListOutgoingKeyGrants(ctx, 2, 10)
	if err != nil || len(rows) != 1 || rows[0].State != OutgoingKeyGrantAcked || rows[0].AckedAtMs != 1150 {
		t.Fatalf("acknowledged rows = %+v, %v", rows, err)
	}
	summary, err := st.OutgoingKeyGrantSummaryForEpoch(ctx, 2)
	if err != nil || summary.Total != 1 || summary.Acked != 1 || summary.Pending != 0 {
		t.Fatalf("summary = %+v, %v", summary, err)
	}
	// An acked row is not due even before the next retry timestamp.
	if due, err := st.ListDueOutgoingKeyGrants(ctx, 2000, 10); err != nil || len(due) != 0 {
		t.Fatalf("acked row still due: %+v, %v", due, err)
	}
}

func TestOutgoingKeyGrantExpiry(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	g := outgoingGrantFixture(0x22, 3, 1000)
	if err := st.SaveOutgoingKeyGrant(ctx, g); err != nil {
		t.Fatal(err)
	}
	if n, err := st.ExpireOutgoingKeyGrants(ctx, 2000); err != nil || n != 1 {
		t.Fatalf("expire = %d, %v", n, err)
	}
	if due, err := st.ListDueOutgoingKeyGrants(ctx, 2000, 10); err != nil || len(due) != 0 {
		t.Fatalf("expired row still due: %+v, %v", due, err)
	}
	summary, err := st.OutgoingKeyGrantSummaryForEpoch(ctx, 3)
	if err != nil || summary.Expired != 1 || summary.Pending != 0 {
		t.Fatalf("summary = %+v, %v", summary, err)
	}
	if changed, err := st.AckOutgoingKeyGrant(ctx, g.GrantID, 3, 2001); err != nil || changed {
		t.Fatalf("late ack = %v, %v", changed, err)
	}
}

func TestOutgoingKeyGrantValidation(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	g := outgoingGrantFixture(0x23, 2, 1000)
	g.GrantID = g.GrantID[:15]
	if err := st.SaveOutgoingKeyGrant(ctx, g); err == nil {
		t.Fatal("short grant id accepted")
	}
	if _, err := st.RecordOutgoingKeyGrantAttempt(ctx, []byte{1}, 1000, ""); err == nil {
		t.Fatal("short attempt grant id accepted")
	}
	if _, err := st.ListDueOutgoingKeyGrants(ctx, 0, 0); err != nil {
		t.Fatalf("empty ledger list: %v", err)
	}
}

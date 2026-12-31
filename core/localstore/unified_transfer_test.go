package localstore

import (
	"bytes"
	"context"
	"testing"

	"github.com/liaozzzzzz/necto/core/transfer"
)

func TestFileTargetRouteEpochRetryAndExpiry(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	tr := transferFixture(9, TransferOut, TransferActive, 1000)
	if err := st.SaveTransfer(ctx, tr); err != nil {
		t.Fatal(err)
	}
	peer := bytes.Repeat([]byte{0x99}, 16)
	if err := st.AddFileTargets(ctx, tr.TransferID, [][]byte{peer}, 1000); err != nil {
		t.Fatal(err)
	}
	if changed, err := st.SetFileTargetRoute(ctx, tr.TransferID, peer, "lan", 1, 0, "", 1100); err != nil || !changed {
		t.Fatalf("first route = %v, %v", changed, err)
	}
	if changed, err := st.SetFileTargetRoute(ctx, tr.TransferID, peer, "hub", 1, 0, "", 1200); err != nil || changed {
		t.Fatalf("stale route epoch = %v, %v", changed, err)
	}
	if changed, err := st.SetFileTargetRoute(ctx, tr.TransferID, peer, "hub", 2, 5000, "lan_unreachable", 1300); err != nil || !changed {
		t.Fatalf("hub route = %v, %v", changed, err)
	}
	got, err := st.GetFileTarget(ctx, tr.TransferID, peer)
	if err != nil || got.Route != "hub" || got.RouteEpoch != 2 || got.NextTryMs != 5000 || got.LastError != "lan_unreachable" {
		t.Fatalf("routed target = %+v, %v", got, err)
	}
	if got.RetryBudget != 5 {
		t.Fatalf("default retry budget = %d, want 5", got.RetryBudget)
	}

	count, exhausted, err := st.RecordFileTargetRetry(ctx, tr.TransferID, peer, 2, 6000, "lan_timeout", 1400)
	if err != nil || count != 1 || exhausted {
		t.Fatalf("retry 1 = %d, %v, %v", count, exhausted, err)
	}
	if _, exhausted, err := st.RecordFileTargetRetry(ctx, tr.TransferID, peer, 2, 7000, "lan_timeout", 1500); err != nil || exhausted {
		t.Fatalf("retry 2 exhausted = %v, %v", exhausted, err)
	}
	if count, exhausted, err := st.RecordFileTargetRetry(ctx, tr.TransferID, peer, 2, 8000, "lan_timeout", 1600); err != nil || count != 3 || !exhausted {
		t.Fatalf("retry 3 = %d, %v, %v", count, exhausted, err)
	}
	got, _ = st.GetFileTarget(ctx, tr.TransferID, peer)
	if got.State != FileTargetFailed || got.Reason != "retry_limit" {
		t.Fatalf("exhausted target = %+v", got)
	}
	if changed, err := st.SetFileTargetRoute(ctx, tr.TransferID, peer, "lan", 3, 0, "", 1700); err != nil || changed {
		t.Fatalf("terminal route revive = %v, %v", changed, err)
	}
	if changed, err := st.ResetFileTargetForManualRetry(ctx, tr.TransferID, peer, 1800); err != nil || !changed {
		t.Fatalf("manual reset = %v, %v", changed, err)
	}
	got, _ = st.GetFileTarget(ctx, tr.TransferID, peer)
	if got.State != FileTargetPending || got.RetryCount != 0 || got.Reason != "" ||
		got.NextTryMs != 1800 || got.Route != "" {
		t.Fatalf("manual reset target = %+v", got)
	}
	// The reset is immediately due for the normal due-target router, which
	// re-runs LAN-first/hub selection for the fresh attempt.
	due, err := st.ListDueFileTargets(ctx, 1800, true, 10)
	if err != nil || len(due) != 1 || string(due[0].PeerID) != string(peer) {
		t.Fatalf("manual reset due targets = %+v, %v", due, err)
	}
}

func TestApplyFileTargetTransitionCASWritesWholeReducerRow(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	tr := transferFixture(13, TransferOut, TransferActive, 1000)
	if err := st.SaveTransfer(ctx, tr); err != nil {
		t.Fatal(err)
	}
	peer := bytes.Repeat([]byte{0x66}, 16)
	if err := st.AddFileTargets(ctx, tr.TransferID, [][]byte{peer}, 1000); err != nil {
		t.Fatal(err)
	}
	if changed, err := st.SetFileTargetRoute(ctx, tr.TransferID, peer, "lan", 1, 0, "", 1100); err != nil || !changed {
		t.Fatalf("seed route = %v, %v", changed, err)
	}
	target, err := st.GetFileTarget(ctx, tr.TransferID, peer)
	if err != nil {
		t.Fatal(err)
	}
	next, _ := transfer.ApplyTargetEvent(transfer.TargetRouteState{
		State: transfer.TargetSending, RetryCount: target.RetryCount,
		RetryBudget: target.RetryBudget, Route: transfer.RouteLAN, RouteEpoch: target.RouteEpoch,
	}, transfer.TargetEvent{
		Type: transfer.EventLANRecoverable, RouteEpoch: target.RouteEpoch,
		NowMs: 1200, Reason: "lan_timeout", SharedGroup: true,
	}, transfer.DefaultTargetPolicy())
	row := target
	row.State = FileTargetSending
	row.RetryCount = next.RetryCount
	row.Reason = next.Reason
	row.Route = string(next.Route)
	row.RouteEpoch = next.RouteEpoch
	row.NextTryMs = next.NextTryMs
	row.LastError = next.LastError
	changed, err := st.ApplyFileTargetTransition(ctx, tr.TransferID, peer,
		target.State, target.RouteEpoch, row, 1200)
	if err != nil || !changed {
		t.Fatalf("apply transition = %v, %v", changed, err)
	}
	got, err := st.GetFileTarget(ctx, tr.TransferID, peer)
	if err != nil || got.State != FileTargetSending || got.RetryCount != 1 ||
		got.Route != "hub" || got.RouteEpoch != 2 || got.NextTryMs != 3200 {
		t.Fatalf("transition row = %+v, %v", got, err)
	}
	stale := row
	stale.RouteEpoch = 3
	if changed, err := st.ApplyFileTargetTransition(ctx, tr.TransferID, peer,
		target.State, target.RouteEpoch, stale, 1300); err != nil || changed {
		t.Fatalf("stale transition = %v, %v", changed, err)
	}
}

func TestFileTargetExpiryNeverRevivesTerminal(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	tr := transferFixture(10, TransferOut, TransferActive, 1000)
	if err := st.SaveTransfer(ctx, tr); err != nil {
		t.Fatal(err)
	}
	peer := bytes.Repeat([]byte{0x98}, 16)
	if err := st.AddFileTargets(ctx, tr.TransferID, [][]byte{peer}, 1000); err != nil {
		t.Fatal(err)
	}
	if _, err := st.TouchFileTargetProgress(ctx, tr.TransferID, peer, 2600); err != nil {
		t.Fatal(err)
	}
	n, err := st.ExpireFileTargets(ctx, 2500, 3000)
	if err != nil || n != 0 {
		t.Fatalf("fresh expiry = %d, %v", n, err)
	}
	if n, err := st.ExpireFileTargets(ctx, 2600, 4000); err != nil || n != 1 {
		t.Fatalf("expiry = %d, %v", n, err)
	}
	got, _ := st.GetFileTarget(ctx, tr.TransferID, peer)
	if got.State != FileTargetFailed || got.Reason != "expired" || got.NextTryMs != 0 {
		t.Fatalf("expired target = %+v", got)
	}
	if changed, err := st.SetFileTargetState(ctx, tr.TransferID, peer, FileTargetPending, "", 5000); err != nil || changed {
		t.Fatalf("terminal revive = %v, %v", changed, err)
	}
	chunkID := bytes.Repeat([]byte{0x97}, 32)
	if err := st.AddChunkRefs(ctx, []ChunkRef{{
		TransferID: tr.TransferID, ChunkID: chunkID, SizeBytes: 512,
		CreatedAtMs: 1000, LastProgressAtMs: 2000,
	}}); err != nil {
		t.Fatal(err)
	}
	if protected, err := st.ProtectedChunkIDs(ctx); err != nil || len(protected) != 0 {
		t.Fatalf("expired transfer retained spool protection: %v, %v", protected, err)
	}
}

func TestChunkRefsProtectSharedChunkUntilAllTransfersTerminal(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	chunkID := bytes.Repeat([]byte{0x77}, 32)
	first := transferFixture(11, TransferOut, TransferActive, 1000)
	second := transferFixture(12, TransferOut, TransferActive, 1000)
	for _, tr := range []Transfer{first, second} {
		if err := st.SaveTransfer(ctx, tr); err != nil {
			t.Fatal(err)
		}
	}
	refs := []ChunkRef{
		{TransferID: first.TransferID, ChunkID: chunkID, SizeBytes: 1024, CreatedAtMs: 1000, LastProgressAtMs: 1000},
		{TransferID: second.TransferID, ChunkID: chunkID, SizeBytes: 1024, CreatedAtMs: 1000, LastProgressAtMs: 1000},
	}
	if err := st.AddChunkRefs(ctx, refs); err != nil {
		t.Fatal(err)
	}
	protected, err := st.ProtectedChunkIDs(ctx)
	if err != nil || len(protected) != 1 {
		t.Fatalf("protected = %v, %v", protected, err)
	}
	first.State, first.UpdatedAtMs = TransferDone, 2000
	if err := st.SaveTransfer(ctx, first); err != nil {
		t.Fatal(err)
	}
	if protected, _ = st.ProtectedChunkIDs(ctx); len(protected) != 1 {
		t.Fatal("chunk lost protection while a second transfer is active")
	}
	second.State, second.UpdatedAtMs = TransferCancelled, 3000
	if err := st.SaveTransfer(ctx, second); err != nil {
		t.Fatal(err)
	}
	if protected, _ = st.ProtectedChunkIDs(ctx); len(protected) != 0 {
		t.Fatal("chunk remained protected after every transfer became terminal")
	}
	if refs, err := st.ListChunkSpoolRefs(ctx); err != nil || len(refs) != 2 || !refs[0].Terminal || !refs[1].Terminal {
		t.Fatalf("terminal refs = %+v, %v", refs, err)
	}
	if n, err := st.DeleteChunkRefs(ctx, chunkID); err != nil || n != 2 {
		t.Fatalf("delete refs = %d, %v", n, err)
	}
}

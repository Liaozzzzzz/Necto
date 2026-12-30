package localstore

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"testing"
)

func transferFixture(id byte, dir TransferDirection, state TransferState, now int64) Transfer {
	return Transfer{
		TransferID: bytes.Repeat([]byte{id}, 16), Direction: dir, State: state,
		Name: "报告.pdf", Size: 1024, Offer: []byte{0xa0}, Manifest: []byte{0xa1},
		ManifestDigest: bytes.Repeat([]byte{0x22}, 32), BlobID: bytes.Repeat([]byte{0x33}, 32),
		Sender: bytes.Repeat([]byte{0x44}, 16), CreatedAtMs: now, UpdatedAtMs: now,
	}
}

func TestTransferPersistenceAndRestartListing(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	incoming := transferFixture(1, TransferIn, TransferActive, 1000)
	incoming.BytesDone = 512
	if err := st.SaveTransfer(ctx, incoming); err != nil {
		t.Fatal(err)
	}
	outgoing := transferFixture(2, TransferOut, TransferOffer, 1100)
	if err := st.SaveTransfer(ctx, outgoing); err != nil {
		t.Fatal(err)
	}
	done := transferFixture(3, TransferOut, TransferDone, 1200)
	if err := st.SaveTransfer(ctx, done); err != nil {
		t.Fatal(err)
	}

	got, err := st.GetTransfer(ctx, incoming.TransferID)
	if err != nil || got.Name != incoming.Name || got.BytesDone != 512 ||
		!bytes.Equal(got.Manifest, incoming.Manifest) || got.Direction != TransferIn {
		t.Fatalf("GetTransfer = %+v, %v", got, err)
	}
	active, err := st.ListTransfers(ctx, true, 10)
	if err != nil || len(active) != 2 {
		t.Fatalf("active transfers = %+v, %v", active, err)
	}
	// Newest updated first.
	if !bytes.Equal(active[0].TransferID, outgoing.TransferID) {
		t.Fatalf("active order = %x, %x", active[0].TransferID, active[1].TransferID)
	}
	incoming.State = TransferDone
	incoming.UpdatedAtMs = 2000
	if err := st.SaveTransfer(ctx, incoming); err != nil {
		t.Fatal(err)
	}
	active, err = st.ListTransfers(ctx, true, 10)
	if err != nil || len(active) != 1 || !bytes.Equal(active[0].TransferID, outgoing.TransferID) {
		t.Fatalf("active after done = %+v, %v", active, err)
	}
	if n, err := st.PruneTransfers(ctx, 1500); err != nil || n != 1 {
		t.Fatalf("PruneTransfers = %d, %v, want 1", n, err)
	}
	if _, err := st.GetTransfer(ctx, done.TransferID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("pruned transfer still present: %v", err)
	}
	if _, err := st.GetTransfer(ctx, incoming.TransferID); err != nil {
		t.Fatalf("recently completed transfer was pruned: %v", err)
	}
	if _, err := st.GetTransfer(ctx, outgoing.TransferID); err != nil {
		t.Fatalf("active transfer was pruned: %v", err)
	}
}

func TestTransferRoundTripsNullColumnsAndRejectsBadShape(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	tr := transferFixture(4, TransferIn, TransferOffer, 1000)
	tr.Mime = nil
	tr.BlobID = nil
	tr.Manifest = nil
	tr.Sender = nil
	if err := st.SaveTransfer(ctx, tr); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetTransfer(ctx, tr.TransferID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Mime != nil || got.BlobID != nil || got.Manifest != nil || got.Sender != nil {
		t.Fatalf("nullable fields decoded as present: %+v", got)
	}
	raw, _ := json.Marshal(got)
	if len(raw) == 0 {
		t.Fatal("transfer view is not JSON serializable")
	}
	tr.TransferID = []byte{1}
	if err := st.SaveTransfer(ctx, tr); err == nil {
		t.Fatal("short transfer_id accepted")
	}
	tr = transferFixture(5, TransferIn, TransferState(99), 1000)
	if err := st.SaveTransfer(ctx, tr); err == nil {
		t.Fatal("unknown state accepted")
	}
}

func TestTransferHistoryFiltersSearchAndSummary(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	sent := transferFixture(6, TransferOut, TransferActive, 1000)
	sent.Name = "季度报告.pdf"
	received := transferFixture(7, TransferIn, TransferFailed, 2000)
	received.Name = "合同.docx"
	received.Error = "receiver reported failure: disk full"
	received.LocalPath = "/tmp/合同.docx"
	done := transferFixture(8, TransferOut, TransferDone, 3000)
	done.Name = "设计稿.zip"
	for _, row := range []Transfer{sent, received, done} {
		if err := st.SaveTransfer(ctx, row); err != nil {
			t.Fatal(err)
		}
	}

	incoming := TransferIn
	page, err := st.QueryTransfers(ctx, TransferQuery{Direction: &incoming})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 1 || len(page.Transfers) != 1 || page.Transfers[0].Name != "合同.docx" {
		t.Fatalf("incoming page = %+v", page)
	}
	failed, err := st.QueryTransfers(ctx, TransferQuery{
		Query: "DISK FULL", States: []TransferState{TransferFailed}, SinceMs: 1500,
	})
	if err != nil {
		t.Fatal(err)
	}
	if failed.Total != 1 || failed.Transfers[0].Name != "合同.docx" {
		t.Fatalf("failed search = %+v", failed)
	}
	page, err = st.QueryTransfers(ctx, TransferQuery{Limit: 1, Offset: 1})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 3 || len(page.Transfers) != 1 || page.Transfers[0].Name != "合同.docx" {
		t.Fatalf("paginated transfers = %+v", page)
	}
	summary, err := st.SummarizeTransfers(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if summary.Sent != 2 || summary.Received != 1 || summary.Active != 1 || summary.Failed != 1 {
		t.Fatalf("transfer summary = %+v", summary)
	}
}

func TestTransferUploadAcceptanceAndProgress(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	tr := transferFixture(5, TransferOut, TransferActive, 1000)
	tr.UploadPolicy = "lazy"
	if err := st.SaveTransfer(ctx, tr); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetTransfer(ctx, tr.TransferID)
	if err != nil || got.UploadPolicy != "lazy" || got.AcceptedAtMs != 0 || got.BytesDone != 0 {
		t.Fatalf("new lazy transfer = %+v, %v", got, err)
	}
	if changed, err := st.MarkTransferAccepted(ctx, tr.TransferID, 1500); err != nil || !changed {
		t.Fatalf("mark accepted = %v, %v", changed, err)
	}
	if changed, err := st.MarkTransferAccepted(ctx, tr.TransferID, 1600); err != nil || changed {
		t.Fatalf("second accepted mark = %v, %v", changed, err)
	}
	got, _ = st.GetTransfer(ctx, tr.TransferID)
	if got.AcceptedAtMs != 1500 || got.UploadPolicy != "lazy" {
		t.Fatalf("accepted transfer = %+v", got)
	}
	if changed, err := st.UpdateTransferProgress(ctx, tr.TransferID, 400, 1700); err != nil || !changed {
		t.Fatalf("progress 400 = %v, %v", changed, err)
	}
	if changed, err := st.UpdateTransferProgress(ctx, tr.TransferID, 300, 1800); err != nil || changed {
		t.Fatalf("backwards progress = %v, %v", changed, err)
	}
	got, _ = st.GetTransfer(ctx, tr.TransferID)
	if got.BytesDone != 400 || got.UpdatedAtMs != 1700 {
		t.Fatalf("progress transfer = %+v", got)
	}
	tr.State = TransferCancelled
	tr.BytesDone = 400
	tr.UpdatedAtMs = 1900
	if err := st.SaveTransfer(ctx, tr); err != nil {
		t.Fatal(err)
	}
	if changed, err := st.UpdateTransferProgress(ctx, tr.TransferID, 800, 2000); err != nil || changed {
		t.Fatalf("cancelled progress update = %v, %v", changed, err)
	}
	if changed, err := st.MarkTransferAccepted(ctx, tr.TransferID, 2100); err != nil || changed {
		t.Fatalf("cancelled accepted mark = %v, %v", changed, err)
	}
	if err := st.SaveTransfer(ctx, Transfer{UploadPolicy: "sometimes"}); err == nil {
		t.Fatal("unknown upload policy accepted")
	}
}

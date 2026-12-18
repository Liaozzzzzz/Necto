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

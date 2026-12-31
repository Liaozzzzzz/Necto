package spool

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
)

func testTransfer(id byte, state localstore.TransferState, now int64) localstore.Transfer {
	return localstore.Transfer{
		TransferID: bytes.Repeat([]byte{id}, 16), Direction: localstore.TransferOut, State: state,
		Name: "f.bin", Size: 1024, Offer: []byte{0xa0}, Manifest: []byte{0xa1},
		ManifestDigest: bytes.Repeat([]byte{id + 1}, 32), BlobID: bytes.Repeat([]byte{id + 2}, 32),
		Sender: bytes.Repeat([]byte{id + 3}, 16), CreatedAtMs: now, UpdatedAtMs: now,
	}
}

func newTestSpool(t *testing.T) (*Manager, *localstore.Store, *cas.Store) {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()
	chunks, err := cas.Open(filepath.Join(root, "chunks"))
	if err != nil {
		t.Fatal(err)
	}
	ledger, err := localstore.Open(ctx, filepath.Join(root, "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ledger.Close() })
	manager, err := New(chunks, ledger)
	if err != nil {
		t.Fatal(err)
	}
	return manager, ledger, chunks
}

func putChunk(t *testing.T, chunks *cas.Store, data []byte) []byte {
	t.Helper()
	id := ids.ChunkID(data)
	if err := chunks.Put(id, data); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestSweepProtectsActiveAndLeavesUnledgeredChunksAlone(t *testing.T) {
	manager, ledger, chunks := newTestSpool(t)
	ctx := context.Background()
	now := time.UnixMilli(10_000_000_000)
	old := now.Add(-25 * time.Hour).UnixMilli()
	active := testTransfer(1, localstore.TransferActive, old)
	done := testTransfer(2, localstore.TransferDone, old)
	for _, tr := range []localstore.Transfer{active, done} {
		if err := ledger.SaveTransfer(ctx, tr); err != nil {
			t.Fatal(err)
		}
	}
	activeChunk := putChunk(t, chunks, []byte("active-protected"))
	doneChunk := putChunk(t, chunks, []byte("done-expired"))
	unledgeredChunk := putChunk(t, chunks, []byte("not-a-transfer-chunk"))
	for _, ref := range []localstore.ChunkRef{
		{TransferID: active.TransferID, ChunkID: activeChunk, SizeBytes: int64(len("active-protected")), CreatedAtMs: old, LastProgressAtMs: old},
		{TransferID: done.TransferID, ChunkID: doneChunk, SizeBytes: int64(len("done-expired")), CreatedAtMs: old, LastProgressAtMs: old},
	} {
		if err := ledger.AddChunkRefs(ctx, []localstore.ChunkRef{ref}); err != nil {
			t.Fatal(err)
		}
	}
	// An unledgered file in the same CAS is outside spool ownership, even if it
	// is far older than TTL.
	path, _ := chunks.Path(unledgeredChunk)
	past := now.Add(-72 * time.Hour)
	if err := os.Chtimes(path, past, past); err != nil {
		t.Fatal(err)
	}
	report, err := manager.Sweep(ctx, now, DefaultSettings())
	if err != nil {
		t.Fatal(err)
	}
	if report.DeletedChunks != 1 || report.UsedBytes != int64(len("active-protected")) {
		t.Fatalf("report = %+v", report)
	}
	if ok, _ := chunks.Has(activeChunk); !ok {
		t.Fatal("active referenced chunk was swept")
	}
	if ok, _ := chunks.Has(doneChunk); ok {
		t.Fatal("expired terminal chunk survived")
	}
	if ok, _ := chunks.Has(unledgeredChunk); !ok {
		t.Fatal("unledgered CAS chunk was touched")
	}
}

func TestSweepKeepsTerminalResidualInsideTTL(t *testing.T) {
	manager, ledger, chunks := newTestSpool(t)
	ctx := context.Background()
	now := time.UnixMilli(10_000_000_000)
	recent := now.Add(-time.Hour).UnixMilli()
	tr := testTransfer(3, localstore.TransferDone, recent)
	if err := ledger.SaveTransfer(ctx, tr); err != nil {
		t.Fatal(err)
	}
	id := putChunk(t, chunks, []byte("terminal-recent"))
	if err := ledger.AddChunkRefs(ctx, []localstore.ChunkRef{{
		TransferID: tr.TransferID, ChunkID: id, SizeBytes: int64(len("terminal-recent")),
		CreatedAtMs: recent, LastProgressAtMs: recent,
	}}); err != nil {
		t.Fatal(err)
	}
	report, err := manager.Sweep(ctx, now, DefaultSettings())
	if err != nil {
		t.Fatal(err)
	}
	if report.DeletedChunks != 0 {
		t.Fatalf("recent terminal residue deleted: %+v", report)
	}
	if ok, _ := chunks.Has(id); !ok {
		t.Fatal("terminal residue inside TTL was removed")
	}
}

func TestSettingsValidationMatchesSharedRange(t *testing.T) {
	for _, settings := range []Settings{
		{MaxBytes: 63 << 20, TTLHours: 24},
		{MaxBytes: 512 << 20, TTLHours: 0},
		{MaxBytes: 512 << 20, TTLHours: 721},
		{MaxBytes: (64 << 20) + 1, TTLHours: 24},
	} {
		if _, err := settings.Validate(); !errors.Is(err, ErrBadSettings) {
			t.Fatalf("settings %+v accepted: %v", settings, err)
		}
	}
	if got, err := (Settings{MaxBytes: 128 << 20, TTLHours: 12}).Validate(); err != nil || got.MaxBytes != 128<<20 || got.TTLHours != 12 {
		t.Fatalf("valid settings = %+v, %v", got, err)
	}
}

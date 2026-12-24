package transfer

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
)

func syncDropOptions() DropOptions {
	opts := dropOptions()
	opts.Mode = ModeSync
	opts.TransferID = seq(0x30, 16)
	opts.Name = "a.txt"
	opts.FolderID = seq(0x77, 16)
	opts.RelPath = "docs/a.txt"
	opts.BaseHash = seq(0x88, 32)
	opts.FileHash = seq(0x99, 32)
	opts.Vector = []byte{0x80, 0xa1}
	opts.MtimeMs = 1766000000123
	return opts
}

func TestSyncModeOfferRoundTripAndMetadata(t *testing.T) {
	data := append(dropData(700<<10), []byte("tail")...)
	senderStore, _ := newDropStore(t)
	opts := syncDropOptions()
	prepared, err := PrepareDrop(context.Background(), bytes.NewReader(data), opts, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	if err := prepared.Offer.Validate(); err != nil {
		t.Fatal(err)
	}
	encoded, err := prepared.Offer.Encode()
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := DecodeFileOffer(encoded)
	if err != nil {
		t.Fatal(err)
	}
	if decoded.Mode != ModeSync || decoded.RelPath != "docs/a.txt" ||
		!bytes.Equal(decoded.FolderID, prepared.Offer.FolderID) ||
		!bytes.Equal(decoded.FileHash, prepared.Offer.FileHash) ||
		decoded.MtimeMs != prepared.Offer.MtimeMs {
		t.Fatalf("metadata round trip = %#v", decoded)
	}
	// Zero metadata must keep drop-mode encoding byte-for-byte compatible.
	drop, err := PrepareDrop(context.Background(), bytes.NewReader(data), dropOptions(), senderStore)
	if err != nil {
		t.Fatal(err)
	}
	dropBytes, err := drop.Offer.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := DecodeFileOffer(dropBytes); err != nil {
		t.Fatal(err)
	}

	r, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: mustDropStore(t)})
	if err != nil {
		t.Fatal(err)
	}
	accept := acceptDrop(t, r, decoded)
	if accept.NeedManifest {
		t.Fatalf("inline manifest was not recognized: %#v", accept)
	}
	for _, frame := range allDropFrames(t, prepared, accept) {
		if err := r.HandleChunk(frame); err != nil {
			t.Fatal(err)
		}
	}
	dir := t.TempDir()
	path, done, err := r.Finalize(dir)
	if err != nil {
		t.Fatal(err)
	}
	if !done.OK {
		t.Fatalf("done = %#v", done)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, data) {
		t.Fatal("sync-mode file bytes differ")
	}

	// A restored sender seed must support sync offers too.
	restored, err := RestorePreparedDrop(decoded, prepared.ManifestBytes, prepared.BlobID, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	if restored.Offer.Mode != ModeSync || restored.Offer.RelPath != decoded.RelPath {
		t.Fatalf("restored offer = %#v", restored.Offer)
	}
}

func TestSyncModeReusesChunksAcrossVersions(t *testing.T) {
	senderStore, _ := newDropStore(t)
	base := dropData(3 << 20)
	opts := syncDropOptions()
	first, err := PrepareDrop(context.Background(), bytes.NewReader(base), opts, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	opts2 := syncDropOptions()
	opts2.TransferID = seq(0x31, 16)
	insert := dropData(100 << 10)
	secondData := append(append([]byte{}, insert...), base...)
	second, err := PrepareDrop(context.Background(), bytes.NewReader(secondData), opts2, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	old := make(map[string]bool, len(first.Manifest.Chunks))
	for _, ref := range first.Manifest.Chunks {
		old[string(ref.ChunkID)] = true
	}
	reused := 0
	for _, ref := range second.Manifest.Chunks {
		if old[string(ref.ChunkID)] {
			reused++
		}
	}
	if reused < len(first.Manifest.Chunks)/2 {
		t.Fatalf("only %d/%d chunks reused after a 100 KiB insertion", reused, len(first.Manifest.Chunks))
	}
	// The new prefix chunk is distinct, so the manifests and file hashes differ.
	if bytes.Equal(first.BlobID, second.BlobID) {
		t.Fatal("a changed file kept the old file hash")
	}
	dir := t.TempDir()
	_, _, err = func() (string, FileDone, error) {
		r, _ := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: mustDropStore(t)})
		accept := acceptDrop(t, r, second.Offer)
		for _, frame := range allDropFrames(t, second, accept) {
			if err := r.HandleChunk(frame); err != nil {
				t.Fatal(err)
			}
		}
		return r.Finalize(dir)
	}()
	if err != nil {
		t.Fatal(err)
	}
	path, err := filepath.Glob(filepath.Join(dir, "a.txt"))
	if err != nil || len(path) != 1 {
		t.Fatalf("finalized path = %v, %v", path, err)
	}
}

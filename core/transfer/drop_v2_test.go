package transfer

import (
	"bytes"
	"context"
	"testing"

	"github.com/liaozzzzzz/necto/core/cas"
)

func TestGroupCopiesShareFileKeyAndChunkCiphertextWithoutReencrypting(t *testing.T) {
	ctx := context.Background()
	store, err := cas.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	data := bytes.Repeat([]byte("same item bytes "), 20_000)
	fileKey := bytes.Repeat([]byte{0x61}, 32)
	first, err := PrepareDrop(ctx, bytes.NewReader(data), DropOptions{
		GroupKey: bytes.Repeat([]byte{0xa1}, 32), Epoch: 1, Name: "same.bin",
		FileKey: fileKey, KeepSeed: true,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Offer.FileKey) != 32 || !bytes.Equal(first.Offer.FileKey, fileKey) ||
		!bytes.Equal(first.Offer.ContentID, first.BlobID) {
		t.Fatalf("prepared v2 identity = content %x key %x blob %x", first.Offer.ContentID, first.Offer.FileKey, first.BlobID)
	}
	second, err := first.ForGroupCopy(bytes.Repeat([]byte{0x62}, 16), 7)
	if err != nil {
		t.Fatal(err)
	}
	if first.Offer.TransferID == nil || bytes.Equal(first.Offer.TransferID, second.Offer.TransferID) {
		t.Fatal("group copy reused the transfer id")
	}
	if second.Manifest.Epoch != 7 || first.Manifest.Epoch != 1 {
		t.Fatalf("manifest epochs = %d / %d", first.Manifest.Epoch, second.Manifest.Epoch)
	}
	if len(first.Manifest.Chunks) != len(second.Manifest.Chunks) {
		t.Fatal("group copy changed chunk count")
	}
	for i := range first.Manifest.Chunks {
		a, b := first.Manifest.Chunks[i], second.Manifest.Chunks[i]
		if !bytes.Equal(a.ChunkID, b.ChunkID) || !bytes.Equal(a.CID, b.CID) {
			t.Fatalf("chunk %d identity changed across group copies", i)
		}
		firstCipher, err := store.Get(a.ChunkID)
		if err != nil {
			t.Fatal(err)
		}
		secondCipher, err := store.Get(b.ChunkID)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(firstCipher, secondCipher) {
			t.Fatalf("chunk %d ciphertext changed across group copies", i)
		}
	}
	usage, err := store.UsageBytes()
	if err != nil {
		t.Fatal(err)
	}
	unique := int64(0)
	seen := map[string]struct{}{}
	for _, ref := range first.Manifest.Chunks {
		if _, ok := seen[string(ref.ChunkID)]; ok {
			continue
		}
		seen[string(ref.ChunkID)] = struct{}{}
		unique += int64(ref.Len) + 16
	}
	if usage != unique {
		t.Fatalf("spool usage = %d, want one copy per unique chunk = %d", usage, unique)
	}

	// A new send of the same plaintext must use a fresh file key and therefore
	// fresh chunk ciphertext (no cross-send deduplication promise).
	fresh, err := PrepareDrop(ctx, bytes.NewReader(data), DropOptions{
		GroupKey: bytes.Repeat([]byte{0xb1}, 32), Epoch: 1, Name: "same.bin",
		KeepSeed: true,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(fresh.Offer.FileKey, fileKey) {
		t.Fatal("new send reused the file key")
	}
	if bytes.Equal(fresh.Manifest.Chunks[0].ChunkID, first.Manifest.Chunks[0].ChunkID) {
		t.Fatal("new send reused v2 ciphertext/chunk id")
	}
}

func TestReceiverRequiresFileKeyAndRebuildsHaveFromSpool(t *testing.T) {
	ctx := context.Background()
	store, err := cas.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	receiverStore, err := cas.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	data := bytes.Repeat([]byte("resume-me"), 70_000)
	prepared, err := PrepareDrop(ctx, bytes.NewReader(data), DropOptions{
		GroupKey: bytes.Repeat([]byte{1}, 32), Epoch: 3, Name: "resume.bin", KeepSeed: true,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	receiver, err := NewReceiver(ReceiverOptions{
		GroupKey: bytes.Repeat([]byte{1}, 32), Store: receiverStore, ExpectedEpoch: uint32Ptr(3),
	})
	if err != nil {
		t.Fatal(err)
	}
	accept, err := receiver.HandleOffer(prepared.Offer)
	if err != nil || !accept.Accept {
		t.Fatalf("first accept = %+v, %v", accept, err)
	}
	noKey := cloneOffer(prepared.Offer)
	noKey.FileKey = nil
	if noKeyAccept, err := receiver.HandleOffer(noKey); err == nil && noKeyAccept.Accept {
		t.Fatal("receiver accepted a drop offer without file_key")
	}

	// Persist one new chunk as another group copy would, then reconstruct the
	// receiver state from the shared spool. Have must come from durable chunks.
	chunkID := prepared.Manifest.Chunks[0].ChunkID
	frames, err := prepared.FramesFor(accept)
	if err != nil {
		t.Fatal(err)
	}
	var first ChunkFrame
	for _, frame := range frames {
		if bytes.Equal(prepared.Manifest.Chunks[frame.Index].ChunkID, chunkID) {
			first = frame
			break
		}
	}
	if first.Chunk == nil {
		t.Fatal("first missing frame not found")
	}
	if err := receiver.HandleChunk(first); err != nil {
		t.Fatal(err)
	}
	again, err := receiver.HandleOffer(prepared.Offer)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, id := range again.Have {
		if bytes.Equal(id, chunkID) {
			found = true
		}
	}
	if !found {
		t.Fatal("duplicate offer did not rebuild Have from the shared chunk spool")
	}
}

func uint32Ptr(v uint32) *uint32 { return &v }

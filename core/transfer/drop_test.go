package transfer

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/manifest"
)

func dropData(n int) []byte {
	// A simple deterministic xorshift stream produces incompressible-looking
	// input without depending on math/rand's implementation across Go versions.
	b := make([]byte, n)
	x := uint64(0x9e3779b97f4a7c15)
	for i := range b {
		x ^= x << 13
		x ^= x >> 7
		x ^= x << 17
		b[i] = byte(x >> 24)
	}
	return b
}

func newDropStore(t *testing.T) (*cas.Store, string) {
	t.Helper()
	root := filepath.Join(t.TempDir(), "chunks")
	s, err := cas.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	return s, root
}

func dropOptions() DropOptions {
	return DropOptions{
		GroupKey:     seq(0, 32),
		TransferID:  seq(0x10, 16),
		Name:        "report.bin",
		Mime:        strptr("application/octet-stream"),
		Epoch:       7,
		CreatedAtMs: 1766000000000,
		TTLMs:       86_400_000,
		KeepSeed:    true,
	}
}

func allDropFrames(t *testing.T, prepared PreparedDrop, accept FileAccept) []ChunkFrame {
	t.Helper()
	frames, err := prepared.FramesFor(accept)
	if err != nil {
		t.Fatal(err)
	}
	return frames
}

func acceptDrop(t *testing.T, r *Receiver, o FileOffer) FileAccept {
	t.Helper()
	a, err := r.HandleOffer(o)
	if err != nil {
		t.Fatal(err)
	}
	if !a.Accept {
		t.Fatalf("offer rejected: %v", a.Reason)
	}
	return a
}

func TestPrepareOfferAndSenderReceiverRoundTrip(t *testing.T) {
	data := dropData(1200 << 10) // several FastCDC chunks
	senderStore, _ := newDropStore(t)
	opts := dropOptions()
	prepared, err := PrepareDrop(context.Background(), bytes.NewReader(data), opts, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	if len(prepared.Manifest.Chunks) < 2 {
		t.Fatalf("test data produced %d chunks, want multiple", len(prepared.Manifest.Chunks))
	}
	if prepared.Offer.Chunks == nil || prepared.Offer.Manifest == nil {
		t.Fatal("small drop should inline chunks and manifest")
	}
	if len(prepared.Offer.Chunks) != len(prepared.Manifest.Chunks) {
		t.Fatalf("offer has %d chunks, manifest has %d", len(prepared.Offer.Chunks), len(prepared.Manifest.Chunks))
	}
	if !bytes.Equal(prepared.BlobID, ids.BlobID(data)) {
		t.Fatal("blob id is not BLAKE3 of the plaintext file")
	}
	if prepared.Manifest.Chunker != manifest.ChunkerFastCDC {
		t.Fatalf("chunker = %d, want fastcdc", prepared.Manifest.Chunker)
	}
	var offset uint64
	for i, ref := range prepared.Manifest.Chunks {
		if ref.Offset != offset || ref.Len != ref.PlainLen {
			t.Fatalf("chunk %d has offset=%d len=%d plain_len=%d", i, ref.Offset, ref.Len, ref.PlainLen)
		}
		offset += uint64(ref.PlainLen)
		ct, err := senderStore.Get(ref.ChunkID)
		if err != nil {
			t.Fatalf("chunk %d not stored: %v", i, err)
		}
		if len(ct) != int(ref.Len)+16 {
			t.Fatalf("stored chunk %d is %d bytes, want %d", i, len(ct), int(ref.Len)+16)
		}
	}
	if offset != uint64(len(data)) || prepared.Offer.Size != uint64(len(data)) {
		t.Fatalf("manifest total %d, offer size %d, input %d", offset, prepared.Offer.Size, len(data))
	}

	receiverStore, _ := newDropStore(t)
	r, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: receiverStore})
	if err != nil {
		t.Fatal(err)
	}
	accept := acceptDrop(t, r, prepared.Offer)
	if accept.NeedManifest {
		t.Fatal("inline manifest still requested a manifest")
	}
	if len(accept.Have) != 0 {
		t.Fatalf("fresh receiver already has %d chunks", len(accept.Have))
	}
	frames := allDropFrames(t, prepared, accept)
	if len(frames) != len(prepared.Manifest.Chunks) {
		t.Fatalf("sender produced %d frames, want %d", len(frames), len(prepared.Manifest.Chunks))
	}
	for i, frame := range frames {
		if err := r.HandleChunk(frame); err != nil {
			t.Fatalf("HandleChunk %d: %v", i, err)
		}
	}
	missing, err := r.MissingChunkIDs()
	if err != nil || len(missing) != 0 {
		t.Fatalf("MissingChunkIDs after all chunks = %d, %v", len(missing), err)
	}
	dest := filepath.Join(t.TempDir(), "downloads")
	finalPath, done, err := r.Finalize(dest)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(finalPath) != "report.bin" {
		t.Fatalf("final name = %q", filepath.Base(finalPath))
	}
	got, err := os.ReadFile(finalPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, data) {
		t.Fatal("final file differs from source")
	}
	if !done.OK || !bytes.Equal(done.BlobID, prepared.BlobID) ||
		done.Size != uint64(len(data)) || done.ChunkCount != uint32(len(prepared.Manifest.Chunks)) {
		t.Fatalf("done message = %#v", done)
	}
	if err := done.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestResumeReturnsHaveAndOnlyMissingFrames(t *testing.T) {
	data := dropData(1500 << 10)
	senderStore, _ := newDropStore(t)
	opts := dropOptions()
	prepared, err := PrepareDrop(context.Background(), bytes.NewReader(data), opts, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	if len(prepared.Manifest.Chunks) < 3 {
		t.Fatalf("test data produced %d chunks, want at least 3", len(prepared.Manifest.Chunks))
	}
	receiverStore, _ := newDropStore(t)
	r1, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: receiverStore})
	if err != nil {
		t.Fatal(err)
	}
	firstAccept := acceptDrop(t, r1, prepared.Offer)
	firstFrames := allDropFrames(t, prepared, firstAccept)
	received := firstFrames[:len(firstFrames)/2]
	for _, frame := range received {
		if err := r1.HandleChunk(frame); err != nil {
			t.Fatal(err)
		}
	}
	// A new Receiver backed by the same chunk store simulates reconnect.
	r2, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: receiverStore})
	if err != nil {
		t.Fatal(err)
	}
	resumed := acceptDrop(t, r2, prepared.Offer)
	if len(resumed.Have) != len(received) {
		t.Fatalf("resume Have has %d chunks, want %d", len(resumed.Have), len(received))
	}
	missingFrames := allDropFrames(t, prepared, resumed)
	if len(missingFrames) != len(firstFrames)-len(received) {
		t.Fatalf("resume sent %d frames, want %d", len(missingFrames), len(firstFrames)-len(received))
	}
	for _, frame := range missingFrames {
		if err := r2.HandleChunk(frame); err != nil {
			t.Fatal(err)
		}
	}
	// Replaying an already-present chunk is idempotent.
	if err := r2.HandleChunk(received[0]); err != nil {
		t.Fatalf("replayed chunk: %v", err)
	}
	finalPath, _, err := r2.Finalize(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(finalPath)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("resumed file mismatch: err=%v, equal=%v", err, bytes.Equal(got, data))
	}
}

func TestManifestFollowupPath(t *testing.T) {
	data := dropData(700 << 10)
	senderStore, _ := newDropStore(t)
	opts := dropOptions()
	prepared, err := PrepareDrop(context.Background(), bytes.NewReader(data), opts, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	// Force the "large chunk array" protocol path: first offer has neither
	// chunks nor manifest, and only the digest/count.
	first := prepared.Offer
	first.Chunks = nil
	first.Manifest = nil
	if err := first.Validate(); err != nil {
		t.Fatal(err)
	}
	receiverStore, _ := newDropStore(t)
	r, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: receiverStore})
	if err != nil {
		t.Fatal(err)
	}
	a1 := acceptDrop(t, r, first)
	if !a1.NeedManifest {
		t.Fatal("digest-only offer did not ask for the manifest")
	}
	if len(a1.Have) != 0 {
		t.Fatal("have should be empty before manifest")
	}
	if _, err := prepared.FramesFor(a1); !errors.Is(err, ErrManifestNeeded) {
		t.Fatalf("FramesFor(NeedManifest) = %v, want ErrManifestNeeded", err)
	}
	manifestOffer, err := prepared.ManifestOffer()
	if err != nil {
		t.Fatal(err)
	}
	if manifestOffer.Chunks != nil || manifestOffer.Manifest == nil {
		t.Fatal("ManifestOffer must carry only the manifest")
	}
	a2 := acceptDrop(t, r, manifestOffer)
	if a2.NeedManifest {
		t.Fatal("manifest follow-up still asked for manifest")
	}
	if _, ok := r.Manifest(); !ok {
		t.Fatal("receiver did not retain the manifest")
	}
	for _, frame := range allDropFrames(t, prepared, a2) {
		if err := r.HandleChunk(frame); err != nil {
			t.Fatal(err)
		}
	}
	finalPath, _, err := r.Finalize(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(finalPath)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("follow-up manifest file mismatch: err=%v, equal=%v", err, bytes.Equal(got, data))
	}
}

func TestHandleChunkRejectsTamperingAndNeedsManifest(t *testing.T) {
	data := dropData(400 << 10)
	senderStore, _ := newDropStore(t)
	opts := dropOptions()
	prepared, err := PrepareDrop(context.Background(), bytes.NewReader(data), opts, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	r, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: mustDropStore(t)})
	if err != nil {
		t.Fatal(err)
	}
	frames := allDropFrames(t, prepared, acceptDrop(t, r, prepared.Offer))
	withoutManifest, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: mustDropStore(t)})
	if err != nil {
		t.Fatal(err)
	}
	if err := withoutManifest.HandleChunk(frames[0]); !errors.Is(err, ErrManifestNeeded) {
		t.Fatalf("HandleChunk without manifest = %v, want ErrManifestNeeded", err)
	}
	bad := frames[0]
	bad.Chunk = append([]byte(nil), bad.Chunk...)
	bad.Chunk[0] ^= 0x80
	badErr := r.HandleChunk(bad)
	if !errors.Is(badErr, ErrChunkMismatch) {
		t.Fatalf("tampered ciphertext error = %v, want ErrChunkMismatch", badErr)
	}
	if reason := CancelReasonFor(badErr); reason != CancelChecksumMismatch {
		t.Fatalf("CancelReasonFor(tamper) = %d", reason)
	}
	badOffset := frames[0]
	badOffset.Offset++
	if err := r.HandleChunk(badOffset); !errors.Is(err, ErrChunkMismatch) {
		t.Fatalf("wrong offset error = %v, want ErrChunkMismatch", err)
	}
	badIndex := frames[0]
	badIndex.Index = uint32(len(prepared.Manifest.Chunks))
	if err := r.HandleChunk(badIndex); !errors.Is(err, ErrChunkMismatch) {
		t.Fatalf("wrong index error = %v, want ErrChunkMismatch", err)
	}
	// None of the rejected frames should have entered the store.
	if missing, err := r.MissingChunkIDs(); err != nil || len(missing) != len(prepared.Manifest.Chunks) {
		t.Fatalf("rejected frames changed local store: missing=%d err=%v", len(missing), err)
	}
}

func TestFinalizeMissingAndChecksumFailure(t *testing.T) {
	data := dropData(500 << 10)
	senderStore, _ := newDropStore(t)
	opts := dropOptions()
	prepared, err := PrepareDrop(context.Background(), bytes.NewReader(data), opts, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	baseStore, _ := newDropStore(t)
	r, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: baseStore})
	if err != nil {
		t.Fatal(err)
	}
	accept := acceptDrop(t, r, prepared.Offer)
	if _, _, err := r.Finalize(t.TempDir()); !errors.Is(err, ErrMissingChunks) {
		t.Fatalf("Finalize with no chunks = %v, want ErrMissingChunks", err)
	}
	frames := allDropFrames(t, prepared, accept)
	for i, frame := range frames {
		if i == 0 {
			continue
		}
		if err := r.HandleChunk(frame); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := r.Finalize(t.TempDir()); !errors.Is(err, ErrMissingChunks) {
		t.Fatalf("Finalize with one missing chunk = %v, want ErrMissingChunks", err)
	}
	if err := r.HandleChunk(frames[0]); err != nil {
		t.Fatal(err)
	}
	// A corrupted cache entry must fail closed without leaving a destination.
	tampered := &tamperStore{ChunkStore: baseStore, badID: prepared.Manifest.Chunks[0].ChunkID}
	r2, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: tampered})
	if err != nil {
		t.Fatal(err)
	}
	accept = acceptDrop(t, r2, prepared.Offer)
	if len(accept.Have) != len(prepared.Manifest.Chunks) {
		t.Fatalf("tamper receiver should already have every chunk, got %d", len(accept.Have))
	}
	dest := filepath.Join(t.TempDir(), "out")
	_, _, corruptErr := r2.Finalize(dest)
	if !errors.Is(corruptErr, ErrChecksum) {
		t.Fatalf("Finalize with corrupted cache = %v, want ErrChecksum", corruptErr)
	}
	if CancelReasonFor(corruptErr) != CancelChecksumMismatch {
		t.Fatal("corrupted cache must map to checksum_mismatch")
	}
	entries, err := os.ReadDir(dest)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("failed finalize left %d files behind", len(entries))
	}
}

func TestFinalizeEmptyFileAndNoOverwrite(t *testing.T) {
	senderStore, _ := newDropStore(t)
	opts := dropOptions()
	opts.Name = "photo.txt"
	prepared, err := PrepareDrop(context.Background(), bytes.NewReader(nil), opts, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	if len(prepared.Manifest.Chunks) != 0 || prepared.Manifest.Size != 0 ||
		prepared.Manifest.Chunker != manifest.ChunkerWholeFile {
		t.Fatalf("empty manifest = %#v", prepared.Manifest)
	}
	if prepared.Offer.Chunks == nil {
		t.Fatal("empty file should carry an empty chunks array, not null")
	}
	if !bytes.Equal(prepared.BlobID, ids.BlobID(nil)) {
		t.Fatal("empty blob id mismatch")
	}
	r, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: mustDropStore(t)})
	if err != nil {
		t.Fatal(err)
	}
	accept := acceptDrop(t, r, prepared.Offer)
	if accept.NeedManifest || len(accept.Have) != 0 {
		t.Fatalf("empty accept = %#v", accept)
	}
	if frames := allDropFrames(t, prepared, accept); len(frames) != 0 {
		t.Fatalf("empty file produced %d frames", len(frames))
	}
	dest := t.TempDir()
	for _, name := range []string{"photo.txt", "photo (1).txt"} {
		if err := os.WriteFile(filepath.Join(dest, name), []byte("keep "+name), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	finalPath, done, err := r.Finalize(dest)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(finalPath) != "photo (2).txt" {
		t.Fatalf("final name = %q, want photo (2).txt", filepath.Base(finalPath))
	}
	info, err := os.Stat(finalPath)
	if err != nil || info.Size() != 0 {
		t.Fatalf("final empty file: info=%v err=%v", info, err)
	}
	if done.ChunkCount != 0 || done.Size != 0 || !done.OK {
		t.Fatalf("done = %#v", done)
	}
	original, err := os.ReadFile(filepath.Join(dest, "photo.txt"))
	if err != nil || string(original) != "keep photo.txt" {
		t.Fatalf("existing destination was changed: %q %v", original, err)
	}
}

func TestPrepareFileDefaultsNameAndRejectsDirectories(t *testing.T) {
	data := dropData(80 << 10)
	dir := t.TempDir()
	path := filepath.Join(dir, "mydoc.dat")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	s, _ := newDropStore(t)
	opts := dropOptions()
	opts.Name = ""
	prepared, err := PrepareFile(context.Background(), path, opts, s)
	if err != nil {
		t.Fatal(err)
	}
	if prepared.Offer.Name != "mydoc.dat" || prepared.Manifest.Name != "mydoc.dat" {
		t.Fatalf("default name = %q / %q", prepared.Offer.Name, prepared.Manifest.Name)
	}
	if _, err := PrepareFile(context.Background(), dir, dropOptions(), s); err == nil {
		t.Fatal("PrepareFile accepted a directory")
	}
}

func TestPrepareDropRejectsBadInputsAndCancellation(t *testing.T) {
	s, _ := newDropStore(t)
	good := dropOptions()
	if _, err := PrepareDrop(context.Background(), bytes.NewReader([]byte("x")), good, nil); !errors.Is(err, ErrBadTransfer) {
		t.Fatalf("nil store error = %v", err)
	}
	bad := good
	bad.GroupKey = bad.GroupKey[:31]
	if _, err := PrepareDrop(context.Background(), bytes.NewReader([]byte("x")), bad, s); !errors.Is(err, ErrBadTransfer) {
		t.Fatalf("short group key error = %v", err)
	}
	bad = good
	bad.Name = "../escape.txt"
	if _, err := PrepareDrop(context.Background(), bytes.NewReader([]byte("x")), bad, s); err == nil {
		t.Fatal("unsafe name accepted")
	}
	bad = good
	bad.TransferID = bad.TransferID[:15]
	if _, err := PrepareDrop(context.Background(), bytes.NewReader([]byte("x")), bad, s); !errors.Is(err, ErrBadTransfer) {
		t.Fatalf("short transfer id error = %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := PrepareDrop(ctx, bytes.NewReader(dropData(10)), good, s); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled context error = %v", err)
	}
}

func TestReceiverRejectsUnsupportedAndOversize(t *testing.T) {
	s, _ := newDropStore(t)
	opts := dropOptions()
	prepared, err := PrepareDrop(context.Background(), bytes.NewReader([]byte("hello")), opts, s)
	if err != nil {
		t.Fatal(err)
	}
	r, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: mustDropStore(t)})
	if err != nil {
		t.Fatal(err)
	}
	tooBig, err := NewReceiver(ReceiverOptions{GroupKey: opts.GroupKey, Store: mustDropStore(t), MaxBytes: 4})
	if err != nil {
		t.Fatal(err)
	}
	a, err := tooBig.HandleOffer(prepared.Offer)
	if err != nil {
		t.Fatal(err)
	}
	if a.Accept || a.Reason == nil || *a.Reason != "storage full" {
		t.Fatalf("oversize accept = %#v", a)
	}
	badMode := prepared.Offer
	badMode.Mode = ModeSync
	// Sync/backup offers are supported, but they must carry complete folder
	// metadata. A drop offer merely relabelled as sync is malformed.
	if _, err = r.HandleOffer(badMode); err == nil {
		t.Fatal("sync offer without folder metadata was accepted")
	}
	compressed := prepared.Offer
	compressed.Compress = manifest.CompressZstd
	compressed.Manifest = nil
	a, err = r.HandleOffer(compressed)
	if err != nil {
		t.Fatal(err)
	}
	if a.Accept || a.Reason == nil || *a.Reason != "unsupported" {
		t.Fatalf("compressed offer accept = %#v", a)
	}
	// Rejected offers must not lock the receiver to their metadata.
	if a, err = r.HandleOffer(prepared.Offer); err != nil || !a.Accept {
		t.Fatalf("valid offer after rejects: %#v, %v", a, err)
	}
	// Changing immutable metadata on a follow-up is rejected.
	changed := prepared.Offer
	changed.Name = "other.bin"
	if _, err := r.HandleOffer(changed); !errors.Is(err, ErrBadTransfer) {
		t.Fatalf("changed metadata error = %v", err)
	}
	epoch := opts.Epoch + 1
	wrongEpoch, err := NewReceiver(ReceiverOptions{
		GroupKey: opts.GroupKey, Store: mustDropStore(t), ExpectedEpoch: &epoch,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := wrongEpoch.HandleOffer(prepared.Offer); !errors.Is(err, ErrBadTransfer) {
		t.Fatalf("wrong expected epoch error = %v", err)
	}
}

func TestCollisionName(t *testing.T) {
	cases := []struct {
		name string
		n    int
		want string
	}{
		{"a.txt", 0, "a.txt"},
		{"a.txt", 1, "a (1).txt"},
		{"archive.tar.gz", 2, "archive.tar (2).gz"},
		{"README", 3, "README (3)"},
		{".profile", 4, ".profile (4)"},
	}
	for _, tc := range cases {
		if got := collisionName(tc.name, tc.n); got != tc.want {
			t.Errorf("collisionName(%q,%d) = %q, want %q", tc.name, tc.n, got, tc.want)
		}
	}
}

func TestChunkFrameLengthMatchesManifestWithoutTag(t *testing.T) {
	// Guards the subtle distinction: Manifest.ChunkRef.Len is the post-
	// compression plaintext length, while ChunkFrame.ChunkLen includes the
	// 16-byte AEAD tag.
	data := dropData(70 << 10)
	s, _ := newDropStore(t)
	opts := dropOptions()
	prepared, err := PrepareDrop(context.Background(), bytes.NewReader(data), opts, s)
	if err != nil {
		t.Fatal(err)
	}
	ref := prepared.Manifest.Chunks[0]
	frame, err := prepared.FramesFor(FileAccept{
		TransferID: opts.TransferID, Accept: true, Concurrency: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	if frame[0].ChunkLen != ref.Len+16 || uint32(len(frame[0].Chunk)) != frame[0].ChunkLen {
		t.Fatalf("ref.Len=%d frame.ChunkLen=%d chunk=%d", ref.Len, frame[0].ChunkLen, len(frame[0].Chunk))
	}
}

func mustDropStore(t *testing.T) *cas.Store {
	t.Helper()
	s, _ := newDropStore(t)
	return s
}

// tamperStore returns modified bytes for one chunk id while still reporting
// the chunk as present. It simulates a corrupted local chunk cache.
type tamperStore struct {
	ChunkStore
	badID []byte
}

func (s *tamperStore) Get(id []byte) ([]byte, error) {
	data, err := s.ChunkStore.Get(id)
	if err != nil {
		return nil, err
	}
	if bytes.Equal(id, s.badID) {
		data = append([]byte(nil), data...)
		data[0] ^= 0x01
	}
	return data, nil
}

var _ ChunkStore = (*cas.Store)(nil)

func TestRestorePreparedDropKeepsSenderSeedUsable(t *testing.T) {
	senderStore, _ := newDropStore(t)
	prepared, err := PrepareDrop(context.Background(), bytes.NewReader(dropData(700<<10)), dropOptions(), senderStore)
	if err != nil {
		t.Fatal(err)
	}
	offerBytes, err := prepared.Offer.Encode()
	if err != nil {
		t.Fatal(err)
	}
	storedOffer, err := DecodeFileOffer(offerBytes)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := RestorePreparedDrop(storedOffer, prepared.ManifestBytes, prepared.BlobID, senderStore)
	if err != nil {
		t.Fatal(err)
	}
	receiverStore, _ := newDropStore(t)
	accept, err := NewReceiver(ReceiverOptions{
		GroupKey: dropOptions().GroupKey, Store: receiverStore, Concurrency: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	a, err := accept.HandleOffer(restored.Offer)
	if err != nil || !a.Accept {
		t.Fatalf("restored offer rejected: %+v %v", a, err)
	}
	frames := allDropFrames(t, restored, a)
	if len(frames) != len(prepared.Manifest.Chunks) {
		t.Fatalf("restored frames = %d, want %d", len(frames), len(prepared.Manifest.Chunks))
	}
	manifestOffer, err := restored.ManifestOffer()
	if err != nil || manifestOffer.Manifest == nil || manifestOffer.Chunks != nil {
		t.Fatalf("restored ManifestOffer = %+v, %v", manifestOffer, err)
	}
	badManifest := append([]byte(nil), prepared.ManifestBytes...)
	badManifest[len(badManifest)-1] ^= 1
	if _, err := RestorePreparedDrop(storedOffer, badManifest, prepared.BlobID, senderStore); err == nil {
		t.Fatal("restored tampered manifest was accepted")
	}
}

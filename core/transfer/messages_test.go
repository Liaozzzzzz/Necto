package transfer

import (
	"bytes"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/manifest"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func strptr(s string) *string { return &s }

func testOffer(t *testing.T) (FileOffer, manifest.Manifest) {
	t.Helper()
	fileKey := seq(0, 32)
	contentID := seq(0x20, 32)
	transferID := seq(0x10, 16)
	parts := [][]byte{[]byte("hello offer"), []byte("second chunk")}
	var refs []manifest.ChunkRef
	var offset uint64
	for i, p := range parts {
		s, err := chunk.Seal(fileKey, contentID, uint32(i), offset, p)
		if err != nil {
			t.Fatal(err)
		}
		refs = append(refs, manifest.ChunkRef{
			Offset: offset, Len: s.PlainLen, ChunkID: s.ChunkID,
			PlainLen: s.PlainLen, CID: s.CID,
		})
		offset += uint64(len(p))
	}
	m := manifest.Manifest{
		Version: 1, Name: "file.txt", Size: offset, Chunker: manifest.ChunkerFastCDC,
		Epoch: 3, Chunks: refs, Mime: strptr("text/plain"),
		CreatedAtMs: 1766000000000, Compress: manifest.CompressNone,
	}
	mb, err := m.Encode()
	if err != nil {
		t.Fatal(err)
	}
	digest, err := m.ID()
	if err != nil {
		t.Fatal(err)
	}
	offer := FileOffer{
		TransferID: transferID, Name: m.Name, Size: m.Size, Mime: m.Mime,
		ManifestDigest: digest, ChunkCount: uint32(len(refs)), Chunks: refs,
		Manifest: mb, Compress: 0, Mode: ModeDrop, KeepSeed: true, TTLMs: 0,
		ContentID: contentID, FileKey: fileKey,
	}
	return offer, m
}

func TestFileOfferRoundTrip(t *testing.T) {
	o, _ := testOffer(t)
	if err := o.Validate(); err != nil {
		t.Fatal(err)
	}
	b, err := o.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeFileOffer(b)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, o) {
		t.Fatalf("decoded offer =\n%#v\nwant\n%#v", got, o)
	}
	again, err := got.Encode()
	if err != nil || !bytes.Equal(again, b) {
		t.Fatalf("offer re-encode changed bytes: %v", err)
	}
}

func TestFileOfferWithoutInlineChunksOrManifest(t *testing.T) {
	o, _ := testOffer(t)
	o.Chunks = nil
	o.Manifest = nil
	if err := o.Validate(); err != nil {
		t.Fatalf("offer with only digest rejected: %v", err)
	}
	b, err := o.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeFileOffer(b)
	if err != nil {
		t.Fatal(err)
	}
	if got.Chunks != nil || got.Manifest != nil {
		t.Fatalf("optional fields did not decode as nil: %#v", got)
	}
}

func TestFileOfferValidation(t *testing.T) {
	base, m := testOffer(t)
	clone := func() FileOffer {
		o := base
		o.Chunks = append([]manifest.ChunkRef(nil), base.Chunks...)
		o.Manifest = append([]byte(nil), base.Manifest...)
		return o
	}
	run := func(name string, mutate func(*FileOffer), want error) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			o := clone()
			mutate(&o)
			if err := o.Validate(); !errors.Is(err, want) {
				t.Fatalf("Validate = %v, want %v", err, want)
			}
		})
	}
	run("transfer id", func(o *FileOffer) { o.TransferID = o.TransferID[:15] }, ErrBadTransfer)
	run("name traversal", func(o *FileOffer) { o.Name = "../evil" }, manifest.ErrBadManifest)
	run("digest length", func(o *FileOffer) { o.ManifestDigest = make([]byte, 31) }, ErrBadTransfer)
	run("chunk count", func(o *FileOffer) { o.ChunkCount++ }, ErrBadTransfer)
	run("chunk offset", func(o *FileOffer) { o.Chunks[1].Offset++ }, ErrBadTransfer)
	run("size without chunks", func(o *FileOffer) { o.ChunkCount = 0; o.Chunks = nil; o.Manifest = nil }, ErrBadTransfer)
	run("manifest digest", func(o *FileOffer) {
		o.ManifestDigest = append([]byte(nil), o.ManifestDigest...)
		o.ManifestDigest[0] ^= 1
	}, ErrBadTransfer)
	run("manifest size mismatch", func(o *FileOffer) { o.Size++ }, ErrBadTransfer)
	run("manifest compress mismatch", func(o *FileOffer) { o.Compress = 1 }, ErrBadTransfer)
	run("zero size with chunks", func(o *FileOffer) { o.Size = 0 }, ErrBadTransfer)
	if m.Size == 0 {
		t.Fatal("test fixture unexpectedly empty")
	}
}

func TestFileAcceptRoundTripAndValidation(t *testing.T) {
	reason := "storage full"
	a := FileAccept{
		TransferID: seq(1, 16), Accept: false, NeedManifest: true,
		Have: [][]byte{seq(0, 32), seq(1, 32)}, Reason: &reason, Concurrency: 16,
	}
	b, err := a.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeFileAccept(b)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, a) {
		t.Fatalf("decoded FileAccept = %#v, want %#v", got, a)
	}
	accepted := FileAccept{TransferID: seq(1, 16), Accept: true, Have: [][]byte{}, Concurrency: 8}
	b, err = accepted.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err = DecodeFileAccept(b)
	if err != nil || !got.Accept || len(got.Have) != 0 {
		t.Fatalf("accepted FileAccept = %#v, %v", got, err)
	}
	if _, err := (FileAccept{TransferID: seq(1, 16), Accept: false}).Encode(); !errors.Is(err, ErrBadTransfer) {
		t.Error("rejection without reason accepted")
	}
	if _, err := (FileAccept{TransferID: seq(1, 16), Accept: true, Concurrency: 17}).Encode(); !errors.Is(err, ErrBadTransfer) {
		t.Error("concurrency > 16 accepted")
	}
	if _, err := (FileAccept{TransferID: seq(1, 16), Accept: true, Have: [][]byte{{1}}}).Encode(); !errors.Is(err, ErrBadTransfer) {
		t.Error("short have chunk id accepted")
	}
}

func TestFileDoneAndCancel(t *testing.T) {
	reason := "checksum failed"
	done := FileDone{
		TransferID: seq(1, 16), BlobID: ids.BlobID([]byte("file")),
		Size: 100, ChunkCount: 2, OK: false, Reason: &reason,
	}
	b, err := done.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeFileDone(b)
	if err != nil || !reflect.DeepEqual(got, done) {
		t.Fatalf("FileDone round trip = %#v, %v", got, err)
	}
	if _, err := (FileDone{TransferID: seq(1, 16), BlobID: ids.BlobID(nil), Size: 1, ChunkCount: 0, OK: true}).Encode(); !errors.Is(err, ErrBadTransfer) {
		t.Error("FileDone non-empty size with 0 chunks accepted")
	}
	if _, err := (FileDone{TransferID: seq(1, 16), BlobID: make([]byte, 31), Size: 0}).Encode(); !errors.Is(err, ErrBadTransfer) {
		t.Error("FileDone short blob_id accepted")
	}
	for _, c := range []FileCancel{
		{TransferID: seq(2, 16), Reason: CancelChecksumMismatch},
		{TransferID: seq(2, 16), Reason: CancelReason(99)},
	} {
		b, err := c.Encode()
		if err != nil {
			t.Fatal(err)
		}
		got, err := DecodeFileCancel(b)
		if err != nil || !reflect.DeepEqual(got, c) {
			t.Fatalf("FileCancel round trip = %#v, %v", got, err)
		}
	}
	if CancelReason(99).String() != "unknown(99)" || CancelCancelled.String() != "cancelled" {
		t.Error("unexpected CancelReason.String")
	}
	if ModeDrop.String() != "drop" || Mode(99).String() != "unknown(99)" {
		t.Error("unexpected Mode.String")
	}
}

func TestChunkFetchAndChunkFrame(t *testing.T) {
	fileKey := seq(0, 32)
	contentID := seq(0x20, 32)
	tid := seq(0x10, 16)
	plain := []byte("hello chunk fetch")
	sealed, err := chunk.Seal(fileKey, contentID, 3, 99, plain)
	if err != nil {
		t.Fatal(err)
	}
	want := ChunkWant{
		ChunkID: sealed.ChunkID, Index: 3, Offset: 99,
		ChunkLen: uint32(len(sealed.Ciphertext)),
	}
	fetch := ChunkFetch{TransferID: tid, Want: []ChunkWant{want}}
	b, err := fetch.Encode()
	if err != nil {
		t.Fatal(err)
	}
	gotFetch, err := DecodeChunkFetch(b)
	if err != nil || !reflect.DeepEqual(gotFetch, fetch) {
		t.Fatalf("ChunkFetch round trip = %#v, %v", gotFetch, err)
	}
	frame := ChunkFrame{
		TransferID: tid, Index: want.Index, Offset: want.Offset,
		ChunkLen: want.ChunkLen, Chunk: sealed.Ciphertext,
	}
	b, err = frame.Encode()
	if err != nil {
		t.Fatal(err)
	}
	gotFrame, err := DecodeChunkFrame(b)
	if err != nil || !reflect.DeepEqual(gotFrame, frame) {
		t.Fatalf("ChunkFrame round trip = %#v, %v", gotFrame, err)
	}
	// The frame fields match the request used to pull it from CAS.
	if gotFrame.TransferID == nil || gotFrame.Index != gotFetch.Want[0].Index ||
		gotFrame.Offset != gotFetch.Want[0].Offset ||
		bytes.Equal(gotFrame.Chunk, sealed.Ciphertext) == false {
		t.Fatal("ChunkFrame fields do not match ChunkWant")
	}
	if _, err := (ChunkFrame{TransferID: tid, ChunkLen: 10, Chunk: make([]byte, 9)}).Encode(); !errors.Is(err, ErrBadTransfer) {
		t.Error("ChunkFrame chunk_len mismatch accepted")
	}
	if err := (ChunkWant{ChunkID: sealed.ChunkID, ChunkLen: 16}).Validate(); !errors.Is(err, ErrBadTransfer) {
		t.Error("ChunkWant of only tag size accepted")
	}
	many := ChunkFetch{TransferID: tid}
	for i := 0; i < 257; i++ {
		many.Want = append(many.Want, want)
	}
	if _, err := many.Encode(); !errors.Is(err, ErrBadTransfer) {
		t.Error("ChunkFetch with 257 wants accepted")
	}
}

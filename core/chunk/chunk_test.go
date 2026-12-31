package chunk

import (
	"bytes"
	"errors"
	"io"
	"testing"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

// pseudoData is a deterministic xorshift stream used only by tests.
func pseudoData(n int) []byte {
	out := make([]byte, n)
	x := uint64(0x9e3779b97f4a7c15)
	for i := range out {
		x ^= x << 13
		x ^= x >> 7
		x ^= x << 17
		out[i] = byte(x >> 24)
	}
	return out
}

func TestSplitSmallInputs(t *testing.T) {
	if got, err := Split(nil); err != nil || len(got) != 0 {
		t.Fatalf("Split(nil) = %v, %v", got, err)
	}
	for _, n := range []int{1, 100, MinSize - 1, MinSize} {
		data := pseudoData(n)
		parts, err := Split(data)
		if err != nil {
			t.Fatal(err)
		}
		if len(parts) != 1 || !bytes.Equal(parts[0], data) {
			t.Fatalf("n=%d: got %d chunks, want one equal chunk", n, len(parts))
		}
	}
}

func TestChunkerBoundariesAndRoundTrip(t *testing.T) {
	data := pseudoData(3*MaxSize + 12345)
	parts, err := Split(data)
	if err != nil {
		t.Fatal(err)
	}
	if len(parts) < 2 {
		t.Fatal("large deterministic input produced a single chunk")
	}
	var total int
	for i, p := range parts {
		if len(p) == 0 {
			t.Fatalf("chunk %d is empty", i)
		}
		if len(p) > MaxSize {
			t.Fatalf("chunk %d is %d bytes, max %d", i, len(p), MaxSize)
		}
		if i < len(parts)-1 && len(p) < MinSize {
			t.Fatalf("non-final chunk %d is %d bytes, min %d", i, len(p), MinSize)
		}
		if len(p) > MinSize {
			// chunks larger than min are allowed only up to max
		}
		total += len(p)
	}
	if total != len(data) {
		t.Fatalf("total %d != input %d", total, len(data))
	}
	// Reassembly must be bytes-identical.
	var joined []byte
	for _, p := range parts {
		joined = append(joined, p...)
	}
	if !bytes.Equal(joined, data) {
		t.Fatal("reassembled chunks differ from input")
	}
	again, err := Split(data)
	if err != nil {
		t.Fatal(err)
	}
	if len(again) != len(parts) {
		t.Fatalf("second split produced %d chunks, want %d", len(again), len(parts))
	}
	for i := range parts {
		if !bytes.Equal(again[i], parts[i]) {
			t.Fatalf("chunk %d differs across splits", i)
		}
	}
}

type smallReader struct {
	data []byte
	max  int
}

func (r *smallReader) Read(p []byte) (int, error) {
	if len(r.data) == 0 {
		return 0, io.EOF
	}
	n := len(p)
	if n > r.max {
		n = r.max
	}
	if n > len(r.data) {
		n = len(r.data)
	}
	copy(p, r.data[:n])
	r.data = r.data[n:]
	return n, nil
}

func TestChunkerStreamingMatchesInMemory(t *testing.T) {
	data := pseudoData(2*MaxSize + 777)
	want, err := Split(data)
	if err != nil {
		t.Fatal(err)
	}
	r := &smallReader{data: data, max: 777}
	c := NewChunker(r)
	var got [][]byte
	for {
		p, err := c.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, p)
	}
	if len(got) != len(want) {
		t.Fatalf("streaming produced %d chunks, in-memory %d", len(got), len(want))
	}
	for i := range got {
		if !bytes.Equal(got[i], want[i]) {
			t.Fatalf("streaming chunk %d differs", i)
		}
	}
	// Calling Next after EOF keeps returning EOF.
	if _, err := c.Next(); err != io.EOF {
		t.Fatalf("Next after EOF = %v", err)
	}
}

func TestChunkerAverageNearTarget(t *testing.T) {
	data := pseudoData(16 << 20)
	parts, err := Split(data)
	if err != nil {
		t.Fatal(err)
	}
	if len(parts) < 10 {
		t.Fatalf("only %d chunks in 16 MiB", len(parts))
	}
	avg := len(data) / len(parts)
	if avg < 150<<10 || avg > 400<<10 {
		t.Fatalf("average chunk size = %d, want roughly 256 KiB", avg)
	}
}

func TestAADLayout(t *testing.T) {
	got, err := AAD(seq(0x10, 32), 0x01020304, 0x0807060504030201, 0x0a0b0c0d)
	if err != nil {
		t.Fatal(err)
	}
	want := []byte(AADDomain)
	want = append(want, seq(0x10, 32)...)
	want = append(want, 0x04, 0x03, 0x02, 0x01, 0, 0, 0, 0)
	want = append(want, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08)
	want = append(want, 0x0d, 0x0c, 0x0b, 0x0a)
	if !bytes.Equal(got, want) {
		t.Fatalf("AAD = %x\nwant %x", got, want)
	}
	if len(got) != AADLength {
		t.Fatalf("AAD length = %d", len(got))
	}
	if len(got) != 69 {
		t.Fatalf("v2 AAD length = %d, want 69", len(got))
	}
	if _, err := AAD(make([]byte, 31), 0, 0, 0); !errors.Is(err, ErrBadChunk) {
		t.Error("short content_id accepted")
	}
}

func TestSealOpenAndDeterminism(t *testing.T) {
	fileKey := seq(0, 32)
	contentID := seq(0x20, 32)
	plain := []byte("hello chunk")
	sealed, err := Seal(fileKey, contentID, 3, 100, plain)
	if err != nil {
		t.Fatal(err)
	}
	if len(sealed.CID) != 32 || len(sealed.ChunkID) != 32 {
		t.Fatal("bad id length")
	}
	if len(sealed.Ciphertext) != len(plain)+crypto.TagSize || sealed.PlainLen != uint32(len(plain)) {
		t.Fatalf("ciphertext length = %d, plain_len = %d", len(sealed.Ciphertext), sealed.PlainLen)
	}
	if !bytes.Equal(sealed.CID, ids.CID(uint32(len(plain)), plain)) {
		t.Fatal("CID is not ids.CID")
	}
	if !bytes.Equal(sealed.ChunkID, ids.ChunkID(sealed.Ciphertext)) {
		t.Fatal("ChunkID is not BLAKE3(ciphertext)")
	}
	again, err := Seal(fileKey, contentID, 3, 100, plain)
	if err != nil || !bytes.Equal(again.Ciphertext, sealed.Ciphertext) ||
		!bytes.Equal(again.CID, sealed.CID) || !bytes.Equal(again.ChunkID, sealed.ChunkID) {
		t.Fatal("Seal is not deterministic")
	}
	got, err := Open(fileKey, contentID, 3, 100, sealed.Ciphertext, sealed.CID, sealed.PlainLen)
	if err != nil || !bytes.Equal(got, plain) {
		t.Fatalf("Open = %q, %v", got, err)
	}
	// The same plaintext with another content/item position must produce
	// a different ciphertext (AAD-bound).
	for name, call := range map[string]func() (Sealed, error){
		"index":  func() (Sealed, error) { return Seal(fileKey, contentID, 4, 100, plain) },
		"offset": func() (Sealed, error) { return Seal(fileKey, contentID, 3, 101, plain) },
		"content": func() (Sealed, error) {
			return Seal(fileKey, seq(0x21, 32), 3, 100, plain)
		},
		"file_key": func() (Sealed, error) {
			return Seal(seq(1, 32), contentID, 3, 100, plain)
		},
	} {
		other, err := call()
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Equal(other.Ciphertext, sealed.Ciphertext) {
			t.Errorf("%s change did not change ciphertext", name)
		}
	}
}

func TestOpenRejectsTamperingAndBadParams(t *testing.T) {
	fileKey := seq(0, 32)
	contentID := seq(0x10, 32)
	plain := pseudoData(1000)
	sealed, err := Seal(fileKey, contentID, 7, 4096, plain)
	if err != nil {
		t.Fatal(err)
	}
	open := func(ct, cid []byte, idx uint32, off uint64, plainLen uint32, key, content []byte) ([]byte, error) {
		return Open(key, content, idx, off, ct, cid, plainLen)
	}
	// Correct call.
	if _, err := open(sealed.Ciphertext, sealed.CID, 7, 4096, sealed.PlainLen, fileKey, contentID); err != nil {
		t.Fatal(err)
	}
	badCT := append([]byte(nil), sealed.Ciphertext...)
	badCT[10] ^= 1
	if _, err := open(badCT, sealed.CID, 7, 4096, sealed.PlainLen, fileKey, contentID); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("tampered ciphertext error = %v, want ErrDecrypt", err)
	}
	badCID := append([]byte(nil), sealed.CID...)
	badCID[0] ^= 1
	if _, err := open(sealed.Ciphertext, badCID, 7, 4096, sealed.PlainLen, fileKey, contentID); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("bad cid error = %v, want ErrDecrypt", err)
	}
	if _, err := open(sealed.Ciphertext, sealed.CID, 8, 4096, sealed.PlainLen, fileKey, contentID); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("index change error = %v, want ErrDecrypt", err)
	}
	if _, err := open(sealed.Ciphertext, sealed.CID, 7, 4097, sealed.PlainLen, fileKey, contentID); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("offset change error = %v, want ErrDecrypt", err)
	}
	if _, err := open(sealed.Ciphertext, sealed.CID, 7, 4096, sealed.PlainLen, fileKey, seq(0x11, 32)); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("content change error = %v, want ErrDecrypt", err)
	}
	if _, err := open(sealed.Ciphertext, sealed.CID, 7, 4096, sealed.PlainLen, seq(1, 32), contentID); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("key change error = %v, want ErrDecrypt", err)
	}
	if _, err := open(sealed.Ciphertext, sealed.CID, 7, 4096, sealed.PlainLen+1, fileKey, contentID); !errors.Is(err, ErrBadChunk) {
		t.Errorf("wrong plain_len error = %v, want ErrBadChunk", err)
	}
	if _, err := open(nil, sealed.CID, 7, 4096, sealed.PlainLen, fileKey, contentID); !errors.Is(err, ErrBadChunk) {
		t.Errorf("empty ciphertext error = %v, want ErrBadChunk", err)
	}
	if _, err := Seal(fileKey, contentID, 0, 0, nil); !errors.Is(err, ErrBadChunk) {
		t.Error("empty plaintext accepted")
	}
	if _, err := Seal(fileKey, contentID, 0, 0, make([]byte, MaxSize+1)); !errors.Is(err, ErrBadChunk) {
		t.Error("oversize plaintext accepted")
	}
}

package ids

import (
	"bytes"
	"encoding/hex"
	"strings"
	"testing"
)

func mustHex(t *testing.T, s string) string {
	t.Helper()
	_, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestDeviceIDVector(t *testing.T) {
	// Frozen golden vector: Ed25519 public key of 32 zero bytes.
	pub := make([]byte, 32)
	got, err := DeviceID(pub)
	if err != nil {
		t.Fatal(err)
	}
	want := mustHex(t, "489a373cc85ad4e628f6eb4ca650bc38")
	if hex.EncodeToString(got) != want {
		t.Fatalf("DeviceID(zero pub) = %x, want %s", got, want)
	}
	if len(got) != DeviceIDSize {
		t.Fatalf("len = %d, want %d", len(got), DeviceIDSize)
	}
}

func TestDeviceIDRejectsBadKeyLength(t *testing.T) {
	for _, n := range []int{0, 31, 33, 64} {
		if _, err := DeviceID(make([]byte, n)); err == nil {
			t.Errorf("DeviceID(%d bytes) unexpectedly succeeded", n)
		}
	}
}

func TestContentIDVectors(t *testing.T) {
	// Frozen golden vectors for kind=0 (text/plain).
	vectors := []struct {
		payload string
		hex     string
	}{
		{"", "4e8ed1210e031355c011df751e68b9ee5da9058f90af4f73d46ec7cf68700be4"},
		{"hello", "9981ce05336e7f7cdbaa0967a96b393bcd23d804fa9519ebd907d82f0ca3ef93"},
		{"hello ", "ed80909ef1263f869cd8051b356ab27c7dbf3c1e02b558ed7a89757ba139f8e6"},
		{"hello\n", "1c7663527327041328dbf7c79d6da6eae35487926cd2a87af107b71848d94f09"},
		{"a", "6109a5947b93d2b08b92114aede2732b8846c5fd297cdde75ff265c4ea72d43a"},
		{"a ", "d3d8badf93f0d468b2e1fd1f163545ee81f845f0388b38376adb4769a3aea1c7"},
	}
	for _, v := range vectors {
		got := hex.EncodeToString(ContentID(0, []byte(v.payload)))
		if got != v.hex {
			t.Errorf("ContentID(0, %q) = %s, want %s", v.payload, got, v.hex)
		}
	}
	// Whitespace is significant: the implementation must not trim.
	if bytes.Equal(ContentID(0, []byte("hello")), ContentID(0, []byte("hello "))) {
		t.Fatal(`"hello" and "hello " must have different content ids`)
	}
	if !bytes.Equal(ContentID(0, []byte("hello")), ContentID(0, []byte("hel"+"lo"))) {
		t.Fatal("stable content id expected for identical bytes")
	}
	if bytes.Equal(ContentID(0, []byte("same")), ContentID(1, []byte("same"))) {
		t.Fatal("kind must be domain-separated")
	}
	if len(ContentID(0, nil)) != ContentIDSize {
		t.Fatal("wrong content id length")
	}
}

func TestChunkHashVectors(t *testing.T) {
	abc := []byte("abc")
	// BLAKE3("abc") is the well-known test vector.
	const abcHash = "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85"
	if got := hex.EncodeToString(ChunkID(abc)); got != abcHash {
		t.Errorf("ChunkID(abc) = %s", got)
	}
	if got := hex.EncodeToString(BlobID(abc)); got != abcHash {
		t.Errorf("BlobID(abc) = %s", got)
	}
	if got := hex.EncodeToString(ManifestID(abc)); got != abcHash {
		t.Errorf("ManifestID(abc) = %s", got)
	}
	if !bytes.Equal(ChunkID(abc), ChunkID(append([]byte(nil), abc...))) {
		t.Fatal("ChunkID must be deterministic")
	}
	if bytes.Equal(ChunkID([]byte("abc")), ChunkID([]byte("abd"))) {
		t.Fatal("different ciphertext must produce different chunk ids")
	}
}

func TestCIDVectorAndDomainSeparation(t *testing.T) {
	// CID(plain_len=3, encoded="abc") frozen golden value.
	got := hex.EncodeToString(CID(3, []byte("abc")))
	const want = "07f0c5c6d4a4c4c869cb91a9f99e50b532d18201b9e9179a96e9a422bf457b2e"
	if got != want {
		t.Fatalf("CID(3, abc) = %s, want %s", got, want)
	}
	if bytes.Equal(CID(3, []byte("abc")), CID(4, []byte("abc"))) {
		t.Fatal("plain_len must be part of the cid input")
	}
	if bytes.Equal(CID(3, []byte("abc")), ChunkID([]byte("abc"))) {
		t.Fatal("cid must not equal a raw BLAKE3 hash")
	}
	if len(CID(3, []byte("abc"))) != CIDSize {
		t.Fatal("wrong cid length")
	}
}

func TestUUIDv7(t *testing.T) {
	entropy := bytes.NewReader([]byte{0, 1, 2, 3, 4, 5, 6, 7, 8, 9})
	const ts = int64(0x0123456789ab)
	got, err := UUIDv7(ts, entropy)
	if err != nil {
		t.Fatal(err)
	}
	const want = "0123456789ab70018203040506070809"
	if hex.EncodeToString(got) != want {
		t.Fatalf("UUIDv7 = %x, want %s", got, want)
	}
	if got[6]>>4 != 7 {
		t.Errorf("version nibble = %x, want 7", got[6]>>4)
	}
	if got[8]>>6 != 2 {
		t.Errorf("variant bits = %b, want 10", got[8]>>6)
	}
	// Timestamp occupies the first 48 bits.
	var gotTS int64
	for _, b := range got[:6] {
		gotTS = gotTS<<8 | int64(b)
	}
	if gotTS != ts {
		t.Errorf("timestamp = %x, want %x", gotTS, ts)
	}
}

func TestUUIDv7RejectsInvalidInput(t *testing.T) {
	if _, err := UUIDv7(-1, bytes.NewReader(make([]byte, 10))); err == nil {
		t.Error("negative timestamp must fail")
	}
	if _, err := UUIDv7(1<<48, bytes.NewReader(make([]byte, 10))); err == nil {
		t.Error("timestamp above 48 bits must fail")
	}
	if _, err := UUIDv7(0, bytes.NewReader([]byte{1, 2, 3})); err == nil {
		t.Error("short entropy must fail")
	}
	if _, err := UUIDv7(0, nil); err == nil {
		t.Error("nil entropy must fail")
	}
}

func TestRandomIDs(t *testing.T) {
	for _, n := range []int{1, 16, 32} {
		id, err := RandomID(n)
		if err != nil || len(id) != n {
			t.Fatalf("RandomID(%d) = %d, %v", n, len(id), err)
		}
	}
	if _, err := RandomID(0); err == nil {
		t.Error("RandomID(0) must fail")
	}
	group, err := NewGroupID()
	if err != nil || len(group) != GroupIDSize {
		t.Fatalf("NewGroupID = %d, %v", len(group), err)
	}
	transfer, err := NewTransferID()
	if err != nil || len(transfer) != TransferIDSize {
		t.Fatalf("NewTransferID = %d, %v", len(transfer), err)
	}
	if strings.TrimSpace(Hex(group)) == "" {
		t.Fatal("Hex returned empty")
	}
}

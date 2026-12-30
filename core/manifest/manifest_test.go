package manifest

import (
	"bytes"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/ids"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func strptr(s string) *string { return &s }

func testManifest(t *testing.T) (Manifest, [][]byte, []chunk.Sealed) {
	t.Helper()
	groupKey := seq(0, 32)
	transferID := seq(0x10, 16)
	parts := [][]byte{[]byte("hello manifest"), []byte("second part")}
	var sealed []chunk.Sealed
	var refs []ChunkRef
	var offset uint64
	for i, p := range parts {
		s, err := chunk.Seal(groupKey, transferID, uint32(i), offset, p)
		if err != nil {
			t.Fatal(err)
		}
		sealed = append(sealed, s)
		refs = append(refs, ChunkRef{
			Offset: offset, Len: s.PlainLen, ChunkID: s.ChunkID,
			PlainLen: s.PlainLen, CID: s.CID,
		})
		offset += uint64(len(p))
	}
	m := Manifest{
		Version: 1, Name: "hello.txt", Size: offset, Chunker: ChunkerFastCDC,
		Epoch: 3, Chunks: refs, Mime: strptr("text/plain"),
		CreatedAtMs: 1766000000000, Compress: CompressNone,
	}
	return m, parts, sealed
}

func TestManifestRoundTrip(t *testing.T) {
	m, parts, sealed := testManifest(t)
	if err := m.Validate(); err != nil {
		t.Fatal(err)
	}
	b, err := m.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := Decode(b)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, m) {
		t.Fatalf("decoded manifest =\n%#v\nwant\n%#v", got, m)
	}
	again, err := got.Encode()
	if err != nil || !bytes.Equal(again, b) {
		t.Fatalf("manifest re-encode changed bytes: %v", err)
	}
	id, err := m.ID()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(id, ids.ManifestID(b)) {
		t.Fatal("manifest ID is not BLAKE3(canonical manifest)")
	}
	// Every manifest ref points at a chunk that decrypts back to the input.
	transferID := seq(0x10, 16)
	groupKey := seq(0, 32)
	var all []byte
	for i, ref := range m.Chunks {
		plain, err := chunk.Open(groupKey, transferID, uint32(i), ref.Offset, sealed[i].Ciphertext, ref.CID, ref.PlainLen)
		if err != nil {
			t.Fatalf("chunk %d: %v", i, err)
		}
		if len(plain) != int(ref.PlainLen) || !bytes.Equal(plain, parts[i]) {
			t.Fatalf("chunk %d plaintext mismatch", i)
		}
		all = append(all, plain...)
	}
	if uint64(len(all)) != m.Size {
		t.Fatalf("assembled %d bytes, manifest size %d", len(all), m.Size)
	}
}

func TestManifestEmptyAndWholeFile(t *testing.T) {
	empty := Manifest{
		Version: 1, Name: "empty.txt", Chunker: ChunkerWholeFile, Epoch: 1,
		CreatedAtMs: 1, Compress: CompressNone,
	}
	if err := empty.Validate(); err != nil {
		t.Fatalf("empty manifest rejected: %v", err)
	}
	b, err := empty.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Decode(b); err != nil {
		t.Fatal(err)
	}
	m, _, _ := testManifest(t)
	one := m
	one.Chunker = ChunkerWholeFile
	one.Chunks = one.Chunks[:1]
	one.Size = uint64(one.Chunks[0].PlainLen)
	one.Chunks[0].Offset = 0
	if err := one.Validate(); err != nil {
		t.Fatalf("valid whole-file manifest rejected: %v", err)
	}
}

func TestManifestValidation(t *testing.T) {
	base, _, _ := testManifest(t)
	clone := func() Manifest {
		m := base
		m.Chunks = append([]ChunkRef(nil), base.Chunks...)
		return m
	}
	run := func(name string, mutate func(*Manifest), want error) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			m := clone()
			mutate(&m)
			if err := m.Validate(); !errors.Is(err, want) {
				t.Fatalf("Validate = %v, want %v", err, want)
			}
		})
	}
	run("version", func(m *Manifest) { m.Version = 2 }, ErrBadManifest)
	run("name", func(m *Manifest) { m.Name = "../etc/passwd" }, ErrBadManifest)
	run("chunker", func(m *Manifest) { m.Chunker = 9 }, ErrBadManifest)
	run("compress", func(m *Manifest) { m.Compress = 9 }, ErrBadManifest)
	run("size mismatch", func(m *Manifest) { m.Size++ }, ErrBadManifest)
	run("gap offset", func(m *Manifest) { m.Chunks[1].Offset++ }, ErrBadManifest)
	run("bad chunk id", func(m *Manifest) { m.Chunks[0].ChunkID = make([]byte, 31) }, ErrBadManifest)
	run("bad cid", func(m *Manifest) { m.Chunks[0].CID = make([]byte, 31) }, ErrBadManifest)
	run("len mismatch without compression", func(m *Manifest) { m.Chunks[0].Len = 1 }, ErrBadManifest)
	run("zero plain len", func(m *Manifest) { m.Chunks[0].PlainLen = 0 }, ErrBadManifest)
	run("too large", func(m *Manifest) { m.Chunks[0].PlainLen = chunk.MaxSize + 1 }, ErrBadManifest)
	run("whole file multiple chunks", func(m *Manifest) { m.Chunker = ChunkerWholeFile }, ErrBadManifest)
	run("nonempty file without chunks", func(m *Manifest) { m.Chunks = nil }, ErrBadManifest)
	run("empty file with chunks", func(m *Manifest) { m.Size = 0 }, ErrBadManifest)
}

func TestValidateName(t *testing.T) {
	for _, name := range []string{"hello.txt", "文件.txt", "a b.png", ".gitignore", "a.tar.gz"} {
		if err := ValidateName(name); err != nil {
			t.Errorf("valid name %q rejected: %v", name, err)
		}
	}
	for _, name := range []string{
		"", ".", "..", "a/b", "a\\b", "a\x00b", "CON", "con.txt",
		"LPT1.log", "trail.", "trail ",
	} {
		if err := ValidateName(name); err == nil {
			t.Errorf("invalid name %q accepted", name)
		}
	}
}

func TestManifestCompressZstdLen(t *testing.T) {
	m, _, _ := testManifest(t)
	m.Compress = CompressZstd
	m.Chunks[0].Len = 3 // compressed size smaller than plain_len
	if err := m.Validate(); err != nil {
		t.Fatalf("zstd-sized chunk rejected: %v", err)
	}
}

func TestManifestDecodeSkipsUnknownKeys(t *testing.T) {
	m, _, _ := testManifest(t)
	b, _ := m.Encode()
	v, err := codec.Decode(b)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := codec.AsMap(v)
	raw[99] = "future field"
	chunks, _ := codec.AsArray(raw[6])
	first, _ := codec.AsMap(chunks[0])
	first[42] = uint64(7)
	b2, err := codec.Encode(raw)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Decode(b2); err != nil {
		t.Fatalf("manifest with unknown keys rejected: %v", err)
	}
}

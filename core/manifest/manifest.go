// Package manifest implements the encrypted file manifest described in
// docs/transfer.md §4. The manifest is sent inside an encrypted Envelope (or
// referenced by FileOffer) and never exposes chunk ids to the NAS in clear.
package manifest

import (
	"errors"
	"fmt"
	"path"
	"strings"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/ids"
)

// Version is the only Manifest.version value implemented.
const Version uint8 = 1

// Chunker identifiers (Manifest.chunker).
const (
	ChunkerFastCDC   uint8 = 0 // fastcdc-256k-normalized
	ChunkerWholeFile uint8 = 1
)

// Compress identifiers (Manifest.compress).
const (
	CompressNone uint8 = 0
	CompressZstd uint8 = 1 // reserved, not implemented by chunk.Seal yet
)

var (
	// ErrBadManifest means a manifest field, name, or chunk list is invalid.
	ErrBadManifest = errors.New("manifest: invalid manifest")
)

// ChunkRef is one element of Manifest.chunks (transfer.md §4.1).
type ChunkRef struct {
	Offset   uint64
	Len      uint32 // encoded (possibly compressed) plaintext length
	ChunkID  []byte // BLAKE3(ciphertext), 32 bytes
	PlainLen uint32 // original plaintext length
	CID      []byte // convergent key input, 32 bytes
}

// Manifest is the decrypted file manifest.
type Manifest struct {
	Version     uint8
	Name        string
	Size        uint64
	Chunker     uint8
	Epoch       uint32
	Chunks      []ChunkRef
	Mime        *string
	CreatedAtMs int64
	Compress    uint8
}

// ValidateName rejects empty names, path separators, NUL, ., .., Windows
// device names and names with trailing spaces/dots. The manifest name is a
// single path segment; accepting "../" here would become a traversal bug at
// the receiving file writer.
func ValidateName(name string) error {
	if name == "" {
		return fmt.Errorf("%w: empty file name", ErrBadManifest)
	}
	if name == "." || name == ".." {
		return fmt.Errorf("%w: invalid file name %q", ErrBadManifest, name)
	}
	if strings.ContainsAny(name, "/\\\x00") {
		return fmt.Errorf("%w: file name contains a path separator or NUL", ErrBadManifest)
	}
	if strings.HasSuffix(name, " ") || strings.HasSuffix(name, ".") {
		return fmt.Errorf("%w: file name ends with a space or dot", ErrBadManifest)
	}
	base := name
	if dot := strings.IndexByte(base, '.'); dot >= 0 {
		base = base[:dot]
	}
	switch strings.ToUpper(base) {
	case "CON", "PRN", "AUX", "NUL",
		"COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		return fmt.Errorf("%w: Windows reserved file name %q", ErrBadManifest, name)
	}
	return nil
}

// MaxRelPathBytes is the largest relative path accepted in folder-sync
// manifests. It is generous for real trees while keeping one path's metadata
// comfortably below a frame limit.
const MaxRelPathBytes = 4096

// ValidateRelPath validates a slash-separated folder-relative file path. Every
// segment must be a safe single-segment name so a remote peer can never escape
// the configured sync root. Backslashes are rejected rather than treated as
// separators; paths are always normalized to forward slashes on the wire.
func ValidateRelPath(rel string) error {
	if rel == "" || len(rel) > MaxRelPathBytes {
		return fmt.Errorf("%w: relative path length %d", ErrBadManifest, len(rel))
	}
	if strings.HasPrefix(rel, "/") || strings.HasSuffix(rel, "/") {
		return fmt.Errorf("%w: relative path %q has a leading or trailing slash", ErrBadManifest, rel)
	}
	segments := strings.Split(rel, "/")
	if len(segments) > 128 {
		return fmt.Errorf("%w: relative path has too many segments", ErrBadManifest)
	}
	for _, segment := range segments {
		if err := ValidateName(segment); err != nil {
			return err
		}
		if strings.ContainsAny(segment, ":") {
			return fmt.Errorf("%w: segment %q contains a colon", ErrBadManifest, segment)
		}
		if segment == ".necto" || strings.HasPrefix(segment, ".necto-") ||
			strings.HasSuffix(segment, ".necto-part") {
			return fmt.Errorf("%w: segment %q is reserved for Necto staging", ErrBadManifest, segment)
		}
	}
	if path.Clean(rel) != rel {
		return fmt.Errorf("%w: relative path %q is not normalized", ErrBadManifest, rel)
	}
	return nil
}

// Validate checks the ChunkRef fields in isolation; the caller checks offsets
// and sizes across the manifest.
func (r ChunkRef) Validate(compress uint8) error {
	if len(r.ChunkID) != ids.ChunkIDSize {
		return fmt.Errorf("%w: chunk_id is %d bytes", ErrBadManifest, len(r.ChunkID))
	}
	if len(r.CID) != ids.CIDSize {
		return fmt.Errorf("%w: cid is %d bytes", ErrBadManifest, len(r.CID))
	}
	if r.PlainLen == 0 || r.PlainLen > chunk.MaxSize {
		return fmt.Errorf("%w: plain_len %d out of range", ErrBadManifest, r.PlainLen)
	}
	if r.Len == 0 || r.Len > chunk.MaxSize {
		return fmt.Errorf("%w: len %d out of range", ErrBadManifest, r.Len)
	}
	if compress == CompressNone && r.Len != r.PlainLen {
		return fmt.Errorf("%w: compress=none requires len == plain_len", ErrBadManifest)
	}
	return nil
}

// Validate checks all manifest invariants: version, file name, chunker and
// compression ids, chunk field ranges, contiguous offsets, and total size.
func (m Manifest) Validate() error {
	if m.Version != Version {
		return fmt.Errorf("%w: version %d, want %d", ErrBadManifest, m.Version, Version)
	}
	if err := ValidateName(m.Name); err != nil {
		return err
	}
	switch m.Chunker {
	case ChunkerFastCDC, ChunkerWholeFile:
	default:
		return fmt.Errorf("%w: unknown chunker %d", ErrBadManifest, m.Chunker)
	}
	switch m.Compress {
	case CompressNone, CompressZstd:
	default:
		return fmt.Errorf("%w: unknown compress %d", ErrBadManifest, m.Compress)
	}
	if m.Chunker == ChunkerWholeFile && len(m.Chunks) > 1 {
		return fmt.Errorf("%w: whole-file chunker has %d chunks", ErrBadManifest, len(m.Chunks))
	}
	if m.Size == 0 && len(m.Chunks) != 0 {
		return fmt.Errorf("%w: empty file has chunks", ErrBadManifest)
	}
	if m.Size > 0 && len(m.Chunks) == 0 {
		return fmt.Errorf("%w: non-empty file has no chunks", ErrBadManifest)
	}
	var offset uint64
	for i, ref := range m.Chunks {
		if err := ref.Validate(m.Compress); err != nil {
			return fmt.Errorf("%w: chunk %d: %v", ErrBadManifest, i, err)
		}
		if ref.Offset != offset {
			return fmt.Errorf("%w: chunk %d offset %d, want %d", ErrBadManifest, i, ref.Offset, offset)
		}
		offset += uint64(ref.PlainLen)
		if offset < uint64(ref.PlainLen) {
			return fmt.Errorf("%w: size overflow", ErrBadManifest)
		}
	}
	if offset != m.Size {
		return fmt.Errorf("%w: sum of plain_len %d != size %d", ErrBadManifest, offset, m.Size)
	}
	return nil
}

func (r ChunkRef) toMap() map[uint8]any {
	return map[uint8]any{
		1: r.Offset,
		2: r.Len,
		3: r.ChunkID,
		4: r.PlainLen,
		5: r.CID,
	}
}

// ToMap returns the integer-keyed CBOR map representation of r, for embedding
// in FileOffer.chunks and other messages.
func (r ChunkRef) ToMap() map[uint8]any { return r.toMap() }

func decodeChunkRef(v any) (ChunkRef, error) {
	var r ChunkRef
	m, err := codec.AsMap(v)
	if err != nil {
		return r, err
	}
	if r.Offset, err = codec.GetUint(m, 1); err != nil {
		return r, err
	}
	if r.Len, err = codec.GetUint32(m, 2); err != nil {
		return r, err
	}
	if r.ChunkID, err = codec.GetBytes(m, 3); err != nil {
		return r, err
	}
	if r.PlainLen, err = codec.GetUint32(m, 4); err != nil {
		return r, err
	}
	if r.CID, err = codec.GetBytes(m, 5); err != nil {
		return r, err
	}
	return r, nil
}

// DecodeChunkRef decodes one already-unmarshalled CBOR value into a ChunkRef.
func DecodeChunkRef(v any) (ChunkRef, error) { return decodeChunkRef(v) }

// Encode returns the canonical CBOR of the manifest (integer-keyed map).
func (m Manifest) Encode() ([]byte, error) {
	if err := m.Validate(); err != nil {
		return nil, err
	}
	chunks := make([]any, len(m.Chunks))
	for i, r := range m.Chunks {
		chunks[i] = r.toMap()
	}
	var mime any
	if m.Mime != nil {
		mime = *m.Mime
	}
	b, err := codec.Encode(map[uint8]any{
		1: m.Version,
		2: m.Name,
		3: m.Size,
		4: m.Chunker,
		5: m.Epoch,
		6: chunks,
		7: mime,
		8: m.CreatedAtMs,
		9: m.Compress,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	return b, nil
}

// Decode parses and validates a canonical CBOR manifest.
func Decode(data []byte) (Manifest, error) {
	var m Manifest
	v, err := codec.Decode(data)
	if err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	raw, err := codec.AsMap(v)
	if err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	if m.Version, err = codec.GetUint8(raw, 1); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	if m.Name, err = codec.GetText(raw, 2); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	if m.Size, err = codec.GetUint(raw, 3); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	if m.Chunker, err = codec.GetUint8(raw, 4); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	if m.Epoch, err = codec.GetUint32(raw, 5); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	rawChunks, err := codec.GetArray(raw, 6)
	if err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	m.Chunks = make([]ChunkRef, len(rawChunks))
	for i, rc := range rawChunks {
		r, err := decodeChunkRef(rc)
		if err != nil {
			return m, fmt.Errorf("%w: chunk %d: %v", ErrBadManifest, i, err)
		}
		m.Chunks[i] = r
	}
	if m.Mime, err = codec.GetOptionalText(raw, 7); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	if m.CreatedAtMs, err = codec.GetInt(raw, 8); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	if m.Compress, err = codec.GetUint8(raw, 9); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadManifest, err)
	}
	if err := m.Validate(); err != nil {
		return m, err
	}
	return m, nil
}

// ID returns manifest_id / manifest_digest: BLAKE3(canonical plaintext CBOR).
func (m Manifest) ID() ([]byte, error) {
	b, err := m.Encode()
	if err != nil {
		return nil, err
	}
	return ids.ManifestID(b), nil
}

// Package transfer implements the P0 file-drop message bodies from
// docs/protocol.md §7.4–§7.6 and docs/transfer.md §9.1.
package transfer

import (
	"bytes"
	"errors"
	"fmt"
	"path"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/manifest"
)

// ErrBadTransfer means a transfer message is structurally invalid.
var ErrBadTransfer = errors.New("transfer: invalid message")

// Mode is FileOffer.mode. Drop is a one-off delivery, sync is a bidirectional
// folder update and backup is a one-way versioned copy.
type Mode uint8

const (
	ModeDrop   Mode = 0
	ModeSync   Mode = 1
	ModeBackup Mode = 2
)

func (m Mode) String() string {
	switch m {
	case ModeDrop:
		return "drop"
	case ModeSync:
		return "sync"
	case ModeBackup:
		return "backup"
	default:
		return fmt.Sprintf("unknown(%d)", uint8(m))
	}
}

// CancelReason is FileCancel.reason.
type CancelReason uint8

const (
	CancelUnknown          CancelReason = 0
	CancelChecksumMismatch CancelReason = 1
	CancelStorageFull      CancelReason = 2
	CancelTimeout          CancelReason = 3
	CancelRejected         CancelReason = 4
	CancelCancelled        CancelReason = 5
)

func (r CancelReason) String() string {
	switch r {
	case CancelUnknown:
		return "unknown"
	case CancelChecksumMismatch:
		return "checksum_mismatch"
	case CancelStorageFull:
		return "storage_full"
	case CancelTimeout:
		return "timeout"
	case CancelRejected:
		return "rejected"
	case CancelCancelled:
		return "cancelled"
	default:
		return fmt.Sprintf("unknown(%d)", uint8(r))
	}
}

// FileOffer is the 0x0020 message: a drop intent.
type FileOffer struct {
	TransferID     []byte
	Name           string
	Size           uint64
	Mime           *string
	ManifestDigest []byte
	ChunkCount     uint32
	Chunks         []manifest.ChunkRef // nil = CBOR null (manifest needed separately)
	Manifest       []byte              // canonical plaintext manifest CBOR, or nil
	Compress       uint8
	Mode           Mode
	KeepSeed       bool
	TTLMs          uint64

	// Folder-sync metadata (zero for ModeDrop). FolderID identifies the shared
	// folder, RelPath is the slash-separated path inside it, BaseHash is the
	// last content hash the sender believed both sides shared (nil for a new
	// file), and FileHash is the hash of the offered content. Vector is an
	// opaque canonical vector-clock value owned by core/foldersync.
	FolderID []byte
	RelPath  string
	BaseHash []byte
	FileHash []byte
	Vector   []byte
	MtimeMs  int64
	// OriginID is the item identity for drop offers (field 19, 16 bytes).
	OriginID []byte
	// ContentID is the stable item content hash (plaintext BlobID, field 20).
	// It is the file-level AAD identity shared by every group's copy.
	ContentID []byte
	// FileKey is the random 32-byte per-item content key (field 21). It is
	// carried inside the group-key-encrypted FileOffer body and must be stored
	// in the protected key store, never in the plaintext transfers row.
	FileKey []byte
}

// Validate checks field lengths, the safe name, inline manifest consistency,
// and that inline chunks are internally consistent.
func (o FileOffer) Validate() error {
	if len(o.TransferID) != ids.TransferIDSize {
		return fmt.Errorf("%w: transfer_id is %d bytes", ErrBadTransfer, len(o.TransferID))
	}
	if err := manifest.ValidateName(o.Name); err != nil {
		return err
	}
	if len(o.ManifestDigest) != ids.ManifestIDSize {
		return fmt.Errorf("%w: manifest_digest is %d bytes", ErrBadTransfer, len(o.ManifestDigest))
	}
	if len(o.OriginID) != 0 && len(o.OriginID) != ids.GroupIDSize {
		return fmt.Errorf("%w: origin_id is %d bytes", ErrBadTransfer, len(o.OriginID))
	}
	if len(o.ContentID) != 0 && len(o.ContentID) != ids.BlobIDSize {
		return fmt.Errorf("%w: content_id is %d bytes", ErrBadTransfer, len(o.ContentID))
	}
	if len(o.FileKey) != 0 && len(o.FileKey) != crypto.KeySize {
		return fmt.Errorf("%w: file_key is %d bytes", ErrBadTransfer, len(o.FileKey))
	}
	if o.Size == 0 && o.ChunkCount != 0 {
		return fmt.Errorf("%w: empty file has chunk_count %d", ErrBadTransfer, o.ChunkCount)
	}
	if o.Size > 0 && o.ChunkCount == 0 {
		return fmt.Errorf("%w: non-empty file has chunk_count 0", ErrBadTransfer)
	}
	switch o.Mode {
	case ModeDrop, ModeSync, ModeBackup:
	default:
		return fmt.Errorf("%w: unknown file offer mode %d", ErrBadTransfer, o.Mode)
	}
	if o.Mode == ModeDrop {
		if len(o.FolderID) != 0 || o.RelPath != "" || len(o.BaseHash) != 0 ||
			len(o.FileHash) != 0 || len(o.Vector) != 0 || o.MtimeMs != 0 {
			return fmt.Errorf("%w: drop offer carries folder-sync metadata", ErrBadTransfer)
		}
	} else {
		if len(o.FolderID) != 16 {
			return fmt.Errorf("%w: folder_id is %d bytes, want 16", ErrBadTransfer, len(o.FolderID))
		}
		if err := manifest.ValidateRelPath(o.RelPath); err != nil {
			return fmt.Errorf("%w: %v", ErrBadTransfer, err)
		}
		if path.Base(o.RelPath) != o.Name {
			return fmt.Errorf("%w: offer name %q is not the basename of %q", ErrBadTransfer, o.Name, o.RelPath)
		}
		if len(o.FileHash) != 32 {
			return fmt.Errorf("%w: file_hash is %d bytes, want 32", ErrBadTransfer, len(o.FileHash))
		}
		if len(o.BaseHash) != 0 && len(o.BaseHash) != 32 {
			return fmt.Errorf("%w: base_hash is %d bytes, want 0 or 32", ErrBadTransfer, len(o.BaseHash))
		}
		if len(o.Vector) == 0 || len(o.Vector) > 4096 {
			return fmt.Errorf("%w: vector length %d out of range", ErrBadTransfer, len(o.Vector))
		}
		if o.MtimeMs < 0 {
			return fmt.Errorf("%w: negative mtime_ms", ErrBadTransfer)
		}
	}
	if o.Chunks != nil {
		if uint64(len(o.Chunks)) != uint64(o.ChunkCount) {
			return fmt.Errorf("%w: chunks has %d entries, chunk_count is %d", ErrBadTransfer, len(o.Chunks), o.ChunkCount)
		}
		var offset uint64
		for i, ref := range o.Chunks {
			if err := ref.Validate(o.Compress); err != nil {
				return fmt.Errorf("%w: chunk %d: %v", ErrBadTransfer, i, err)
			}
			if ref.Offset != offset {
				return fmt.Errorf("%w: chunk %d offset %d, want %d", ErrBadTransfer, i, ref.Offset, offset)
			}
			offset += uint64(ref.PlainLen)
		}
		if o.Size > 0 && offset != o.Size {
			return fmt.Errorf("%w: chunk plain lengths sum %d, size %d", ErrBadTransfer, offset, o.Size)
		}
	}
	if o.Manifest != nil {
		m, err := manifest.Decode(o.Manifest)
		if err != nil {
			return fmt.Errorf("%w: manifest: %v", ErrBadTransfer, err)
		}
		if m.Name != o.Name {
			return fmt.Errorf("%w: manifest name %q != offer name %q", ErrBadTransfer, m.Name, o.Name)
		}
		if m.Size != o.Size {
			return fmt.Errorf("%w: manifest size %d != offer size %d", ErrBadTransfer, m.Size, o.Size)
		}
		if uint64(len(m.Chunks)) != uint64(o.ChunkCount) {
			return fmt.Errorf("%w: manifest has %d chunks, chunk_count is %d", ErrBadTransfer, len(m.Chunks), o.ChunkCount)
		}
		if m.Compress != o.Compress {
			return fmt.Errorf("%w: manifest compress %d != offer compress %d", ErrBadTransfer, m.Compress, o.Compress)
		}
		if !bytes.Equal(ids.ManifestID(o.Manifest), o.ManifestDigest) {
			return fmt.Errorf("%w: manifest_digest does not match inline manifest", ErrBadTransfer)
		}
	}
	return nil
}

func (o FileOffer) toMap() map[uint8]any {
	var chunks any
	if o.Chunks != nil {
		arr := make([]any, len(o.Chunks))
		for i, ref := range o.Chunks {
			arr[i] = ref.ToMap()
		}
		chunks = arr
	}
	var man any
	if o.Manifest != nil {
		man = o.Manifest
	}
	out := map[uint8]any{
		1:  o.TransferID,
		2:  o.Name,
		3:  o.Size,
		4:  optionalText(o.Mime),
		5:  o.ManifestDigest,
		6:  o.ChunkCount,
		7:  chunks,
		8:  man,
		9:  o.Compress,
		10: uint8(o.Mode),
		11: o.KeepSeed,
		12: o.TTLMs,
	}
	if len(o.FolderID) != 0 {
		out[13] = o.FolderID
	}
	if o.RelPath != "" {
		out[14] = o.RelPath
	}
	if len(o.BaseHash) != 0 {
		out[15] = o.BaseHash
	}
	if len(o.FileHash) != 0 {
		out[16] = o.FileHash
	}
	if len(o.Vector) != 0 {
		out[17] = o.Vector
	}
	if o.MtimeMs != 0 {
		out[18] = o.MtimeMs
	}
	if len(o.OriginID) != 0 {
		out[19] = o.OriginID
	}
	if len(o.ContentID) != 0 {
		out[20] = o.ContentID
	}
	if len(o.FileKey) != 0 {
		out[21] = o.FileKey
	}
	return out
}

// Encode returns canonical CBOR for FileOffer.
func (o FileOffer) Encode() ([]byte, error) {
	if err := o.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(o.toMap())
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadTransfer, err)
	}
	return b, nil
}

// DecodeFileOffer parses a canonical FileOffer body.
func DecodeFileOffer(data []byte) (FileOffer, error) {
	var o FileOffer
	m, err := decodeMap(data)
	if err != nil {
		return o, err
	}
	if o.TransferID, err = codec.GetBytes(m, 1); err != nil {
		return o, err
	}
	if o.Name, err = codec.GetText(m, 2); err != nil {
		return o, err
	}
	if o.Size, err = codec.GetUint(m, 3); err != nil {
		return o, err
	}
	if o.Mime, err = codec.GetOptionalText(m, 4); err != nil {
		return o, err
	}
	if o.ManifestDigest, err = codec.GetBytes(m, 5); err != nil {
		return o, err
	}
	if o.ChunkCount, err = codec.GetUint32(m, 6); err != nil {
		return o, err
	}
	if v, ok := m[7]; ok && v != nil {
		arr, err := codec.AsArray(v)
		if err != nil {
			return o, fmt.Errorf("%w: %v", ErrBadTransfer, err)
		}
		o.Chunks = make([]manifest.ChunkRef, len(arr))
		for i, raw := range arr {
			ref, err := manifest.DecodeChunkRef(raw)
			if err != nil {
				return o, fmt.Errorf("%w: chunk %d: %v", ErrBadTransfer, i, err)
			}
			o.Chunks[i] = ref
		}
	}
	if v, ok := m[8]; ok && v != nil {
		if o.Manifest, err = codec.AsBytes(v); err != nil {
			return o, fmt.Errorf("%w: %v", ErrBadTransfer, err)
		}
	}
	if o.Compress, err = codec.GetUint8(m, 9); err != nil {
		return o, err
	}
	mode, err := codec.GetUint8(m, 10)
	if err != nil {
		return o, err
	}
	o.Mode = Mode(mode)
	if o.KeepSeed, err = codec.GetBool(m, 11); err != nil {
		return o, err
	}
	if o.TTLMs, err = codec.GetUint(m, 12); err != nil {
		return o, err
	}
	if o.FolderID, _, err = codec.GetOptionalBytes(m, 13); err != nil {
		return o, err
	}
	if v, ok := m[14]; ok && v != nil {
		if o.RelPath, err = codec.AsText(v); err != nil {
			return o, err
		}
	}
	if o.BaseHash, _, err = codec.GetOptionalBytes(m, 15); err != nil {
		return o, err
	}
	if o.FileHash, _, err = codec.GetOptionalBytes(m, 16); err != nil {
		return o, err
	}
	if o.Vector, _, err = codec.GetOptionalBytes(m, 17); err != nil {
		return o, err
	}
	if v, ok := m[18]; ok && v != nil {
		if o.MtimeMs, err = codec.AsInt(v); err != nil {
			return o, err
		}
	}
	if o.OriginID, _, err = codec.GetOptionalBytes(m, 19); err != nil {
		return o, err
	}
	if o.ContentID, _, err = codec.GetOptionalBytes(m, 20); err != nil {
		return o, err
	}
	if o.FileKey, _, err = codec.GetOptionalBytes(m, 21); err != nil {
		return o, err
	}
	if err := o.Validate(); err != nil {
		return o, err
	}
	return o, nil
}

// FileAccept is the 0x0021 message.
type FileAccept struct {
	TransferID   []byte
	Accept       bool
	NeedManifest bool
	Have         [][]byte
	Reason       *string
	Concurrency  uint8
}

// Validate checks FileAccept field lengths and concurrency.
func (a FileAccept) Validate() error {
	if len(a.TransferID) != ids.TransferIDSize {
		return fmt.Errorf("%w: transfer_id is %d bytes", ErrBadTransfer, len(a.TransferID))
	}
	for i, id := range a.Have {
		if len(id) != ids.ChunkIDSize {
			return fmt.Errorf("%w: have[%d] is %d bytes", ErrBadTransfer, i, len(id))
		}
	}
	if a.Concurrency > 16 {
		return fmt.Errorf("%w: concurrency %d exceeds 16", ErrBadTransfer, a.Concurrency)
	}
	if !a.Accept && a.Reason == nil {
		return fmt.Errorf("%w: rejection has no reason", ErrBadTransfer)
	}
	return nil
}

// Encode returns canonical CBOR for FileAccept.
func (a FileAccept) Encode() ([]byte, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	have := make([]any, len(a.Have))
	for i, id := range a.Have {
		have[i] = id
	}
	b, err := codec.Encode(map[uint8]any{
		1: a.TransferID,
		2: a.Accept,
		3: a.NeedManifest,
		4: have,
		5: optionalText(a.Reason),
		6: a.Concurrency,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadTransfer, err)
	}
	return b, nil
}

// DecodeFileAccept parses a canonical FileAccept body.
func DecodeFileAccept(data []byte) (FileAccept, error) {
	var a FileAccept
	m, err := decodeMap(data)
	if err != nil {
		return a, err
	}
	if a.TransferID, err = codec.GetBytes(m, 1); err != nil {
		return a, err
	}
	if a.Accept, err = codec.GetBool(m, 2); err != nil {
		return a, err
	}
	if a.NeedManifest, err = codec.GetBool(m, 3); err != nil {
		return a, err
	}
	arr, err := codec.GetArray(m, 4)
	if err != nil {
		return a, err
	}
	a.Have = make([][]byte, len(arr))
	for i, v := range arr {
		b, err := codec.AsBytes(v)
		if err != nil {
			return a, fmt.Errorf("%w: have[%d]: %v", ErrBadTransfer, i, err)
		}
		a.Have[i] = b
	}
	if a.Reason, err = codec.GetOptionalText(m, 5); err != nil {
		return a, err
	}
	if a.Concurrency, err = codec.GetUint8(m, 6); err != nil {
		return a, err
	}
	if err := a.Validate(); err != nil {
		return a, err
	}
	return a, nil
}

// FileDone is the 0x0023 completion message.
type FileDone struct {
	TransferID []byte
	BlobID     []byte
	Size       uint64
	ChunkCount uint32
	OK         bool
	Reason     *string
}

// Validate checks FileDone field lengths and counts.
func (d FileDone) Validate() error {
	if len(d.TransferID) != ids.TransferIDSize {
		return fmt.Errorf("%w: transfer_id is %d bytes", ErrBadTransfer, len(d.TransferID))
	}
	if len(d.BlobID) != ids.BlobIDSize {
		return fmt.Errorf("%w: blob_id is %d bytes", ErrBadTransfer, len(d.BlobID))
	}
	if d.Size == 0 && d.ChunkCount != 0 {
		return fmt.Errorf("%w: empty file has chunk_count %d", ErrBadTransfer, d.ChunkCount)
	}
	if d.Size > 0 && d.ChunkCount == 0 {
		return fmt.Errorf("%w: non-empty file has chunk_count 0", ErrBadTransfer)
	}
	return nil
}

// Encode returns canonical CBOR for FileDone.
func (d FileDone) Encode() ([]byte, error) {
	if err := d.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{
		1: d.TransferID,
		2: d.BlobID,
		3: d.Size,
		4: d.ChunkCount,
		5: d.OK,
		6: optionalText(d.Reason),
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadTransfer, err)
	}
	return b, nil
}

// DecodeFileDone parses a canonical FileDone body.
func DecodeFileDone(data []byte) (FileDone, error) {
	var d FileDone
	m, err := decodeMap(data)
	if err != nil {
		return d, err
	}
	if d.TransferID, err = codec.GetBytes(m, 1); err != nil {
		return d, err
	}
	if d.BlobID, err = codec.GetBytes(m, 2); err != nil {
		return d, err
	}
	if d.Size, err = codec.GetUint(m, 3); err != nil {
		return d, err
	}
	if d.ChunkCount, err = codec.GetUint32(m, 4); err != nil {
		return d, err
	}
	if d.OK, err = codec.GetBool(m, 5); err != nil {
		return d, err
	}
	if d.Reason, err = codec.GetOptionalText(m, 6); err != nil {
		return d, err
	}
	if err := d.Validate(); err != nil {
		return d, err
	}
	return d, nil
}

// FileCancel is the 0x0024 cancel message.
type FileCancel struct {
	TransferID []byte
	Reason     CancelReason
}

// Validate checks the transfer id.
func (c FileCancel) Validate() error {
	if len(c.TransferID) != ids.TransferIDSize {
		return fmt.Errorf("%w: transfer_id is %d bytes", ErrBadTransfer, len(c.TransferID))
	}
	return nil
}

// Encode returns canonical CBOR for FileCancel.
func (c FileCancel) Encode() ([]byte, error) {
	if err := c.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{1: c.TransferID, 2: uint8(c.Reason)})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadTransfer, err)
	}
	return b, nil
}

// DecodeFileCancel parses a canonical FileCancel body.
func DecodeFileCancel(data []byte) (FileCancel, error) {
	var c FileCancel
	m, err := decodeMap(data)
	if err != nil {
		return c, err
	}
	if c.TransferID, err = codec.GetBytes(m, 1); err != nil {
		return c, err
	}
	reason, err := codec.GetUint8(m, 2)
	if err != nil {
		return c, err
	}
	c.Reason = CancelReason(reason)
	if err := c.Validate(); err != nil {
		return c, err
	}
	return c, nil
}

// ChunkWant is one entry of ChunkFetch.want (transfer.md §9.1).
type ChunkWant struct {
	Index    uint32
	ChunkID  []byte
	Offset   uint64
	ChunkLen uint32
}

// Validate checks ChunkWant field lengths and length bounds.
func (w ChunkWant) Validate() error {
	if len(w.ChunkID) != ids.ChunkIDSize {
		return fmt.Errorf("%w: chunk_id is %d bytes", ErrBadTransfer, len(w.ChunkID))
	}
	if w.ChunkLen <= crypto.TagSize || uint64(w.ChunkLen) > uint64(chunk.MaxSize)+crypto.TagSize {
		return fmt.Errorf("%w: chunk_len %d out of range", ErrBadTransfer, w.ChunkLen)
	}
	return nil
}

// ChunkFetch is the 0x0014 request to pull already-uploaded chunks from NAS.
type ChunkFetch struct {
	TransferID []byte
	Want       []ChunkWant
}

// Validate checks transfer id and the one-shot batch limit (256).
func (f ChunkFetch) Validate() error {
	if len(f.TransferID) != ids.TransferIDSize {
		return fmt.Errorf("%w: transfer_id is %d bytes", ErrBadTransfer, len(f.TransferID))
	}
	if len(f.Want) > 256 {
		return fmt.Errorf("%w: want has %d entries, max 256", ErrBadTransfer, len(f.Want))
	}
	for i, w := range f.Want {
		if err := w.Validate(); err != nil {
			return fmt.Errorf("%w: want[%d]: %v", ErrBadTransfer, i, err)
		}
	}
	return nil
}

// Encode returns canonical CBOR for ChunkFetch.
func (f ChunkFetch) Encode() ([]byte, error) {
	if err := f.Validate(); err != nil {
		return nil, err
	}
	arr := make([]any, len(f.Want))
	for i, w := range f.Want {
		arr[i] = map[uint8]any{
			1: w.ChunkID,
			2: w.Index,
			3: w.Offset,
			4: w.ChunkLen,
		}
	}
	b, err := codec.Encode(map[uint8]any{1: f.TransferID, 2: arr})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadTransfer, err)
	}
	return b, nil
}

// DecodeChunkFetch parses a canonical ChunkFetch body.
func DecodeChunkFetch(data []byte) (ChunkFetch, error) {
	var f ChunkFetch
	m, err := decodeMap(data)
	if err != nil {
		return f, err
	}
	if f.TransferID, err = codec.GetBytes(m, 1); err != nil {
		return f, err
	}
	arr, err := codec.GetArray(m, 2)
	if err != nil {
		return f, err
	}
	f.Want = make([]ChunkWant, len(arr))
	for i, raw := range arr {
		wm, err := codec.AsMap(raw)
		if err != nil {
			return f, fmt.Errorf("%w: want[%d]: %v", ErrBadTransfer, i, err)
		}
		var w ChunkWant
		if w.ChunkID, err = codec.GetBytes(wm, 1); err != nil {
			return f, err
		}
		if w.Index, err = codec.GetUint32(wm, 2); err != nil {
			return f, err
		}
		if w.Offset, err = codec.GetUint(wm, 3); err != nil {
			return f, err
		}
		if w.ChunkLen, err = codec.GetUint32(wm, 4); err != nil {
			return f, err
		}
		f.Want[i] = w
	}
	if err := f.Validate(); err != nil {
		return f, err
	}
	return f, nil
}

// ChunkFrame is the decrypted body of a BLOB_CHUNK frame (protocol.md §5.3).
type ChunkFrame struct {
	TransferID []byte
	Index      uint32
	Offset     uint64
	ChunkLen   uint32
	Chunk      []byte // ciphertext with trailing tag
}

// Validate checks ChunkFrame fields and that ChunkLen matches Chunk.
func (f ChunkFrame) Validate() error {
	if len(f.TransferID) != ids.TransferIDSize {
		return fmt.Errorf("%w: transfer_id is %d bytes", ErrBadTransfer, len(f.TransferID))
	}
	if uint32(len(f.Chunk)) != f.ChunkLen {
		return fmt.Errorf("%w: chunk_len %d != chunk bytes %d", ErrBadTransfer, f.ChunkLen, len(f.Chunk))
	}
	if f.ChunkLen <= crypto.TagSize || uint64(f.ChunkLen) > uint64(chunk.MaxSize)+crypto.TagSize {
		return fmt.Errorf("%w: chunk_len %d out of range", ErrBadTransfer, f.ChunkLen)
	}
	return nil
}

// Encode returns canonical CBOR for ChunkFrame.
func (f ChunkFrame) Encode() ([]byte, error) {
	if err := f.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{
		1: f.TransferID,
		2: f.Index,
		3: f.Offset,
		4: f.ChunkLen,
		5: f.Chunk,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadTransfer, err)
	}
	return b, nil
}

// DecodeChunkFrame parses a canonical ChunkFrame body.
func DecodeChunkFrame(data []byte) (ChunkFrame, error) {
	var f ChunkFrame
	m, err := decodeMap(data)
	if err != nil {
		return f, err
	}
	if f.TransferID, err = codec.GetBytes(m, 1); err != nil {
		return f, err
	}
	if f.Index, err = codec.GetUint32(m, 2); err != nil {
		return f, err
	}
	if f.Offset, err = codec.GetUint(m, 3); err != nil {
		return f, err
	}
	if f.ChunkLen, err = codec.GetUint32(m, 4); err != nil {
		return f, err
	}
	if f.Chunk, err = codec.GetBytes(m, 5); err != nil {
		return f, err
	}
	if err := f.Validate(); err != nil {
		return f, err
	}
	return f, nil
}

func optionalText(s *string) any {
	if s == nil {
		return nil
	}
	return *s
}

func decodeMap(data []byte) (map[uint8]any, error) {
	v, err := codec.Decode(data)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadTransfer, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadTransfer, err)
	}
	return m, nil
}

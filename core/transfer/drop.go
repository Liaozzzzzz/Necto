package transfer

import (
	"bytes"
	"context"
	cryptorand "crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"lukechampine.com/blake3"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/manifest"
)

const (
	// InlineChunkLimit is the maximum number of ChunkRefs in FileOffer.chunks.
	// Larger offers carry no chunks and ask the sender for the manifest first.
	InlineChunkLimit = 512
	// MaxManifestBytes is a conservative cap that keeps a manifest-only
	// FileOffer inside one 1 MiB frame after CBOR and envelope overheads.
	MaxManifestBytes = 512 << 10
	// DefaultConcurrency is advertised when ReceiverOptions.Concurrency is 0.
	DefaultConcurrency uint8 = 4
)

var (
	// ErrDropFileChanged means a source file changed while it was being
	// prepared. Callers must not offer a mix of old and new chunks.
	ErrDropFileChanged = errors.New("transfer: source file changed while preparing drop")
	// ErrManifestNeeded means the receiver has not received/validated the
	// manifest yet and cannot process chunks.
	ErrManifestNeeded = errors.New("transfer: manifest is required first")
	// ErrManifestTooLarge means the manifest cannot fit in a FileOffer frame.
	ErrManifestTooLarge = errors.New("transfer: manifest is too large for FileOffer")
	// ErrMissingChunks means Finalize was called before every manifest chunk
	// existed in the receiver's chunk store.
	ErrMissingChunks = errors.New("transfer: manifest chunks are missing")
	// ErrChunkMismatch means a received chunk does not match the manifest or
	// fails its content-id/AEAD verification.
	ErrChunkMismatch = errors.New("transfer: chunk does not match manifest")
	// ErrChecksum means the assembled plaintext does not match the manifest.
	ErrChecksum = errors.New("transfer: assembled file checksum mismatch")
)

// ChunkStore is the durable cache shared by drop sending and receiving. The
// store is keyed by ciphertext ChunkID; core/cas implements it.
type ChunkStore interface {
	Put(id, data []byte) error
	Get(id []byte) ([]byte, error)
	Has(id []byte) (bool, error)
}

// DropOptions configures PrepareDrop / PrepareFile.
type DropOptions struct {
	GroupKey    []byte // current group_key[epoch], 32 bytes
	TransferID  []byte // 16 bytes; nil generates a random id
	Name        string // single safe path segment; PrepareFile defaults to base name
	Mime        *string
	Epoch       uint32
	CreatedAtMs int64
	TTLMs       uint64
	KeepSeed    bool
	// Mode selects the chunk addressing scheme: ModeDrop keeps the per-drop
	// AEAD AAD (content_id/index/offset), while ModeSync and ModeBackup use
	// content-addressed chunks so unchanged regions are reusable across file
	// versions and across peers. Zero is ModeDrop.
	Mode Mode
	// Folder-sync metadata used when Mode is ModeSync or ModeBackup. FileHash
	// is computed from the plaintext stream when left nil.
	FolderID []byte
	RelPath  string
	BaseHash []byte
	FileHash []byte
	Vector   []byte
	MtimeMs  int64
	// FileKey is the random 32-byte file-item key for ModeDrop. All group
	// copies of one item must pass the same key. Nil generates a fresh key.
	FileKey []byte
	// ContentID is the stable plaintext item hash (the full-file BLAKE3).
	// ModeDrop requires it for the chunk AAD; PrepareFile/PrepareDrop compute
	// it before sealing when it is omitted.
	ContentID []byte
}

// PreparedDrop is a fully chunked, encrypted and sealed local seed. Offer is
// ready to place in a FileOffer envelope. Chunks stay in the ChunkStore and
// can be streamed later with FramesFor.
type PreparedDrop struct {
	Offer         FileOffer
	Manifest      manifest.Manifest
	ManifestBytes []byte
	BlobID        []byte
	store         ChunkStore
}

// RestorePreparedDrop rebuilds a sender seed from durable metadata after a
// restart. The encrypted chunks must still exist in store; no plaintext or
// group key is needed. The manifest bytes are the same bytes whose BLAKE3 is
// FileOffer.manifest_digest.
func RestorePreparedDrop(offer FileOffer, manifestBytes, blobID []byte, store ChunkStore) (PreparedDrop, error) {
	var out PreparedDrop
	if store == nil {
		return out, fmt.Errorf("%w: nil chunk store", ErrBadTransfer)
	}
	if err := offer.Validate(); err != nil {
		return out, err
	}
	if len(manifestBytes) == 0 {
		return out, fmt.Errorf("%w: missing manifest bytes", ErrBadTransfer)
	}
	if len(blobID) != 32 {
		return out, fmt.Errorf("%w: blob_id is %d bytes, want 32", ErrBadTransfer, len(blobID))
	}
	switch offer.Mode {
	case ModeDrop, ModeSync, ModeBackup:
	default:
		return out, fmt.Errorf("%w: restored offer has unknown mode %d", ErrBadTransfer, offer.Mode)
	}
	if offer.Compress != manifest.CompressNone {
		return out, fmt.Errorf("%w: restored compressed manifests are unsupported", ErrBadTransfer)
	}
	m, err := manifest.Decode(manifestBytes)
	if err != nil {
		return out, err
	}
	if !bytes.Equal(ids.ManifestID(manifestBytes), offer.ManifestDigest) {
		return out, fmt.Errorf("%w: restored manifest_digest does not match manifest bytes", ErrBadTransfer)
	}
	if m.Name != offer.Name || m.Size != offer.Size ||
		uint64(len(m.Chunks)) != uint64(offer.ChunkCount) || m.Compress != offer.Compress {
		return out, fmt.Errorf("%w: restored manifest metadata does not match FileOffer", ErrBadTransfer)
	}
	if offer.Manifest != nil && !bytes.Equal(offer.Manifest, manifestBytes) {
		return out, fmt.Errorf("%w: restored inline manifest differs from stored manifest", ErrBadTransfer)
	}
	if offer.Chunks != nil && !sameChunkRefs(offer.Chunks, m.Chunks) {
		return out, fmt.Errorf("%w: restored inline chunks differ from manifest", ErrBadTransfer)
	}
	return PreparedDrop{
		Offer:         cloneOffer(offer),
		Manifest:      cloneManifest(m),
		ManifestBytes: append([]byte(nil), manifestBytes...),
		BlobID:        append([]byte(nil), blobID...),
		store:         store,
	}, nil
}

// ManifestOffer builds the small follow-up FileOffer that carries only the
// manifest. It is the response to FileAccept{NeedManifest:true}.
func (p PreparedDrop) ManifestOffer() (FileOffer, error) {
	o := p.Offer
	o.Chunks = nil
	o.Manifest = append([]byte(nil), p.ManifestBytes...)
	if err := o.Validate(); err != nil {
		return FileOffer{}, err
	}
	return o, nil
}

// ForGroupCopy derives another group's transfer copy from one prepared file
// item. Chunk ciphertext, CID, chunk ids and the file key are shared; only the
// transfer id and the group-scoped manifest epoch/metadata change. This is the
// operation that makes multi-group fan-out avoid re-chunking and re-encryption.
func (p PreparedDrop) ForGroupCopy(transferID []byte, epoch uint32) (PreparedDrop, error) {
	if len(transferID) != ids.TransferIDSize {
		return PreparedDrop{}, fmt.Errorf("%w: group copy transfer_id is %d bytes", ErrBadTransfer, len(transferID))
	}
	m := cloneManifest(p.Manifest)
	m.Epoch = epoch
	manifestBytes, err := m.Encode()
	if err != nil {
		return PreparedDrop{}, err
	}
	if len(manifestBytes) > MaxManifestBytes {
		return PreparedDrop{}, fmt.Errorf("%w: manifest is %d bytes (max %d)", ErrManifestTooLarge, len(manifestBytes), MaxManifestBytes)
	}
	offer := cloneOffer(p.Offer)
	offer.TransferID = append([]byte(nil), transferID...)
	offer.ManifestDigest = ids.ManifestID(manifestBytes)
	offer.Compress = m.Compress
	offer.Size = m.Size
	offer.Name = m.Name
	offer.ChunkCount = uint32(len(m.Chunks))
	if p.Offer.Manifest != nil {
		offer.Manifest = append([]byte(nil), manifestBytes...)
	}
	if p.Offer.Chunks != nil {
		offer.Chunks = cloneChunkRefs(m.Chunks)
	}
	if err := offer.Validate(); err != nil {
		return PreparedDrop{}, err
	}
	return PreparedDrop{
		Offer: offer, Manifest: m, ManifestBytes: manifestBytes,
		BlobID: append([]byte(nil), p.BlobID...), store: p.store,
	}, nil
}

// FramesFor returns the encrypted chunk frames not already listed in
// accept.Have, in manifest order. Rejected accepts produce no frames. The
// caller assigns each frame to its own BLOB_CHUNK frame (or WSS message).
func (p PreparedDrop) FramesFor(accept FileAccept) ([]ChunkFrame, error) {
	if err := accept.Validate(); err != nil {
		return nil, err
	}
	if !bytes.Equal(accept.TransferID, p.Offer.TransferID) {
		return nil, fmt.Errorf("%w: accept transfer_id does not match offer", ErrBadTransfer)
	}
	if !accept.Accept {
		return nil, nil
	}
	if accept.NeedManifest {
		return nil, ErrManifestNeeded
	}
	if p.store == nil {
		return nil, fmt.Errorf("%w: prepared drop has no chunk store", ErrBadTransfer)
	}
	have := make(map[string]struct{}, len(accept.Have))
	for _, id := range accept.Have {
		have[string(id)] = struct{}{}
	}
	frames := make([]ChunkFrame, 0, len(p.Manifest.Chunks))
	for i, ref := range p.Manifest.Chunks {
		if _, ok := have[string(ref.ChunkID)]; ok {
			continue
		}
		ciphertext, err := p.store.Get(ref.ChunkID)
		if err != nil {
			return nil, fmt.Errorf("transfer: read chunk %d from store: %w", i, err)
		}
		if len(ciphertext) != int(ref.Len)+crypto.TagSize {
			return nil, fmt.Errorf("%w: stored chunk %d has %d bytes, want %d", ErrChunkMismatch, i, len(ciphertext), int(ref.Len)+crypto.TagSize)
		}
		frame := ChunkFrame{
			TransferID: append([]byte(nil), p.Offer.TransferID...),
			Index:      uint32(i),
			Offset:     ref.Offset,
			ChunkLen:   uint32(len(ciphertext)),
			Chunk:      ciphertext,
		}
		if err := frame.Validate(); err != nil {
			return nil, err
		}
		frames = append(frames, frame)
	}
	return frames, nil
}

// PrepareDrop streams src through FastCDC, seals every chunk with the
// convergent key, stores the ciphertext in store, and builds the manifest and
// FileOffer. It never buffers the whole input in memory.
func PrepareDrop(ctx context.Context, src io.Reader, opts DropOptions, store ChunkStore) (PreparedDrop, error) {
	var out PreparedDrop
	if src == nil {
		return out, fmt.Errorf("%w: nil source", ErrBadTransfer)
	}
	if store == nil {
		return out, fmt.Errorf("%w: nil chunk store", ErrBadTransfer)
	}
	if len(opts.GroupKey) != crypto.KeySize {
		return out, fmt.Errorf("%w: group key is %d bytes, want %d", ErrBadTransfer, len(opts.GroupKey), crypto.KeySize)
	}
	if opts.Mode == ModeDrop {
		if len(opts.FileKey) == 0 {
			opts.FileKey = make([]byte, crypto.KeySize)
			if _, err := cryptorand.Read(opts.FileKey); err != nil {
				return out, fmt.Errorf("transfer: generate file key: %w", err)
			}
		} else {
			opts.FileKey = append([]byte(nil), opts.FileKey...)
		}
		if len(opts.FileKey) != crypto.KeySize {
			return out, fmt.Errorf("%w: file_key is %d bytes, want %d", ErrBadTransfer, len(opts.FileKey), crypto.KeySize)
		}
		if len(opts.ContentID) != 0 && len(opts.ContentID) != 32 {
			return out, fmt.Errorf("%w: content_id is %d bytes, want 32", ErrBadTransfer, len(opts.ContentID))
		}
	}
	switch opts.Mode {
	case ModeDrop, ModeSync, ModeBackup:
	default:
		return out, fmt.Errorf("%w: unknown drop mode %d", ErrBadTransfer, opts.Mode)
	}
	if opts.Mode != ModeDrop {
		if len(opts.FolderID) != 16 {
			return out, fmt.Errorf("%w: folder_id is %d bytes, want 16", ErrBadTransfer, len(opts.FolderID))
		}
		if err := manifest.ValidateRelPath(opts.RelPath); err != nil {
			return out, fmt.Errorf("%w: %v", ErrBadTransfer, err)
		}
		if path.Base(opts.RelPath) != opts.Name {
			return out, fmt.Errorf("%w: name %q is not the basename of %q", ErrBadTransfer, opts.Name, opts.RelPath)
		}
		if len(opts.FileHash) != 0 && len(opts.FileHash) != 32 {
			return out, fmt.Errorf("%w: file_hash is %d bytes, want 0 or 32", ErrBadTransfer, len(opts.FileHash))
		}
		if len(opts.BaseHash) != 0 && len(opts.BaseHash) != 32 {
			return out, fmt.Errorf("%w: base_hash is %d bytes, want 0 or 32", ErrBadTransfer, len(opts.BaseHash))
		}
		if len(opts.Vector) == 0 || len(opts.Vector) > 4096 {
			return out, fmt.Errorf("%w: vector length %d out of range", ErrBadTransfer, len(opts.Vector))
		}
		if opts.MtimeMs < 0 {
			return out, fmt.Errorf("%w: negative mtime_ms", ErrBadTransfer)
		}
	}
	if err := manifest.ValidateName(opts.Name); err != nil {
		return out, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	transferID := opts.TransferID
	if transferID == nil {
		var err error
		transferID, err = ids.NewTransferID()
		if err != nil {
			return out, fmt.Errorf("transfer: generate transfer id: %w", err)
		}
	} else {
		transferID = append([]byte(nil), transferID...)
	}
	if len(transferID) != ids.TransferIDSize {
		return out, fmt.Errorf("%w: transfer_id is %d bytes", ErrBadTransfer, len(transferID))
	}
	createdAt := opts.CreatedAtMs
	if createdAt == 0 {
		createdAt = time.Now().UnixMilli()
	}

	var contentID []byte
	if opts.Mode == ModeDrop && len(opts.ContentID) == 0 {
		spooled, id, err := hashSourceToTemp(ctx, src)
		if err != nil {
			return out, err
		}
		defer func() {
			_ = spooled.Close()
			_ = os.Remove(spooled.Name())
		}()
		src = spooled
		contentID = id
	} else {
		contentID = append([]byte(nil), opts.ContentID...)
	}
	chunker := chunk.NewChunker(src)
	hash := blake3.New(32, nil)
	var refs []manifest.ChunkRef
	var offset uint64
	for {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		plain, err := chunker.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return out, fmt.Errorf("transfer: chunk source: %w", err)
		}
		if uint64(len(refs)) >= uint64(^uint32(0)) {
			return out, fmt.Errorf("%w: too many chunks", ErrBadTransfer)
		}
		sealed, err := sealChunk(opts.Mode, opts.GroupKey, opts.FileKey, contentID, uint32(len(refs)), offset, plain)
		if err != nil {
			return out, fmt.Errorf("transfer: seal chunk %d: %w", len(refs), err)
		}
		if err := store.Put(sealed.ChunkID, sealed.Ciphertext); err != nil {
			return out, fmt.Errorf("transfer: store chunk %d: %w", len(refs), err)
		}
		// ref.Len is the post-compression/pre-AEAD plaintext length. P0 uses
		// compress=0, so it equals PlainLen; the AEAD tag is not included.
		refs = append(refs, manifest.ChunkRef{
			Offset:   offset,
			Len:      sealed.PlainLen,
			ChunkID:  append([]byte(nil), sealed.ChunkID...),
			PlainLen: sealed.PlainLen,
			CID:      append([]byte(nil), sealed.CID...),
		})
		_, _ = hash.Write(plain)
		offset += uint64(len(plain))
	}

	m := manifest.Manifest{
		Version:     manifest.Version,
		Name:        opts.Name,
		Size:        offset,
		Chunker:     manifest.ChunkerFastCDC,
		Epoch:       opts.Epoch,
		Chunks:      refs,
		Mime:        cloneStringPtr(opts.Mime),
		CreatedAtMs: createdAt,
		Compress:    manifest.CompressNone,
	}
	if m.Size < chunk.MinSize {
		m.Chunker = manifest.ChunkerWholeFile
	}
	if err := m.Validate(); err != nil {
		return out, err
	}
	manifestBytes, err := m.Encode()
	if err != nil {
		return out, err
	}
	if len(manifestBytes) > MaxManifestBytes {
		return out, fmt.Errorf("%w: manifest is %d bytes (max %d)", ErrManifestTooLarge, len(manifestBytes), MaxManifestBytes)
	}
	manifestDigest := ids.ManifestID(manifestBytes)
	var inlineChunks []manifest.ChunkRef
	var inlineManifest []byte
	if len(refs) <= InlineChunkLimit {
		inlineChunks = make([]manifest.ChunkRef, len(refs))
		copy(inlineChunks, refs)
		inlineManifest = append([]byte(nil), manifestBytes...)
	}
	offer := FileOffer{
		TransferID:     transferID,
		Name:           opts.Name,
		Size:           offset,
		Mime:           cloneStringPtr(opts.Mime),
		ManifestDigest: manifestDigest,
		ChunkCount:     uint32(len(refs)),
		Chunks:         inlineChunks,
		Manifest:       inlineManifest,
		Compress:       manifest.CompressNone,
		Mode:           opts.Mode,
		KeepSeed:       opts.KeepSeed,
		TTLMs:          opts.TTLMs,
	}
	if opts.Mode == ModeDrop {
		offer.ContentID = append([]byte(nil), contentID...)
		offer.FileKey = append([]byte(nil), opts.FileKey...)
	}
	if opts.Mode != ModeDrop {
		offer.FolderID = append([]byte(nil), opts.FolderID...)
		offer.RelPath = opts.RelPath
		offer.BaseHash = append([]byte(nil), opts.BaseHash...)
		offer.FileHash = append([]byte(nil), opts.FileHash...)
		if len(offer.FileHash) == 0 {
			offer.FileHash = append([]byte(nil), hash.Sum(nil)...)
		}
		offer.Vector = append([]byte(nil), opts.Vector...)
		offer.MtimeMs = opts.MtimeMs
	}
	if err := offer.Validate(); err != nil {
		return out, err
	}
	blobID := hash.Sum(nil)
	if opts.Mode == ModeDrop && !bytes.Equal(blobID, contentID) {
		return out, fmt.Errorf("%w: prepared chunks hash %x does not match content_id %x", ErrDropFileChanged, blobID, contentID)
	}
	return PreparedDrop{
		Offer:         offer,
		Manifest:      cloneManifest(m),
		ManifestBytes: manifestBytes,
		BlobID:        append([]byte(nil), blobID...),
		store:         store,
	}, nil
}

// PrepareFile opens path, prepares a drop and verifies that the file's
// identity, size and modification time did not change while it was read. A
// concurrent rewrite returns ErrDropFileChanged instead of a mixed seed.
func PrepareFile(ctx context.Context, path string, opts DropOptions, store ChunkStore) (PreparedDrop, error) {
	var out PreparedDrop
	if strings.TrimSpace(path) == "" {
		return out, fmt.Errorf("%w: empty source path", ErrBadTransfer)
	}
	f, err := os.Open(path)
	if err != nil {
		return out, fmt.Errorf("transfer: open source: %w", err)
	}
	defer f.Close()
	before, err := f.Stat()
	if err != nil {
		return out, fmt.Errorf("transfer: stat source: %w", err)
	}
	if !before.Mode().IsRegular() {
		return out, fmt.Errorf("%w: source is not a regular file", ErrBadTransfer)
	}
	if opts.Name == "" {
		opts.Name = filepath.Base(path)
	}
	if opts.Mode == ModeDrop && len(opts.ContentID) == 0 {
		// ModeDrop's AAD binds the whole-file content_id before any chunk can
		// be sealed. Hash the stable open handle first, then rewind for the
		// single chunking/encryption pass.
		hash := blake3.New(32, nil)
		if _, err := io.Copy(hash, f); err != nil {
			return out, fmt.Errorf("transfer: hash source before prepare: %w", err)
		}
		opts.ContentID = hash.Sum(nil)
		if _, err := f.Seek(0, io.SeekStart); err != nil {
			return out, fmt.Errorf("transfer: rewind source after hash: %w", err)
		}
	}
	prepared, err := PrepareDrop(ctx, f, opts, store)
	if err != nil {
		return out, err
	}
	after, err := os.Stat(path)
	if err != nil || !os.SameFile(before, after) ||
		before.Size() != after.Size() || !before.ModTime().Equal(after.ModTime()) {
		return out, fmt.Errorf("%w: size or modification time changed during read", ErrDropFileChanged)
	}
	return prepared, nil
}

// ReceiverOptions configures a single incoming drop. One Receiver tracks one
// transfer_id; rebuild it with the same ChunkStore and file offer to resume.
type ReceiverOptions struct {
	GroupKey      []byte
	Store         ChunkStore
	MaxBytes      uint64
	ExpectedEpoch *uint32
	Concurrency   uint8
	// FileKey optionally pins the expected per-item content key. When nil the
	// key carried in the authenticated FileOffer is used.
	FileKey []byte
}

// Receiver is the receiving half of a drop. HandleOffer may be called again
// with the same manifest-carrying offer after a reconnect: chunks already in
// Store are returned in FileAccept.Have and need not be resent.
type Receiver struct {
	groupKey      []byte
	store         ChunkStore
	maxBytes      uint64
	expectedEpoch *uint32
	concurrency   uint8
	fileKey       []byte

	offer         *FileOffer
	pendingChunks []manifest.ChunkRef
	manifest      *manifest.Manifest
}

// NewReceiver validates local receiver settings. It does not contact a sender
// or reserve storage beyond the chunk store already supplied by the caller.
func NewReceiver(opts ReceiverOptions) (*Receiver, error) {
	if opts.Store == nil {
		return nil, fmt.Errorf("%w: nil chunk store", ErrBadTransfer)
	}
	if len(opts.GroupKey) != crypto.KeySize {
		return nil, fmt.Errorf("%w: group key is %d bytes, want %d", ErrBadTransfer, len(opts.GroupKey), crypto.KeySize)
	}
	if opts.Concurrency > 16 {
		return nil, fmt.Errorf("%w: concurrency %d exceeds 16", ErrBadTransfer, opts.Concurrency)
	}
	if len(opts.FileKey) != 0 && len(opts.FileKey) != crypto.KeySize {
		return nil, fmt.Errorf("%w: file_key is %d bytes, want %d", ErrBadTransfer, len(opts.FileKey), crypto.KeySize)
	}
	concurrency := opts.Concurrency
	if concurrency == 0 {
		concurrency = DefaultConcurrency
	}
	r := &Receiver{
		groupKey:    append([]byte(nil), opts.GroupKey...),
		store:       opts.Store,
		maxBytes:    opts.MaxBytes,
		concurrency: concurrency,
		fileKey:     append([]byte(nil), opts.FileKey...),
	}
	if opts.ExpectedEpoch != nil {
		v := *opts.ExpectedEpoch
		r.expectedEpoch = &v
	}
	return r, nil
}

// HandleOffer validates a FileOffer, resolves its manifest when present and
// returns the FileAccept to send back. If no manifest was included the accept
// has NeedManifest=true; pass the sender's manifest-carrying follow-up offer
// to HandleOffer again.
func (r *Receiver) HandleOffer(o FileOffer) (FileAccept, error) {
	var zero FileAccept
	if err := o.Validate(); err != nil {
		return zero, err
	}
	if r.offer != nil && !bytes.Equal(r.offer.TransferID, o.TransferID) {
		return zero, fmt.Errorf("%w: transfer_id does not match this receiver", ErrBadTransfer)
	} else if r.offer != nil && !sameOfferMetadata(*r.offer, o) {
		return zero, fmt.Errorf("%w: follow-up FileOffer changed immutable metadata", ErrBadTransfer)
	}
	switch o.Mode {
	case ModeDrop, ModeSync, ModeBackup:
	default:
		return r.reject(o, "unsupported")
	}
	if o.Mode == ModeDrop {
		if len(o.FileKey) != crypto.KeySize || len(o.ContentID) != 32 {
			return r.reject(o, "unsupported")
		}
		if len(r.fileKey) != 0 && !bytes.Equal(r.fileKey, o.FileKey) {
			return r.reject(o, "unsupported")
		}
	}
	if o.Compress != manifest.CompressNone {
		return r.reject(o, "unsupported")
	}
	if r.maxBytes > 0 && o.Size > r.maxBytes {
		return r.reject(o, "storage full")
	}
	if r.offer == nil {
		base := cloneOffer(o)
		base.Chunks = nil
		base.Manifest = nil
		r.offer = &base
	}

	if o.Chunks != nil {
		if err := r.setPendingChunks(o.Chunks); err != nil {
			return zero, err
		}
	}
	if o.Manifest != nil {
		if err := r.setManifest(o); err != nil {
			return zero, err
		}
	}
	refs := r.chunkRefs()
	have := make([][]byte, 0, len(refs))
	for _, ref := range refs {
		ok, err := r.store.Has(ref.ChunkID)
		if err != nil {
			return zero, fmt.Errorf("transfer: check local chunk: %w", err)
		}
		if ok {
			have = append(have, append([]byte(nil), ref.ChunkID...))
		}
	}
	accept := FileAccept{
		TransferID:   append([]byte(nil), o.TransferID...),
		Accept:       true,
		NeedManifest: r.manifest == nil,
		Have:         have,
		Concurrency:  r.concurrency,
	}
	if err := accept.Validate(); err != nil {
		return zero, err
	}
	return accept, nil
}

func (r *Receiver) reject(o FileOffer, reason string) (FileAccept, error) {
	a := FileAccept{
		TransferID:  append([]byte(nil), o.TransferID...),
		Accept:      false,
		Reason:      &reason,
		Concurrency: r.concurrency,
	}
	if err := a.Validate(); err != nil {
		return FileAccept{}, err
	}
	return a, nil
}

func (r *Receiver) setPendingChunks(chunks []manifest.ChunkRef) error {
	if r.pendingChunks != nil && !sameChunkRefs(r.pendingChunks, chunks) {
		return fmt.Errorf("%w: follow-up FileOffer changed chunks", ErrBadTransfer)
	}
	if r.manifest != nil && !sameChunkRefs(r.manifest.Chunks, chunks) {
		return fmt.Errorf("%w: FileOffer chunks do not match manifest", ErrBadTransfer)
	}
	if r.pendingChunks == nil {
		r.pendingChunks = cloneChunkRefs(chunks)
	}
	return nil
}

func (r *Receiver) setManifest(o FileOffer) error {
	m, err := manifest.Decode(o.Manifest)
	if err != nil {
		return err
	}
	if !bytes.Equal(ids.ManifestID(o.Manifest), o.ManifestDigest) {
		return fmt.Errorf("%w: manifest_digest does not match manifest bytes", ErrBadTransfer)
	}
	if m.Name != o.Name || m.Size != o.Size ||
		uint64(len(m.Chunks)) != uint64(o.ChunkCount) || m.Compress != o.Compress {
		return fmt.Errorf("%w: manifest metadata does not match FileOffer", ErrBadTransfer)
	}
	if r.expectedEpoch != nil && m.Epoch != *r.expectedEpoch {
		return fmt.Errorf("%w: manifest epoch %d, want %d", ErrBadTransfer, m.Epoch, *r.expectedEpoch)
	}
	if r.pendingChunks != nil && !sameChunkRefs(r.pendingChunks, m.Chunks) {
		return fmt.Errorf("%w: previously supplied chunks do not match manifest", ErrBadTransfer)
	}
	if r.offer != nil && r.offer.Chunks != nil && !sameChunkRefs(r.offer.Chunks, m.Chunks) {
		return fmt.Errorf("%w: FileOffer chunks do not match manifest", ErrBadTransfer)
	}
	if r.manifest != nil && !sameManifest(*r.manifest, m) {
		return fmt.Errorf("%w: follow-up manifest changed", ErrBadTransfer)
	}
	cp := cloneManifest(m)
	r.manifest = &cp
	return nil
}

func (r *Receiver) chunkRefs() []manifest.ChunkRef {
	if r.manifest != nil {
		return r.manifest.Chunks
	}
	return r.pendingChunks
}

// TransferID returns this receiver's transfer id, or nil before any offer.
func (r *Receiver) TransferID() []byte {
	if r.offer == nil {
		return nil
	}
	return append([]byte(nil), r.offer.TransferID...)
}

// Manifest returns a defensive copy once the manifest has been validated.
func (r *Receiver) Manifest() (manifest.Manifest, bool) {
	if r.manifest == nil {
		return manifest.Manifest{}, false
	}
	return cloneManifest(*r.manifest), true
}

// HandleChunk verifies one received chunk against the manifest, decrypts it
// to prove the AEAD and CID, and stores the ciphertext in the chunk store.
// Duplicate chunks are idempotent; mismatches return ErrChunkMismatch.
func (r *Receiver) HandleChunk(frame ChunkFrame) error {
	if r.manifest == nil {
		return ErrManifestNeeded
	}
	if err := frame.Validate(); err != nil {
		return err
	}
	if !bytes.Equal(frame.TransferID, r.offer.TransferID) {
		return fmt.Errorf("%w: chunk transfer_id does not match receiver", ErrBadTransfer)
	}
	idx := uint64(frame.Index)
	if idx >= uint64(len(r.manifest.Chunks)) {
		return fmt.Errorf("%w: chunk index %d out of range", ErrChunkMismatch, frame.Index)
	}
	ref := r.manifest.Chunks[frame.Index]
	if frame.Offset != ref.Offset || uint64(frame.ChunkLen) != uint64(ref.Len)+crypto.TagSize {
		return fmt.Errorf("%w: chunk %d metadata does not match manifest", ErrChunkMismatch, frame.Index)
	}
	if !bytes.Equal(ids.ChunkID(frame.Chunk), ref.ChunkID) {
		return fmt.Errorf("%w: chunk %d ciphertext hash does not match manifest", ErrChunkMismatch, frame.Index)
	}
	plain, err := openChunk(r.offerMode(), r.groupKey, r.fileKeyForOffer(), r.offerContentID(), frame.Index, frame.Offset, frame.Chunk, ref.CID, ref.PlainLen)
	if err != nil {
		return fmt.Errorf("%w: chunk %d: %v", ErrChunkMismatch, frame.Index, err)
	}
	crypto.Wipe(plain)
	if err := r.store.Put(ref.ChunkID, frame.Chunk); err != nil {
		return fmt.Errorf("transfer: store received chunk %d: %w", frame.Index, err)
	}
	return nil
}

// MissingChunkIDs returns the manifest chunks that have not been received yet,
// in manifest order. It returns ErrManifestNeeded while no manifest is known.
func (r *Receiver) MissingChunkIDs() ([][]byte, error) {
	if r.manifest == nil {
		if r.pendingChunks == nil {
			return nil, ErrManifestNeeded
		}
	}
	var missing [][]byte
	for _, ref := range r.chunkRefs() {
		ok, err := r.store.Has(ref.ChunkID)
		if err != nil {
			return nil, err
		}
		if !ok {
			missing = append(missing, append([]byte(nil), ref.ChunkID...))
		}
	}
	return missing, nil
}

// Finalize assembles the verified plaintext file from the chunk store into
// destDir and returns its final, collision-free path plus the affirmative
// FileDone message. It never overwrites an existing file. If a chunk is
// missing it returns ErrMissingChunks and leaves the previously received
// chunks available for resume. A checksum or AEAD failure returns an error
// wrapping ErrChecksum/ErrChunkMismatch so CancelReasonFor maps it to
// FileCancel(checksum_mismatch).
func (r *Receiver) Finalize(destDir string) (string, FileDone, error) {
	var done FileDone
	if r.manifest == nil {
		return "", done, ErrManifestNeeded
	}
	if strings.TrimSpace(destDir) == "" {
		return "", done, fmt.Errorf("%w: empty destination directory", ErrBadTransfer)
	}
	if r.manifest.Compress != manifest.CompressNone {
		return "", done, fmt.Errorf("%w: compressed manifests are not supported", ErrBadTransfer)
	}
	missing, err := r.MissingChunkIDs()
	if err != nil {
		return "", done, err
	}
	if len(missing) > 0 {
		return "", done, fmt.Errorf("%w: %d of %d chunks are missing", ErrMissingChunks, len(missing), len(r.manifest.Chunks))
	}
	if err := os.MkdirAll(destDir, 0o700); err != nil {
		return "", done, fmt.Errorf("transfer: create destination directory: %w", err)
	}
	tmp, err := os.CreateTemp(destDir, ".necto-drop-*.part")
	if err != nil {
		return "", done, fmt.Errorf("transfer: create partial file: %w", err)
	}
	tmpName := tmp.Name()
	published := false
	defer func() {
		if !published {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return "", done, fmt.Errorf("transfer: set partial file mode: %w", err)
	}

	hash := blake3.New(32, nil)
	var total uint64
	for i, ref := range r.manifest.Chunks {
		ciphertext, err := r.store.Get(ref.ChunkID)
		if err != nil {
			return "", done, fmt.Errorf("%w: read chunk %d: %v", ErrChecksum, i, err)
		}
		if uint64(len(ciphertext)) != uint64(ref.Len)+crypto.TagSize {
			return "", done, fmt.Errorf("%w: chunk %d has %d ciphertext bytes, want %d", ErrChecksum, i, len(ciphertext), uint64(ref.Len)+crypto.TagSize)
		}
		plain, err := openChunk(r.offer.Mode, r.groupKey, r.fileKeyForOffer(), r.offerContentID(), uint32(i), ref.Offset, ciphertext, ref.CID, ref.PlainLen)
		if err != nil {
			return "", done, fmt.Errorf("%w: chunk %d: %v", ErrChecksum, i, err)
		}
		if ref.Offset != total || len(plain) != int(ref.PlainLen) {
			crypto.Wipe(plain)
			return "", done, fmt.Errorf("%w: chunk %d is not contiguous or has the wrong length", ErrChecksum, i)
		}
		if _, err := tmp.Write(plain); err != nil {
			crypto.Wipe(plain)
			return "", done, fmt.Errorf("transfer: write partial file: %w", err)
		}
		_, _ = hash.Write(plain)
		total += uint64(len(plain))
		crypto.Wipe(plain)
	}
	if total != r.manifest.Size {
		return "", done, fmt.Errorf("%w: assembled %d bytes, manifest says %d", ErrChecksum, total, r.manifest.Size)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return "", done, fmt.Errorf("transfer: sync partial file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return "", done, fmt.Errorf("transfer: close partial file: %w", err)
	}
	finalPath, err := publishNoOverwrite(tmpName, destDir, r.manifest.Name)
	if err != nil {
		return "", done, err
	}
	published = true
	if dir, openErr := os.Open(destDir); openErr == nil {
		_ = dir.Sync()
		_ = dir.Close()
	}
	done = FileDone{
		TransferID: append([]byte(nil), r.offer.TransferID...),
		BlobID:     append([]byte(nil), hash.Sum(nil)...),
		Size:       total,
		ChunkCount: uint32(len(r.manifest.Chunks)),
		OK:         true,
	}
	if err := done.Validate(); err != nil {
		return "", FileDone{}, err
	}
	return finalPath, done, nil
}

// CancelReasonFor maps a receiver-side verification error to FileCancel's
// reason field. Callers that need retry semantics can keep ErrMissingChunks/
// ErrManifestNeeded local and choose CancelTimeout themselves.
func CancelReasonFor(err error) CancelReason {
	if err == nil {
		return CancelUnknown
	}
	if errors.Is(err, ErrChunkMismatch) || errors.Is(err, ErrChecksum) ||
		errors.Is(err, chunk.ErrBadChunk) || errors.Is(err, crypto.ErrDecrypt) {
		return CancelChecksumMismatch
	}
	return CancelUnknown
}

// publishNoOverwrite links (or, when hard links are unavailable, copies into
// an exclusively created file) the finished temp file under a collision-free
// name. The source temp is removed after success.
func publishNoOverwrite(tmpName, dir, name string) (string, error) {
	for i := 0; i < 1_000_000; i++ {
		candidate := filepath.Join(dir, collisionName(name, i))
		err := os.Link(tmpName, candidate)
		if err == nil {
			_ = os.Remove(tmpName)
			return candidate, nil
		}
		if errors.Is(err, os.ErrExist) {
			continue
		}
		// Filesystems without hard links (or platforms that forbid them) use
		// an exclusive create + copy. This still never overwrites a file.
		path, copied, copyErr := copyToExclusive(tmpName, candidate)
		if copied {
			_ = os.Remove(tmpName)
			return path, nil
		}
		if errors.Is(copyErr, os.ErrExist) {
			continue
		}
		if copyErr != nil {
			return "", fmt.Errorf("transfer: publish destination: %w", copyErr)
		}
		return "", fmt.Errorf("transfer: publish destination: %w", err)
	}
	return "", fmt.Errorf("transfer: no free destination name for %q", name)
}

func copyToExclusive(src, dst string) (string, bool, error) {
	in, err := os.Open(src)
	if err != nil {
		return "", false, err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", false, err
	}
	ok := false
	defer func() {
		_ = out.Close()
		if !ok {
			_ = os.Remove(dst)
		}
	}()
	if _, err := io.Copy(out, in); err != nil {
		return "", false, err
	}
	if err := out.Sync(); err != nil {
		return "", false, err
	}
	if err := out.Close(); err != nil {
		return "", false, err
	}
	ok = true
	return dst, true, nil
}

// collisionName follows docs/transfer.md §5.2: "name (1).ext" for the first
// collision, "name (2).ext" for the next, and so on. A leading-dot name has
// no extension split so ".profile" becomes ".profile (1)".
func collisionName(name string, n int) string {
	if n == 0 {
		return name
	}
	stem, ext := name, ""
	if dot := strings.LastIndexByte(name, '.'); dot > 0 && dot < len(name)-1 {
		stem, ext = name[:dot], name[dot:]
	}
	return stem + " (" + strconv.Itoa(n) + ")" + ext
}

func cloneStringPtr(s *string) *string {
	if s == nil {
		return nil
	}
	v := *s
	return &v
}

func cloneOffer(o FileOffer) FileOffer {
	c := o
	c.TransferID = append([]byte(nil), o.TransferID...)
	c.ManifestDigest = append([]byte(nil), o.ManifestDigest...)
	c.Mime = cloneStringPtr(o.Mime)
	if o.Manifest != nil {
		c.Manifest = append([]byte(nil), o.Manifest...)
	}
	c.Chunks = cloneChunkRefs(o.Chunks)
	c.OriginID = append([]byte(nil), o.OriginID...)
	c.ContentID = append([]byte(nil), o.ContentID...)
	c.FileKey = append([]byte(nil), o.FileKey...)
	return c
}

func cloneChunkRefs(refs []manifest.ChunkRef) []manifest.ChunkRef {
	if refs == nil {
		return nil
	}
	out := make([]manifest.ChunkRef, len(refs))
	for i, r := range refs {
		out[i] = manifest.ChunkRef{
			Offset: r.Offset, Len: r.Len, PlainLen: r.PlainLen,
			ChunkID: append([]byte(nil), r.ChunkID...),
			CID:     append([]byte(nil), r.CID...),
		}
	}
	return out
}

func cloneManifest(m manifest.Manifest) manifest.Manifest {
	m.Mime = cloneStringPtr(m.Mime)
	m.Chunks = cloneChunkRefs(m.Chunks)
	return m
}

func sameOfferMetadata(a, b FileOffer) bool {
	return bytes.Equal(a.TransferID, b.TransferID) &&
		a.Name == b.Name && a.Size == b.Size &&
		bytes.Equal(a.ManifestDigest, b.ManifestDigest) &&
		a.ChunkCount == b.ChunkCount && a.Compress == b.Compress &&
		a.Mode == b.Mode && a.KeepSeed == b.KeepSeed && a.TTLMs == b.TTLMs &&
		bytes.Equal(a.FolderID, b.FolderID) && a.RelPath == b.RelPath &&
		bytes.Equal(a.BaseHash, b.BaseHash) && bytes.Equal(a.FileHash, b.FileHash) &&
		bytes.Equal(a.Vector, b.Vector) && a.MtimeMs == b.MtimeMs &&
		bytes.Equal(a.OriginID, b.OriginID) &&
		bytes.Equal(a.ContentID, b.ContentID) &&
		bytes.Equal(a.FileKey, b.FileKey) &&
		equalOptionalString(a.Mime, b.Mime)
}

func (r *Receiver) offerMode() Mode {
	if r.offer == nil {
		return ModeDrop
	}
	return r.offer.Mode
}

func (r *Receiver) offerContentID() []byte {
	if r.offer == nil {
		return nil
	}
	return r.offer.ContentID
}

func (r *Receiver) fileKeyForOffer() []byte {
	if len(r.fileKey) != 0 {
		return r.fileKey
	}
	if r.offer == nil {
		return nil
	}
	return r.offer.FileKey
}

// sealChunk dispatches between the v2 file-key drop AAD and the
// position-independent folder-sync chunk construction.
func sealChunk(mode Mode, groupKey, fileKey, contentID []byte, index uint32, offset uint64, plain []byte) (chunk.Sealed, error) {
	if mode == ModeDrop {
		return chunk.Seal(fileKey, contentID, index, offset, plain)
	}
	return chunk.SealContent(groupKey, plain)
}

func openChunk(mode Mode, groupKey, fileKey, contentID []byte, index uint32, offset uint64, ciphertext, cid []byte, plainLen uint32) ([]byte, error) {
	if mode == ModeDrop {
		return chunk.Open(fileKey, contentID, index, offset, ciphertext, cid, plainLen)
	}
	return chunk.OpenContent(groupKey, ciphertext, cid, plainLen)
}

// hashSourceToTemp reads a non-seekable source once into a private temporary
// file while computing its full-file content hash. The caller then re-reads
// that file for chunking/sealing, so multiple passes never buffer a large file
// in memory.
func hashSourceToTemp(ctx context.Context, src io.Reader) (*os.File, []byte, error) {
	tmp, err := os.CreateTemp("", "necto-prepare-*")
	if err != nil {
		return nil, nil, fmt.Errorf("transfer: create preparation spool: %w", err)
	}
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
	}
	if err := tmp.Chmod(0o600); err != nil {
		cleanup()
		return nil, nil, fmt.Errorf("transfer: protect preparation spool: %w", err)
	}
	h := blake3.New(32, nil)
	buf := make([]byte, 256<<10)
	for {
		if err := ctx.Err(); err != nil {
			cleanup()
			return nil, nil, err
		}
		n, readErr := src.Read(buf)
		if n > 0 {
			if _, err := tmp.Write(buf[:n]); err != nil {
				cleanup()
				return nil, nil, fmt.Errorf("transfer: write preparation spool: %w", err)
			}
			_, _ = h.Write(buf[:n])
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			cleanup()
			return nil, nil, fmt.Errorf("transfer: read source while hashing: %w", readErr)
		}
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		cleanup()
		return nil, nil, fmt.Errorf("transfer: rewind preparation spool: %w", err)
	}
	return tmp, h.Sum(nil), nil
}

func sameManifest(a, b manifest.Manifest) bool {
	return a.Version == b.Version && a.Name == b.Name && a.Size == b.Size &&
		a.Chunker == b.Chunker && a.Epoch == b.Epoch &&
		a.CreatedAtMs == b.CreatedAtMs && a.Compress == b.Compress &&
		equalOptionalString(a.Mime, b.Mime) && sameChunkRefs(a.Chunks, b.Chunks)
}

func sameChunkRefs(a, b []manifest.ChunkRef) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].Offset != b[i].Offset || a[i].Len != b[i].Len ||
			a[i].PlainLen != b[i].PlainLen ||
			!bytes.Equal(a[i].ChunkID, b[i].ChunkID) ||
			!bytes.Equal(a[i].CID, b[i].CID) {
			return false
		}
	}
	return true
}

func equalOptionalString(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

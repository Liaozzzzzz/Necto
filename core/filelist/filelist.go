// Package filelist defines the kind=4 clipboard manifest. It is only metadata:
// each entry embeds a transfer manifest whose encrypted chunks live in the
// shared CAS and can be fetched with the normal ChunkFetch path.
package filelist

import (
	"errors"
	"fmt"
	"unicode/utf8"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

const Version uint8 = 1

// MaxBytes keeps the manifest within the protocol's inline threshold.
const MaxBytes = protocol.InlineThreshold

var ErrBadList = errors.New("filelist: invalid file-list payload")

// Entry is one file in a copied file list. ManifestBytes is the canonical
// transfer.Manifest; TransferID keys its encrypted chunks in the CAS.
type Entry struct {
	Name          string
	Size          uint64
	Mime          *string
	BlobID        []byte
	TransferID    []byte
	ManifestBytes []byte
}

// List is the canonical kind=4 clipboard payload.
type List struct {
	Version uint8
	Entries []Entry
}

func optionalText(v *string) any {
	if v == nil {
		return nil
	}
	return *v
}

func (e Entry) Validate() error {
	if err := manifest.ValidateName(e.Name); err != nil {
		return fmt.Errorf("%w: %v", ErrBadList, err)
	}
	if len(e.BlobID) != ids.BlobIDSize {
		return fmt.Errorf("%w: blob_id is %d bytes", ErrBadList, len(e.BlobID))
	}
	if len(e.TransferID) != ids.TransferIDSize {
		return fmt.Errorf("%w: transfer_id is %d bytes", ErrBadList, len(e.TransferID))
	}
	m, err := manifest.Decode(e.ManifestBytes)
	if err != nil {
		return fmt.Errorf("%w: manifest: %v", ErrBadList, err)
	}
	if m.Name != e.Name {
		return fmt.Errorf("%w: manifest name %q does not match entry name %q", ErrBadList, m.Name, e.Name)
	}
	if m.Size != e.Size {
		return fmt.Errorf("%w: manifest size %d does not match entry size %d", ErrBadList, m.Size, e.Size)
	}
	if m.Compress != manifest.CompressNone {
		return fmt.Errorf("%w: compressed manifests are not supported", ErrBadList)
	}
	return nil
}

func (l List) Validate() error {
	if l.Version != Version {
		return fmt.Errorf("%w: version %d, want %d", ErrBadList, l.Version, Version)
	}
	if len(l.Entries) == 0 {
		return fmt.Errorf("%w: empty entries", ErrBadList)
	}
	if len(l.Entries) > 4096 {
		return fmt.Errorf("%w: too many entries (%d)", ErrBadList, len(l.Entries))
	}
	for i, entry := range l.Entries {
		if err := entry.Validate(); err != nil {
			return fmt.Errorf("%w: entry %d: %v", ErrBadList, i, err)
		}
	}
	return nil
}

func (l List) Encode() ([]byte, error) {
	if err := l.Validate(); err != nil {
		return nil, err
	}
	entries := make([]any, 0, len(l.Entries))
	for _, e := range l.Entries {
		entries = append(entries, map[uint8]any{
			1: e.Name, 2: e.Size, 3: optionalText(e.Mime), 4: e.BlobID,
			5: e.TransferID, 6: e.ManifestBytes,
		})
	}
	data, err := codec.Encode(map[uint8]any{1: l.Version, 2: entries})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadList, err)
	}
	if len(data) > MaxBytes {
		return nil, fmt.Errorf("%w: manifest is %d bytes, limit is %d", ErrBadList, len(data), MaxBytes)
	}
	return data, nil
}

// ContentID is the group-independent identity of the logical file list. The
// per-group transfer ids and manifests are deliberately excluded because they
// differ when the same files are fanned out through different encryption
// scopes; names, sizes, MIME types and plaintext blob ids stay identical.
func (l List) ContentID() []byte {
	entries := make([]any, 0, len(l.Entries))
	for _, entry := range l.Entries {
		entries = append(entries, map[uint8]any{
			1: entry.Name, 2: entry.Size, 3: optionalText(entry.Mime), 4: entry.BlobID,
		})
	}
	canonical, err := codec.Encode(map[uint8]any{1: l.Version, 2: entries})
	if err != nil {
		return nil
	}
	return ids.ContentID(uint8(protocol.KindFileList), canonical)
}

func Decode(data []byte) (List, error) {
	var out List
	if len(data) == 0 || len(data) > MaxBytes {
		return out, fmt.Errorf("%w: manifest length %d", ErrBadList, len(data))
	}
	v, err := codec.Decode(data)
	if err != nil {
		return out, fmt.Errorf("%w: %v", ErrBadList, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return out, fmt.Errorf("%w: %v", ErrBadList, err)
	}
	if out.Version, err = codec.GetUint8(m, 1); err != nil {
		return out, fmt.Errorf("%w: %v", ErrBadList, err)
	}
	rawEntries, err := codec.GetArray(m, 2)
	if err != nil {
		return out, fmt.Errorf("%w: %v", ErrBadList, err)
	}
	for i, raw := range rawEntries {
		em, err := codec.AsMap(raw)
		if err != nil {
			return out, fmt.Errorf("%w: entry %d: %v", ErrBadList, i, err)
		}
		e := Entry{}
		if e.Name, err = codec.GetText(em, 1); err != nil {
			return out, fmt.Errorf("%w: entry %d: %v", ErrBadList, i, err)
		}
		if e.Size, err = codec.GetUint(em, 2); err != nil {
			return out, fmt.Errorf("%w: entry %d: %v", ErrBadList, i, err)
		}
		if e.Mime, err = codec.GetOptionalText(em, 3); err != nil {
			return out, fmt.Errorf("%w: entry %d: %v", ErrBadList, i, err)
		}
		if e.BlobID, err = codec.GetBytes(em, 4); err != nil {
			return out, fmt.Errorf("%w: entry %d: %v", ErrBadList, i, err)
		}
		if e.TransferID, err = codec.GetBytes(em, 5); err != nil {
			return out, fmt.Errorf("%w: entry %d: %v", ErrBadList, i, err)
		}
		if e.ManifestBytes, err = codec.GetBytes(em, 6); err != nil {
			return out, fmt.Errorf("%w: entry %d: %v", ErrBadList, i, err)
		}
		out.Entries = append(out.Entries, e)
	}
	if err := out.Validate(); err != nil {
		return List{}, err
	}
	return out, nil
}

// FromPrepared converts a prepared transfer into a list entry. The caller is
// responsible for uploading the already-sealed chunks to the NAS CAS.
func FromPrepared(p transfer.PreparedDrop) Entry {
	return Entry{
		Name: p.Offer.Name, Size: p.Offer.Size, Mime: p.Offer.Mime,
		BlobID:        append([]byte(nil), p.BlobID...),
		TransferID:    append([]byte(nil), p.Offer.TransferID...),
		ManifestBytes: append([]byte(nil), p.ManifestBytes...),
	}
}

// Offer rebuilds the FileOffer a transfer.Receiver needs for one entry.
func (e Entry) Offer() (transfer.FileOffer, error) {
	if err := e.Validate(); err != nil {
		return transfer.FileOffer{}, err
	}
	m, err := manifest.Decode(e.ManifestBytes)
	if err != nil {
		return transfer.FileOffer{}, err
	}
	// File-list senders prepare drops with KeepSeed so the companion FileOffer
	// carries that flag. It is part of the immutable offer metadata compared by
	// Receiver.HandleOffer, so the rebuilt descriptor must match it (all
	// file-list entries are ordinary drops).
	offer := transfer.FileOffer{
		TransferID: append([]byte(nil), e.TransferID...), Name: e.Name, Size: e.Size,
		Mime: e.Mime, ManifestDigest: ids.ManifestID(e.ManifestBytes),
		ChunkCount: uint32(len(m.Chunks)), Chunks: m.Chunks,
		Manifest: append([]byte(nil), e.ManifestBytes...), Compress: m.Compress,
		Mode: transfer.ModeDrop, KeepSeed: true,
	}
	if err := offer.Validate(); err != nil {
		return transfer.FileOffer{}, err
	}
	return offer, nil
}

// Preview is a short, human-readable summary suitable for ClipPut.preview.
func (l List) Preview() string {
	if len(l.Entries) == 0 {
		return "文件列表"
	}
	name := l.Entries[0].Name
	if len(l.Entries) == 1 {
		return previewText(name, 200)
	}
	return previewText(fmt.Sprintf("%s 等 %d 个文件", name, len(l.Entries)), 200)
}

func previewText(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	return string([]rune(s)[:max])
}

// BlobID is the protocol content_id for kind=4: BLAKE3(canonical manifest).
func (l List) BlobID() ([]byte, error) {
	data, err := l.Encode()
	if err != nil {
		return nil, err
	}
	return ids.BlobID(data), nil
}

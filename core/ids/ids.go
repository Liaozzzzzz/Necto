// Package ids derives the stable identifiers defined by necto/1.
//
// Every derivation includes a "necto/1/..." domain separator. IDs are byte
// strings on the wire; none of these functions returns hex text.
package ids

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"

	"lukechampine.com/blake3"
)

const (
	DeviceIDSize   = 16
	GroupIDSize     = 16
	MsgIDSize      = 16
	TransferIDSize = 16
	ThreadIDSize   = 16
	ContentIDSize  = 32
	CIDSize        = 32
	ChunkIDSize    = 32
	BlobIDSize     = 32
	ManifestIDSize = 32
)

func hash(parts ...[]byte) [32]byte {
	h := blake3.New(32, nil)
	for _, p := range parts {
		_, _ = h.Write(p) // in-memory Hash.Write never returns an error
	}
	var out [32]byte
	copy(out[:], h.Sum(nil))
	return out
}

// DeviceID derives DeviceId from the device's Ed25519 public key:
//
//	BLAKE3("necto/1/device" ‖ ed25519_pub)[0..16]
//
// A valid Ed25519 public key is 32 bytes; any other length is rejected.
func DeviceID(ed25519Pub []byte) ([]byte, error) {
	if len(ed25519Pub) != 32 {
		return nil, fmt.Errorf("ids: ed25519 public key is %d bytes, want 32", len(ed25519Pub))
	}
	sum := hash([]byte("necto/1/device"), ed25519Pub)
	out := make([]byte, DeviceIDSize)
	copy(out, sum[:DeviceIDSize])
	return out, nil
}

// ContentID derives the content address for a clipboard payload:
//
//	BLAKE3("necto/1/content" ‖ kind ‖ 0x00 ‖ canonical_payload_bytes)[0..32]
//
// The payload is hashed as-is: no trimming or newline normalization.
func ContentID(kind uint8, canonicalPayload []byte) []byte {
	prefix := []byte("necto/1/content")
	h := blake3.New(32, nil)
	_, _ = h.Write(prefix)
	_, _ = h.Write([]byte{kind, 0x00})
	_, _ = h.Write(canonicalPayload)
	sum := h.Sum(nil)
	out := make([]byte, ContentIDSize)
	copy(out, sum)
	return out
}

// CID derives the convergent-encryption key input for an encoded chunk.
// encodedChunk is the bytes that were sent into AEAD (after optional zstd
// compression). plainLen is the original, uncompressed chunk length:
//
//	BLAKE3("necto/1/cid" ‖ plain_len(LE4) ‖ encodedChunk)
//
// The length prefix disambiguates compressed and uncompressed encodings of
// different original sizes, which transfer.md §4.1 relies on.
func CID(plainLen uint32, encodedChunk []byte) []byte {
	h := blake3.New(32, nil)
	_, _ = h.Write([]byte("necto/1/cid"))
	var lenBuf [4]byte
	binary.LittleEndian.PutUint32(lenBuf[:], plainLen)
	_, _ = h.Write(lenBuf[:])
	_, _ = h.Write(encodedChunk)
	return h.Sum(nil)
}

// ChunkID is the CAS address: BLAKE3(ciphertext).
func ChunkID(ciphertext []byte) []byte {
	sum := blake3.Sum256(ciphertext)
	return append([]byte(nil), sum[:]...)
}

// BlobID is the hash of the complete plaintext file.
func BlobID(plaintext []byte) []byte {
	sum := blake3.Sum256(plaintext)
	return append([]byte(nil), sum[:]...)
}

// ManifestID is BLAKE3(canonical_plaintext_manifest_cbor).
func ManifestID(canonicalManifest []byte) []byte {
	sum := blake3.Sum256(canonicalManifest)
	return append([]byte(nil), sum[:]...)
}

// UUIDv7 builds a 16-byte UUIDv7 with a caller-supplied millisecond timestamp
// and entropy source. The first 48 bits are the big-endian timestamp, the
// version nibble is 7, and the RFC 4122 variant bits are 10. The remaining
// bits are random.
func UUIDv7(nowMs int64, entropy io.Reader) ([]byte, error) {
	if entropy == nil {
		return nil, errors.New("ids: nil entropy reader")
	}
	if nowMs < 0 || nowMs > (1<<48)-1 {
		return nil, fmt.Errorf("ids: timestamp %d does not fit in 48 bits", nowMs)
	}
	b := make([]byte, MsgIDSize)
	b[0] = byte(uint64(nowMs) >> 40)
	b[1] = byte(uint64(nowMs) >> 32)
	b[2] = byte(uint64(nowMs) >> 24)
	b[3] = byte(uint64(nowMs) >> 16)
	b[4] = byte(uint64(nowMs) >> 8)
	b[5] = byte(nowMs)
	if _, err := io.ReadFull(entropy, b[6:]); err != nil {
		return nil, fmt.Errorf("ids: read entropy: %w", err)
	}
	b[6] = b[6]&0x0f | 0x70
	b[8] = b[8]&0x3f | 0x80
	return b, nil
}

// NewMsgID builds a UUIDv7 for the current wall-clock millisecond.
func NewMsgID(nowMs int64) ([]byte, error) {
	return UUIDv7(nowMs, rand.Reader)
}

// RandomID returns n random bytes from crypto/rand.
func RandomID(n int) ([]byte, error) {
	if n <= 0 {
		return nil, fmt.Errorf("ids: invalid random id size %d", n)
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(rand.Reader, b); err != nil {
		return nil, fmt.Errorf("ids: read random bytes: %w", err)
	}
	return b, nil
}

// NewGroupID returns a random 16-byte group identifier.
func NewGroupID() ([]byte, error) { return RandomID(GroupIDSize) }

// NewTransferID returns a random 16-byte transfer identifier.
func NewTransferID() ([]byte, error) { return RandomID(TransferIDSize) }

// Hex returns the lowercase hexadecimal form used in logs and test vectors.
func Hex(id []byte) string { return hex.EncodeToString(id) }

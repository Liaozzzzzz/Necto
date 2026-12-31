package chunk

import (
	"encoding/binary"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
)

// ErrBadChunk means chunk parameters or encrypted data are invalid.
var ErrBadChunk = errors.New("chunk: invalid chunk")

// AADDomain prefixes the v2 chunk AAD.
const AADDomain = "necto/2/chunk-aad"

// AADLength is the fixed size of the chunk AEAD AAD:
// domain(17) ‖ content_id(32) ‖ index(LE8) ‖ offset(LE8) ‖ chunk_len(LE4).
// The proposal's "51 bytes" is an arithmetic typo: its own fields total 69.
const AADLength = len(AADDomain) + 32 + 8 + 8 + 4

// AAD builds the v2 file-level chunk AAD:
//
//	"necto/2/chunk-aad" ‖ content_id(32) ‖ index(LE8) ‖ offset(LE8) ‖ chunk_len(LE4)
//
// chunkLen is the ciphertext length including the 16-byte tag.
func AAD(contentID []byte, index uint32, offset uint64, chunkLen uint32) ([]byte, error) {
	if len(contentID) != 32 {
		return nil, fmt.Errorf("%w: content_id is %d bytes, want 32", ErrBadChunk, len(contentID))
	}
	out := make([]byte, AADLength)
	copy(out, AADDomain)
	copy(out[len(AADDomain):], contentID)
	at := len(AADDomain) + 32
	binary.LittleEndian.PutUint64(out[at:at+8], uint64(index))
	binary.LittleEndian.PutUint64(out[at+8:at+16], offset)
	binary.LittleEndian.PutUint32(out[at+16:at+20], chunkLen)
	return out, nil
}

// Sealed is the deterministic encryption result for one chunk.
type Sealed struct {
	CID        []byte // convergent key input, BLAKE3("necto/1/cid" ‖ len ‖ plaintext)
	ChunkID    []byte // BLAKE3(ciphertext), CAS address
	Ciphertext []byte // includes the 16-byte AEAD tag
	PlainLen   uint32 // size of the plaintext passed to AEAD
}

// Seal encrypts one chunk with the file-level key.
//
// The XChaCha20-Poly1305 nonce is always 24 zero bytes. This is safe here (and
// is the one place such a nonce is allowed) because chunk_key is derived from
// the file key plus the full plaintext CID, and the file-level AAD binds the
// chunk's position. A random nonce would destroy deterministic deduplication.
func Seal(fileKey, contentID []byte, index uint32, offset uint64, plaintext []byte) (Sealed, error) {
	var zero Sealed
	if len(fileKey) != crypto.KeySize {
		return zero, fmt.Errorf("%w: file_key is %d bytes, want %d", ErrBadChunk, len(fileKey), crypto.KeySize)
	}
	if len(plaintext) == 0 {
		return zero, fmt.Errorf("%w: empty chunk", ErrBadChunk)
	}
	if len(plaintext) > MaxSize {
		return zero, fmt.Errorf("%w: plaintext is %d bytes, max %d", ErrBadChunk, len(plaintext), MaxSize)
	}
	cid := ids.CID(uint32(len(plaintext)), plaintext)
	key, err := crypto.DeriveChunkKey(fileKey, cid)
	if err != nil {
		return zero, fmt.Errorf("%w: %v", ErrBadChunk, err)
	}
	defer crypto.Wipe(key)
	chunkLen := uint32(len(plaintext) + crypto.TagSize)
	aad, err := AAD(contentID, index, offset, chunkLen)
	if err != nil {
		return zero, err
	}
	nonce := make([]byte, crypto.NonceSize) // fixed all-zero nonce, see comment above
	ciphertext, err := crypto.Seal(key, nonce, plaintext, aad)
	if err != nil {
		return zero, fmt.Errorf("%w: %v", ErrBadChunk, err)
	}
	return Sealed{
		CID:        cid,
		ChunkID:    ids.ChunkID(ciphertext),
		Ciphertext: ciphertext,
		PlainLen:   uint32(len(plaintext)),
	}, nil
}

// Open authenticates/decrypts one chunk and verifies that the decrypted bytes
// match plainLen and the CID from the encrypted manifest. The caller must
// additionally verify BLAKE3(ciphertext) == manifest.ChunkID before use.
func Open(fileKey, contentID []byte, index uint32, offset uint64, ciphertext, cid []byte, plainLen uint32) ([]byte, error) {
	if len(fileKey) != crypto.KeySize {
		return nil, fmt.Errorf("%w: file_key is %d bytes, want %d", ErrBadChunk, len(fileKey), crypto.KeySize)
	}
	if len(cid) != 32 {
		return nil, fmt.Errorf("%w: cid is %d bytes, want 32", ErrBadChunk, len(cid))
	}
	if len(ciphertext) <= crypto.TagSize {
		return nil, fmt.Errorf("%w: ciphertext is too short", ErrBadChunk)
	}
	if len(ciphertext) > MaxSize+crypto.TagSize {
		return nil, fmt.Errorf("%w: ciphertext is too long", ErrBadChunk)
	}
	if int(plainLen) > MaxSize {
		return nil, fmt.Errorf("%w: plain_len %d exceeds max", ErrBadChunk, plainLen)
	}
	key, err := crypto.DeriveChunkKey(fileKey, cid)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadChunk, err)
	}
	defer crypto.Wipe(key)
	aad, err := AAD(contentID, index, offset, uint32(len(ciphertext)))
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, crypto.NonceSize)
	plain, err := crypto.Open(key, nonce, ciphertext, aad)
	if err != nil {
		return nil, err // crypto.ErrDecrypt is preserved for errors.Is
	}
	if len(plain) != int(plainLen) {
		return nil, fmt.Errorf("%w: decrypted length %d != plain_len %d", ErrBadChunk, len(plain), plainLen)
	}
	if !bytesEqual(ids.CID(plainLen, plain), cid) {
		return nil, fmt.Errorf("%w: decrypted chunk cid mismatch", ErrBadChunk)
	}
	return plain, nil
}

// syncAAD domain-separates folder-sync chunks from single-transfer chunks.
// Sync chunks deliberately carry no transfer id, index or offset in their
// AEAD input: their ciphertext is addressed only by its plaintext, so the
// same chunk can be reused at any position in any file (and across file
// versions). The per-chunk key is derived from the full plaintext CID and
// the nonce is fixed all-zero, exactly like the drop chunk scheme.
var syncAAD = []byte("necto/1/sync-chunk")

// SealContent encrypts one folder-sync chunk with a position-independent,
// content-addressed address. Files with unchanged regions therefore keep the
// same ChunkID even when an insertion shifts later chunk offsets.
func SealContent(groupKey, plaintext []byte) (Sealed, error) {
	var zero Sealed
	if len(plaintext) == 0 {
		return zero, fmt.Errorf("%w: empty chunk", ErrBadChunk)
	}
	if len(plaintext) > MaxSize {
		return zero, fmt.Errorf("%w: plaintext is %d bytes, max %d", ErrBadChunk, len(plaintext), MaxSize)
	}
	cid := ids.CID(uint32(len(plaintext)), plaintext)
	key, err := crypto.DeriveContentChunkKey(groupKey, cid)
	if err != nil {
		return zero, fmt.Errorf("%w: %v", ErrBadChunk, err)
	}
	defer crypto.Wipe(key)
	nonce := make([]byte, crypto.NonceSize)
	ciphertext, err := crypto.Seal(key, nonce, plaintext, syncAAD)
	if err != nil {
		return zero, fmt.Errorf("%w: %v", ErrBadChunk, err)
	}
	return Sealed{
		CID:        cid,
		ChunkID:    ids.ChunkID(ciphertext),
		Ciphertext: ciphertext,
		PlainLen:   uint32(len(plaintext)),
	}, nil
}

// OpenContent verifies and decrypts a folder-sync chunk produced by
// SealContent. It performs the same AEAD, plaintext length and CID checks as
// Open; callers must still verify BLAKE3(ciphertext) == manifest.ChunkID.
func OpenContent(groupKey, ciphertext, cid []byte, plainLen uint32) ([]byte, error) {
	if len(cid) != 32 {
		return nil, fmt.Errorf("%w: cid is %d bytes, want 32", ErrBadChunk, len(cid))
	}
	if len(ciphertext) <= crypto.TagSize {
		return nil, fmt.Errorf("%w: ciphertext is too short", ErrBadChunk)
	}
	if len(ciphertext) > MaxSize+crypto.TagSize {
		return nil, fmt.Errorf("%w: ciphertext is too long", ErrBadChunk)
	}
	if int(plainLen) > MaxSize {
		return nil, fmt.Errorf("%w: plain_len %d exceeds max", ErrBadChunk, plainLen)
	}
	key, err := crypto.DeriveContentChunkKey(groupKey, cid)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadChunk, err)
	}
	defer crypto.Wipe(key)
	nonce := make([]byte, crypto.NonceSize)
	plain, err := crypto.Open(key, nonce, ciphertext, syncAAD)
	if err != nil {
		return nil, err
	}
	if len(plain) != int(plainLen) {
		return nil, fmt.Errorf("%w: decrypted length %d != plain_len %d", ErrBadChunk, len(plain), plainLen)
	}
	if !bytesEqual(ids.CID(plainLen, plain), cid) {
		return nil, fmt.Errorf("%w: decrypted chunk cid mismatch", ErrBadChunk)
	}
	return plain, nil
}

func bytesEqual(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

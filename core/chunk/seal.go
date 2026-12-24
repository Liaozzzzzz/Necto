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

// AADLength is the fixed size of the chunk AEAD AAD:
// transfer_id(16) ‖ index(LE8) ‖ offset(LE8) ‖ chunk_len(LE4).
const AADLength = 16 + 8 + 8 + 4

// AAD builds the chunk AEAD additional authenticated data from transfer.md §3:
//
//	transfer_id ‖ index(LE8) ‖ offset(LE8) ‖ chunk_len(LE4)
//
// chunkLen is the ciphertext length including the 16-byte tag.
func AAD(transferID []byte, index uint32, offset uint64, chunkLen uint32) ([]byte, error) {
	if len(transferID) != 16 {
		return nil, fmt.Errorf("%w: transfer_id is %d bytes, want 16", ErrBadChunk, len(transferID))
	}
	out := make([]byte, AADLength)
	copy(out[:16], transferID)
	binary.LittleEndian.PutUint64(out[16:24], uint64(index))
	binary.LittleEndian.PutUint64(out[24:32], offset)
	binary.LittleEndian.PutUint32(out[32:36], chunkLen)
	return out, nil
}

// Sealed is the deterministic encryption result for one chunk.
type Sealed struct {
	CID        []byte // convergent key input, BLAKE3("necto/1/cid" ‖ len ‖ plaintext)
	ChunkID    []byte // BLAKE3(ciphertext), CAS address
	Ciphertext []byte // includes the 16-byte AEAD tag
	PlainLen   uint32 // size of the plaintext passed to AEAD
}

// Seal encrypts one chunk with the convergent key derived from its plaintext.
//
// The XChaCha20-Poly1305 nonce is always 24 zero bytes. This is safe here (and
// is the one place such a nonce is allowed) because chunk_key is derived from
// the full plaintext and a given plaintext is encrypted only once for a given
// key/epoch. A random nonce would destroy deterministic deduplication.
func Seal(groupKey, transferID []byte, index uint32, offset uint64, plaintext []byte) (Sealed, error) {
	var zero Sealed
	if len(plaintext) == 0 {
		return zero, fmt.Errorf("%w: empty chunk", ErrBadChunk)
	}
	if len(plaintext) > MaxSize {
		return zero, fmt.Errorf("%w: plaintext is %d bytes, max %d", ErrBadChunk, len(plaintext), MaxSize)
	}
	cid := ids.CID(uint32(len(plaintext)), plaintext)
	key, err := crypto.DeriveChunkKey(groupKey, cid)
	if err != nil {
		return zero, fmt.Errorf("%w: %v", ErrBadChunk, err)
	}
	defer crypto.Wipe(key)
	chunkLen := uint32(len(plaintext) + crypto.TagSize)
	aad, err := AAD(transferID, index, offset, chunkLen)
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
// match plainLen and the convergent cid from the encrypted manifest. The caller
// must additionally verify BLAKE3(ciphertext) == manifest.ChunkID before use.
func Open(groupKey, transferID []byte, index uint32, offset uint64, ciphertext, cid []byte, plainLen uint32) ([]byte, error) {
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
	key, err := crypto.DeriveChunkKey(groupKey, cid)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadChunk, err)
	}
	defer crypto.Wipe(key)
	aad, err := AAD(transferID, index, offset, uint32(len(ciphertext)))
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
	key, err := crypto.DeriveChunkKey(groupKey, cid)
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
	key, err := crypto.DeriveChunkKey(groupKey, cid)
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

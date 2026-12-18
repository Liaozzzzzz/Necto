package crypto

import (
	"errors"
	"fmt"
	"io"

	"golang.org/x/crypto/chacha20poly1305"
)

const (
	// NonceSize is the XChaCha20-Poly1305 nonce length used on the wire.
	NonceSize = chacha20poly1305.NonceSizeX // 24
	// TagSize is the Poly1305 authentication tag appended to every ciphertext.
	TagSize = chacha20poly1305.Overhead // 16
)

// ErrDecrypt is returned for every AEAD open failure. Callers must not expose
// a finer distinction; a failed tag check is always just ERR_DECRYPT.
var ErrDecrypt = errors.New("crypto: AEAD authentication failed")

func aead(key []byte) (cipherAEAD, error) {
	if len(key) != KeySize {
		return nil, fmt.Errorf("crypto: AEAD key is %d bytes, want %d", len(key), KeySize)
	}
	return chacha20poly1305.NewX(key)
}

type cipherAEAD interface {
	Seal(dst, nonce, plaintext, additionalData []byte) []byte
	Open(dst, nonce, ciphertext, additionalData []byte) ([]byte, error)
}

// Seal encrypts plaintext with XChaCha20-Poly1305. The returned ciphertext
// includes the 16-byte authentication tag at the end; nonce is carried
// separately by the enclosing protocol structure.
func Seal(key, nonce, plaintext, aad []byte) ([]byte, error) {
	a, err := aead(key)
	if err != nil {
		return nil, err
	}
	if len(nonce) != NonceSize {
		return nil, fmt.Errorf("crypto: nonce is %d bytes, want %d", len(nonce), NonceSize)
	}
	return a.Seal(nil, nonce, plaintext, aad), nil
}

// Open decrypts and authenticates ciphertext (with its trailing tag).
func Open(key, nonce, ciphertext, aad []byte) ([]byte, error) {
	a, err := aead(key)
	if err != nil {
		return nil, err
	}
	if len(nonce) != NonceSize {
		return nil, fmt.Errorf("crypto: nonce is %d bytes, want %d", len(nonce), NonceSize)
	}
	plain, err := a.Open(nil, nonce, ciphertext, aad)
	if err != nil {
		return nil, ErrDecrypt
	}
	return plain, nil
}

// SealRandom draws a fresh 24-byte nonce from r and seals plaintext. The
// nonce must be stored alongside the ciphertext by the caller.
func SealRandom(key, plaintext, aad []byte, r io.Reader) (nonce, ciphertext []byte, err error) {
	if r == nil {
		return nil, nil, errors.New("crypto: nil random reader")
	}
	nonce = make([]byte, NonceSize)
	if _, err := io.ReadFull(r, nonce); err != nil {
		return nil, nil, fmt.Errorf("crypto: read nonce: %w", err)
	}
	ciphertext, err = Seal(key, nonce, plaintext, aad)
	if err != nil {
		return nil, nil, err
	}
	return nonce, ciphertext, nil
}

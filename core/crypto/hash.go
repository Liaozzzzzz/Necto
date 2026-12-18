// Package crypto holds the cryptographic primitives and domain-separated key
// derivations of necto/1 (docs/security.md).
//
// It intentionally exposes a small surface. Protocol packages call the named
// derivations instead of hand-building HKDF info strings or AEAD AADs.
package crypto

import "lukechampine.com/blake3"

const (
	// KeySize is the length of all symmetric protocol keys.
	KeySize = 32
	// HashSize is the BLAKE3 output length used by identifiers and transcripts.
	HashSize = 32
)

// Hash returns BLAKE3 over the concatenation of parts. Prefixes such as
// "necto/1/..." are written by the caller; this helper does not add a domain.
func Hash(parts ...[]byte) [HashSize]byte {
	h := blake3.New(HashSize, nil)
	for _, p := range parts {
		_, _ = h.Write(p)
	}
	var out [HashSize]byte
	copy(out[:], h.Sum(nil))
	return out
}

// Wipe clears sensitive bytes in place. Callers should wipe derived keys and
// temporary plaintext buffers as soon as they are no longer needed. Go strings
// cannot be wiped; never convert key material to string.
func Wipe(b []byte) {
	clear(b)
}

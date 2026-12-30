package crypto

import (
	"crypto/ed25519"
	"errors"
	"fmt"
	"io"

	"golang.org/x/crypto/curve25519"
)

// GenerateEd25519 creates a fresh Ed25519 identity key pair from r.
func GenerateEd25519(r io.Reader) (ed25519.PublicKey, ed25519.PrivateKey, error) {
	if r == nil {
		return nil, nil, errors.New("crypto: nil random reader")
	}
	pub, priv, err := ed25519.GenerateKey(r)
	if err != nil {
		return nil, nil, fmt.Errorf("crypto: generate Ed25519 key: %w", err)
	}
	return pub, priv, nil
}

// SignEd25519 returns the raw 64-byte Ed25519 signature for message.
func SignEd25519(priv ed25519.PrivateKey, message []byte) ([]byte, error) {
	if len(priv) != ed25519.PrivateKeySize {
		return nil, fmt.Errorf("crypto: Ed25519 private key is %d bytes, want %d", len(priv), ed25519.PrivateKeySize)
	}
	return ed25519.Sign(priv, message), nil
}

// VerifyEd25519 reports whether sig is a valid signature of message under pub.
// It never panics on malformed key or signature lengths.
func VerifyEd25519(pub ed25519.PublicKey, message, sig []byte) bool {
	if len(pub) != ed25519.PublicKeySize || len(sig) != ed25519.SignatureSize {
		return false
	}
	return ed25519.Verify(pub, message, sig)
}

// GenerateX25519 creates an independent X25519 key pair. The private key is
// 32 random bytes (clamping happens inside X25519, not at generation time).
func GenerateX25519(r io.Reader) (priv, pub []byte, err error) {
	if r == nil {
		return nil, nil, errors.New("crypto: nil random reader")
	}
	priv = make([]byte, 32)
	if _, err := io.ReadFull(r, priv); err != nil {
		return nil, nil, fmt.Errorf("crypto: read X25519 private key: %w", err)
	}
	pub, err = X25519PublicFromPrivate(priv)
	if err != nil {
		Wipe(priv)
		return nil, nil, err
	}
	return priv, pub, nil
}

// X25519PublicFromPrivate derives the curve public key for a raw private key.
func X25519PublicFromPrivate(priv []byte) ([]byte, error) {
	if len(priv) != 32 {
		return nil, fmt.Errorf("crypto: X25519 private key is %d bytes, want 32", len(priv))
	}
	pub, err := curve25519.X25519(priv, curve25519.Basepoint)
	if err != nil {
		return nil, fmt.Errorf("crypto: derive X25519 public key: %w", err)
	}
	return pub, nil
}

// X25519 computes the shared secret, rejecting low-order public keys.
func X25519(priv, peerPub []byte) ([]byte, error) {
	if len(priv) != 32 {
		return nil, fmt.Errorf("crypto: X25519 private key is %d bytes, want 32", len(priv))
	}
	if len(peerPub) != 32 {
		return nil, fmt.Errorf("crypto: X25519 public key is %d bytes, want 32", len(peerPub))
	}
	shared, err := curve25519.X25519(priv, peerPub)
	if err != nil {
		return nil, fmt.Errorf("crypto: X25519: %w", err)
	}
	return shared, nil
}

// Fingerprint returns the first 8 bytes of BLAKE3(public key). It is the value
// printed as `fp=...` in pairing QR codes and mDNS TXT records.
func Fingerprint(pub []byte) []byte {
	sum := Hash(pub)
	return append([]byte(nil), sum[:8]...)
}

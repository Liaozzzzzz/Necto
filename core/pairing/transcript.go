package pairing

import (
	"bytes"
	"crypto/ed25519"
	"errors"
	"fmt"
	"io"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
)

// TranscriptInput contains every value that goes into the pairing transcript:
//
//	BLAKE3("necto/1/pair" ‖ group_id ‖ C.device_id ‖ C.id_pub ‖ C.x_pub ‖
//	       T.device_id ‖ T.id_pub ‖ T.x_pub ‖ nonce_c ‖ nonce_s ‖ join_token_hash)
type TranscriptInput struct {
	GroupID        []byte
	CDeviceID     []byte
	CIDPub        []byte
	CXPub         []byte
	TDeviceID     []byte
	TIDPub        []byte
	TXPub         []byte
	NonceC        []byte
	NonceS        []byte
	JoinTokenHash []byte
}

// Validate checks field lengths and that both device_ids derive from the
// corresponding Ed25519 public keys.
func (in TranscriptInput) Validate() error {
	checks := []struct {
		name string
		b    []byte
		n    int
	}{
		{"group_id", in.GroupID, ids.GroupIDSize},
		{"C.device_id", in.CDeviceID, ids.DeviceIDSize},
		{"C.id_pub", in.CIDPub, 32},
		{"C.x_pub", in.CXPub, 32},
		{"T.device_id", in.TDeviceID, ids.DeviceIDSize},
		{"T.id_pub", in.TIDPub, 32},
		{"T.x_pub", in.TXPub, 32},
		{"nonce_c", in.NonceC, 32},
		{"nonce_s", in.NonceS, 32},
		{"join_token_hash", in.JoinTokenHash, 32},
	}
	for _, c := range checks {
		if len(c.b) != c.n {
			return fmt.Errorf("%w: %s is %d bytes, want %d", ErrBadPairing, c.name, len(c.b), c.n)
		}
	}
	derivedC, _ := ids.DeviceID(in.CIDPub)
	if !bytes.Equal(derivedC, in.CDeviceID) {
		return fmt.Errorf("%w: C.device_id does not derive from C.id_pub", ErrBadPairing)
	}
	derivedT, _ := ids.DeviceID(in.TIDPub)
	if !bytes.Equal(derivedT, in.TDeviceID) {
		return fmt.Errorf("%w: T.device_id does not derive from T.id_pub", ErrBadPairing)
	}
	return nil
}

// JoinTokenHash is BLAKE3(join_token). The inviter stores only this hash; the
// raw token is shown once in the QR code and never persisted.
func JoinTokenHash(token []byte) [32]byte { return crypto.Hash(token) }

// NewJoinToken reads a 256-bit token from r.
func NewJoinToken(r io.Reader) ([]byte, error) {
	if r == nil {
		return nil, fmt.Errorf("%w: nil random reader", ErrBadPairing)
	}
	token := make([]byte, 32)
	if _, err := io.ReadFull(r, token); err != nil {
		return nil, fmt.Errorf("%w: read join token: %v", ErrBadPairing, err)
	}
	return token, nil
}

// Transcript hashes all pairing values in the documented order.
func Transcript(in TranscriptInput) ([32]byte, error) {
	var zero [32]byte
	if err := in.Validate(); err != nil {
		return zero, err
	}
	return crypto.Hash(
		[]byte("necto/1/pair"),
		in.GroupID,
		in.CDeviceID,
		in.CIDPub,
		in.CXPub,
		in.TDeviceID,
		in.TIDPub,
		in.TXPub,
		in.NonceC,
		in.NonceS,
		in.JoinTokenHash,
	), nil
}

// SAS renders the pairing transcript as the six-digit short authentication
// string: BLAKE3("necto/1/sas" ‖ transcript)[:4] BE % 1_000_000.
func SAS(transcript [32]byte) string { return crypto.SAS(transcript[:]) }

// Confirm signs the transcript with the device's Ed25519 identity key.
func Confirm(priv ed25519.PrivateKey, transcript [32]byte) ([]byte, error) {
	if len(priv) != ed25519.PrivateKeySize {
		return nil, errors.New("pairing: bad Ed25519 private key")
	}
	sig, err := crypto.SignEd25519(priv, transcript[:])
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	return sig, nil
}

// VerifyConfirm checks an Ed25519 signature over the transcript.
func VerifyConfirm(pub ed25519.PublicKey, transcript [32]byte, sig []byte) bool {
	return crypto.VerifyEd25519(pub, transcript[:], sig)
}

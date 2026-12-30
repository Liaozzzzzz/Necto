// Package identity owns the long-term device identity: one Ed25519 signing
// key, one independent X25519 key agreement key, and the derived DeviceId
// (docs/security.md §1.1).
package identity

import (
	"bytes"
	"crypto/ed25519"
	"errors"
	"fmt"
	"io"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
)

// ErrBadIdentity means an identity has inconsistent lengths, keys, or id.
var ErrBadIdentity = errors.New("identity: invalid device identity")

// Identity is the full local device identity. The private key fields are
// secrets; never log them and call Wipe when discarding the identity.
type Identity struct {
	DeviceID       []byte
	Ed25519Private ed25519.PrivateKey
	Ed25519Public  ed25519.PublicKey
	X25519Private  []byte
	X25519Public   []byte
}

// PublicIdentity is the part safe to publish to peers.
type PublicIdentity struct {
	DeviceID      []byte
	Ed25519Public ed25519.PublicKey
	X25519Public  []byte
}

// Generate creates a new identity from r. It consumes 32 bytes for the
// Ed25519 seed followed by 32 independent bytes for the X25519 private key;
// the X25519 key is never derived from the Ed25519 seed. Production callers
// pass crypto/rand.Reader.
func Generate(r io.Reader) (*Identity, error) {
	if r == nil {
		return nil, fmt.Errorf("%w: nil random reader", ErrBadIdentity)
	}
	edPub, edPriv, err := crypto.GenerateEd25519(r)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadIdentity, err)
	}
	xPriv, xPub, err := crypto.GenerateX25519(r)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadIdentity, err)
	}
	deviceID, err := ids.DeviceID(edPub)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadIdentity, err)
	}
	return &Identity{
		DeviceID:       deviceID,
		Ed25519Private: edPriv,
		Ed25519Public:  edPub,
		X25519Private:  xPriv,
		X25519Public:   xPub,
	}, nil
}

// FromSecrets reconstructs an identity from the two independent private
// secrets persisted by the keystore: the 32-byte Ed25519 seed and the 32-byte
// X25519 private key. The public keys and device_id are derived and checked,
// so corrupted/mismatched records are rejected instead of silently reused.
func FromSecrets(ed25519Seed, x25519Private []byte) (*Identity, error) {
	if len(ed25519Seed) != ed25519.SeedSize {
		return nil, fmt.Errorf("%w: Ed25519 seed is %d bytes", ErrBadIdentity, len(ed25519Seed))
	}
	if len(x25519Private) != 32 {
		return nil, fmt.Errorf("%w: X25519 private key is %d bytes", ErrBadIdentity, len(x25519Private))
	}
	edPriv := ed25519.NewKeyFromSeed(ed25519Seed)
	edPub := edPriv.Public().(ed25519.PublicKey)
	deviceID, err := ids.DeviceID(edPub)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadIdentity, err)
	}
	xPub, err := crypto.X25519PublicFromPrivate(x25519Private)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadIdentity, err)
	}
	id := &Identity{
		DeviceID:       deviceID,
		Ed25519Private: edPriv,
		Ed25519Public:  edPub,
		X25519Private:  append([]byte(nil), x25519Private...),
		X25519Public:   xPub,
	}
	if err := id.Validate(); err != nil {
		return nil, err
	}
	return id, nil
}

// Validate verifies lengths, that the device_id derives from the Ed25519 key,
// and that the X25519 public key derives from its private key.
func (id *Identity) Validate() error {
	if id == nil {
		return fmt.Errorf("%w: nil identity", ErrBadIdentity)
	}
	if len(id.DeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: device_id is %d bytes", ErrBadIdentity, len(id.DeviceID))
	}
	if len(id.Ed25519Public) != ed25519.PublicKeySize || len(id.Ed25519Private) != ed25519.PrivateKeySize {
		return fmt.Errorf("%w: bad Ed25519 key lengths", ErrBadIdentity)
	}
	if len(id.X25519Private) != 32 || len(id.X25519Public) != 32 {
		return fmt.Errorf("%w: bad X25519 key lengths", ErrBadIdentity)
	}
	derived, err := ids.DeviceID(id.Ed25519Public)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrBadIdentity, err)
	}
	if !bytes.Equal(derived, id.DeviceID) {
		return fmt.Errorf("%w: device_id does not match Ed25519 public key", ErrBadIdentity)
	}
	derivedPriv := ed25519.NewKeyFromSeed(id.Ed25519Private.Seed())
	if !bytes.Equal(derivedPriv, id.Ed25519Private) ||
		!bytes.Equal(derivedPriv.Public().(ed25519.PublicKey), id.Ed25519Public) {
		return fmt.Errorf("%w: Ed25519 public key does not match private key", ErrBadIdentity)
	}
	xPub, err := crypto.X25519PublicFromPrivate(id.X25519Private)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrBadIdentity, err)
	}
	if !bytes.Equal(xPub, id.X25519Public) {
		return fmt.Errorf("%w: X25519 public key does not match private key", ErrBadIdentity)
	}
	return nil
}

// Public returns a copy of the publishable fields.
func (id *Identity) Public() PublicIdentity {
	return PublicIdentity{
		DeviceID:      append([]byte(nil), id.DeviceID...),
		Ed25519Public: append(ed25519.PublicKey(nil), id.Ed25519Public...),
		X25519Public:  append([]byte(nil), id.X25519Public...),
	}
}

// Validate checks a PublicIdentity's key lengths and device_id derivation.
func (p PublicIdentity) Validate() error {
	if len(p.DeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: device_id is %d bytes", ErrBadIdentity, len(p.DeviceID))
	}
	if len(p.Ed25519Public) != ed25519.PublicKeySize {
		return fmt.Errorf("%w: Ed25519 public key is %d bytes", ErrBadIdentity, len(p.Ed25519Public))
	}
	if len(p.X25519Public) != 32 {
		return fmt.Errorf("%w: X25519 public key is %d bytes", ErrBadIdentity, len(p.X25519Public))
	}
	derived, err := ids.DeviceID(p.Ed25519Public)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrBadIdentity, err)
	}
	if !bytes.Equal(derived, p.DeviceID) {
		return fmt.Errorf("%w: device_id does not match Ed25519 public key", ErrBadIdentity)
	}
	return nil
}

// Sign signs message with the device's Ed25519 key.
func (id *Identity) Sign(message []byte) ([]byte, error) {
	if len(id.Ed25519Private) != ed25519.PrivateKeySize {
		return nil, fmt.Errorf("%w: bad Ed25519 private key", ErrBadIdentity)
	}
	return crypto.SignEd25519(id.Ed25519Private, message)
}

// SharedSecret computes X25519(id_x_priv, peerXPub).
func (id *Identity) SharedSecret(peerXPub []byte) ([]byte, error) {
	return crypto.X25519(id.X25519Private, peerXPub)
}

// Fingerprint returns the eight-byte visual fingerprint of the Ed25519 key.
func (id *Identity) Fingerprint() []byte { return crypto.Fingerprint(id.Ed25519Public) }

// Wipe zeroes the private key bytes in place.
func (id *Identity) Wipe() {
	if id == nil {
		return
	}
	crypto.Wipe(id.Ed25519Private)
	crypto.Wipe(id.X25519Private)
}

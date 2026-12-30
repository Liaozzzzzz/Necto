// Package keygrant implements the sealed group-key distribution message from
// docs/protocol.md §7.9. A KeyGrant is not wrapped in a content-layer
// Envelope; it travels in a SEALED Message(kind=KeyGrant) and is addressed to
// exactly one recipient.
package keygrant

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
)

// ErrBadGrant means a KeyGrant field, key material, or wrapping input is
// malformed.
var ErrBadGrant = errors.New("keygrant: invalid key grant")

// AADLength is len(group_id) + epoch(u32 BE) + grant_to + kem.
const AADLength = ids.GroupIDSize + 4 + ids.DeviceIDSize + 32

// KeyEntry is one epoch/key pair inside key_material.
type KeyEntry struct {
	Epoch uint32
	Key   []byte // 32 bytes
}

// Grant is the SEALED(kind=KeyGrant).payload body (protocol.md §7.9).
type Grant struct {
	Epoch      uint32
	GroupID     []byte
	GrantTo    []byte
	KEM        []byte // sender ephemeral X25519 public key
	Nonce      []byte
	CT         []byte
	KeyEpochs  []uint32
	IssuedAtMs int64
}

// EncodeKeyMaterial encodes the CBOR array of {1: epoch, 2: key} maps:
//
//	key_material = CBOR([ {1: epoch u32, 2: key bstr(32)}, ... ])
func EncodeKeyMaterial(entries []KeyEntry) ([]byte, error) {
	if err := validateEntries(entries); err != nil {
		return nil, err
	}
	arr := make([]any, len(entries))
	for i, e := range entries {
		arr[i] = map[uint8]any{1: e.Epoch, 2: e.Key}
	}
	b, err := codec.Encode(arr)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	return b, nil
}

func validateEntries(entries []KeyEntry) error {
	if len(entries) == 0 {
		return fmt.Errorf("%w: empty key material", ErrBadGrant)
	}
	seen := make(map[uint32]bool, len(entries))
	for i, e := range entries {
		if len(e.Key) != crypto.KeySize {
			return fmt.Errorf("%w: entry %d key is %d bytes", ErrBadGrant, i, len(e.Key))
		}
		if seen[e.Epoch] {
			return fmt.Errorf("%w: duplicate epoch %d", ErrBadGrant, e.Epoch)
		}
		seen[e.Epoch] = true
	}
	return nil
}

// DecodeKeyMaterial parses a canonical key_material array.
func DecodeKeyMaterial(data []byte) ([]KeyEntry, error) {
	v, err := codec.Decode(data)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	arr, err := codec.AsArray(v)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if len(arr) == 0 {
		return nil, fmt.Errorf("%w: empty key material", ErrBadGrant)
	}
	entries := make([]KeyEntry, len(arr))
	for i, raw := range arr {
		m, err := codec.AsMap(raw)
		if err != nil {
			return nil, fmt.Errorf("%w: entry %d: %v", ErrBadGrant, i, err)
		}
		epoch, err := codec.GetUint32(m, 1)
		if err != nil {
			return nil, fmt.Errorf("%w: entry %d: %v", ErrBadGrant, i, err)
		}
		key, err := codec.GetBytes(m, 2)
		if err != nil {
			return nil, fmt.Errorf("%w: entry %d: %v", ErrBadGrant, i, err)
		}
		entries[i] = KeyEntry{Epoch: epoch, Key: key}
	}
	if err := validateEntries(entries); err != nil {
		return nil, err
	}
	return entries, nil
}

// AAD builds the KeyGrant AEAD additional data:
//
//	group_id ‖ epoch(u32 BE) ‖ grant_to ‖ kem
//
// The earlier duplicated "recipient.device_id" in protocol.md §7.9 is the
// same value as grant_to; v0.7 keeps it once (matching security.md §2.1).
func AAD(groupID []byte, epoch uint32, grantTo, kem []byte) ([]byte, error) {
	if len(groupID) != ids.GroupIDSize {
		return nil, fmt.Errorf("%w: group_id is %d bytes", ErrBadGrant, len(groupID))
	}
	if len(grantTo) != ids.DeviceIDSize {
		return nil, fmt.Errorf("%w: grant_to is %d bytes", ErrBadGrant, len(grantTo))
	}
	if len(kem) != 32 {
		return nil, fmt.Errorf("%w: kem is %d bytes", ErrBadGrant, len(kem))
	}
	out := make([]byte, AADLength)
	copy(out[0:16], groupID)
	binary.BigEndian.PutUint32(out[16:20], epoch)
	copy(out[20:36], grantTo)
	copy(out[36:68], kem)
	return out, nil
}

// Validate checks field lengths and the epoch set.
func (g Grant) Validate() error {
	if len(g.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("%w: group_id is %d bytes", ErrBadGrant, len(g.GroupID))
	}
	if len(g.GrantTo) != ids.DeviceIDSize {
		return fmt.Errorf("%w: grant_to is %d bytes", ErrBadGrant, len(g.GrantTo))
	}
	if len(g.KEM) != 32 {
		return fmt.Errorf("%w: kem is %d bytes", ErrBadGrant, len(g.KEM))
	}
	if len(g.Nonce) != crypto.NonceSize {
		return fmt.Errorf("%w: nonce is %d bytes", ErrBadGrant, len(g.Nonce))
	}
	if len(g.CT) < crypto.TagSize {
		return fmt.Errorf("%w: ct is too short", ErrBadGrant)
	}
	if len(g.KeyEpochs) == 0 {
		return fmt.Errorf("%w: key_epochs is empty", ErrBadGrant)
	}
	seen := make(map[uint32]bool, len(g.KeyEpochs))
	for _, e := range g.KeyEpochs {
		if seen[e] {
			return fmt.Errorf("%w: duplicate key_epoch %d", ErrBadGrant, e)
		}
		seen[e] = true
	}
	if !seen[g.Epoch] {
		return fmt.Errorf("%w: key_epochs does not include epoch %d", ErrBadGrant, g.Epoch)
	}
	return nil
}

// Encode returns canonical CBOR for the KeyGrant body.
func (g Grant) Encode() ([]byte, error) {
	if err := g.Validate(); err != nil {
		return nil, err
	}
	epochs := make([]any, len(g.KeyEpochs))
	for i, e := range g.KeyEpochs {
		epochs[i] = e
	}
	b, err := codec.Encode(map[uint8]any{
		1: g.Epoch,
		2: g.GroupID,
		3: g.GrantTo,
		4: g.KEM,
		5: g.Nonce,
		6: g.CT,
		7: epochs,
		8: g.IssuedAtMs,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	return b, nil
}

// Decode parses a canonical KeyGrant body.
func Decode(data []byte) (Grant, error) {
	var g Grant
	v, err := codec.Decode(data)
	if err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if g.Epoch, err = codec.GetUint32(m, 1); err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if g.GroupID, err = codec.GetBytes(m, 2); err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if g.GrantTo, err = codec.GetBytes(m, 3); err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if g.KEM, err = codec.GetBytes(m, 4); err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if g.Nonce, err = codec.GetBytes(m, 5); err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if g.CT, err = codec.GetBytes(m, 6); err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	arr, err := codec.GetArray(m, 7)
	if err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	g.KeyEpochs = make([]uint32, len(arr))
	for i, raw := range arr {
		e, err := codec.AsUint32(raw)
		if err != nil {
			return g, fmt.Errorf("%w: key_epochs[%d]: %v", ErrBadGrant, i, err)
		}
		g.KeyEpochs[i] = e
	}
	if g.IssuedAtMs, err = codec.GetInt(m, 8); err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if err := g.Validate(); err != nil {
		return g, err
	}
	return g, nil
}

// Seal creates a KeyGrant addressed to recipientDeviceID. It draws a fresh
// ephemeral X25519 private key (32 bytes) and then a 24-byte AEAD nonce from
// r. Production callers pass crypto/rand.Reader.
func Seal(r io.Reader, groupID, recipientDeviceID, recipientXPub []byte, epoch uint32, entries []KeyEntry, issuedAtMs int64) (Grant, error) {
	var g Grant
	if r == nil {
		return g, fmt.Errorf("%w: nil random reader", ErrBadGrant)
	}
	if len(recipientDeviceID) != ids.DeviceIDSize {
		return g, fmt.Errorf("%w: recipient device_id is %d bytes", ErrBadGrant, len(recipientDeviceID))
	}
	if len(recipientXPub) != 32 {
		return g, fmt.Errorf("%w: recipient x_pub is %d bytes", ErrBadGrant, len(recipientXPub))
	}
	if err := validateEntries(entries); err != nil {
		return g, err
	}
	// require the top-level epoch to be one of the entries
	foundEpoch := false
	for _, e := range entries {
		if e.Epoch == epoch {
			foundEpoch = true
			break
		}
	}
	if !foundEpoch {
		return g, fmt.Errorf("%w: entries do not include epoch %d", ErrBadGrant, epoch)
	}
	ephPriv, ephPub, err := crypto.GenerateX25519(r)
	if err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	defer crypto.Wipe(ephPriv)
	shared, err := crypto.X25519(ephPriv, recipientXPub)
	if err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	defer crypto.Wipe(shared)
	kWrap, err := crypto.DeriveWrapKey(shared, groupID, epoch, recipientDeviceID)
	if err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	defer crypto.Wipe(kWrap)
	nonce := make([]byte, crypto.NonceSize)
	if _, err := io.ReadFull(r, nonce); err != nil {
		return g, fmt.Errorf("%w: read nonce: %v", ErrBadGrant, err)
	}
	material, err := EncodeKeyMaterial(entries)
	if err != nil {
		return g, err
	}
	aad, err := AAD(groupID, epoch, recipientDeviceID, ephPub)
	if err != nil {
		return g, err
	}
	ct, err := crypto.Seal(kWrap, nonce, material, aad)
	if err != nil {
		return g, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	epochs := make([]uint32, len(entries))
	for i, e := range entries {
		epochs[i] = e.Epoch
	}
	g = Grant{
		Epoch: epoch, GroupID: append([]byte(nil), groupID...),
		GrantTo: append([]byte(nil), recipientDeviceID...), KEM: ephPub,
		Nonce: nonce, CT: ct, KeyEpochs: epochs, IssuedAtMs: issuedAtMs,
	}
	if err := g.Validate(); err != nil {
		return Grant{}, err
	}
	return g, nil
}

// Open unwraps the key material with the recipient's static X25519 private key.
// It returns entries only after AEAD authentication succeeds and the carried
// epoch set matches key_epochs.
func (g Grant) Open(recipientXPriv []byte) ([]KeyEntry, error) {
	if err := g.Validate(); err != nil {
		return nil, err
	}
	shared, err := crypto.X25519(recipientXPriv, g.KEM)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	defer crypto.Wipe(shared)
	kWrap, err := crypto.DeriveWrapKey(shared, g.GroupID, g.Epoch, g.GrantTo)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	defer crypto.Wipe(kWrap)
	aad, err := AAD(g.GroupID, g.Epoch, g.GrantTo, g.KEM)
	if err != nil {
		return nil, err
	}
	material, err := crypto.Open(kWrap, g.Nonce, g.CT, aad)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrBadGrant, err)
	}
	entries, err := DecodeKeyMaterial(material)
	if err != nil {
		return nil, err
	}
	if len(entries) != len(g.KeyEpochs) {
		return nil, fmt.Errorf("%w: key_epochs has %d entries, key material has %d", ErrBadGrant, len(g.KeyEpochs), len(entries))
	}
	listed := make(map[uint32]bool, len(g.KeyEpochs))
	for _, e := range g.KeyEpochs {
		listed[e] = true
	}
	for _, e := range entries {
		if !listed[e.Epoch] {
			return nil, fmt.Errorf("%w: epoch %d not listed in key_epochs", ErrBadGrant, e.Epoch)
		}
	}
	return entries, nil
}

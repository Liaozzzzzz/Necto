package pairing

import (
	"encoding/binary"
	"fmt"
	"io"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keygrant"
)

// PairWrap is the decoded PairAccept.wrap_C value. The bytes placed in
// PairAccept field 5 are the canonical CBOR encoding of this map.
//
// Field numbers:
//
//	1: epoch (u32)
//	2: nonce (bstr24)
//	3: ct (bytes, XChaCha20-Poly1305 of key_material)
//	4: key_epochs (array<u32>)
//	5: issued_at_ms (i64)
type PairWrap struct {
	Epoch      uint32
	Nonce      []byte
	CT         []byte
	KeyEpochs  []uint32
	IssuedAtMs int64
}

// WrapAADLength is len(group_id) + epoch(u32 BE) + C.device_id + T.device_id.
const WrapAADLength = ids.GroupIDSize + 4 + ids.DeviceIDSize + ids.DeviceIDSize

// WrapAAD returns the AAD used by wrap_C:
//
//	group_id ‖ epoch(u32 BE) ‖ C.device_id ‖ T.device_id
func WrapAAD(groupID []byte, epoch uint32, cDeviceID, tDeviceID []byte) ([]byte, error) {
	if len(groupID) != ids.GroupIDSize {
		return nil, fmt.Errorf("%w: group_id is %d bytes", ErrBadPairing, len(groupID))
	}
	if len(cDeviceID) != ids.DeviceIDSize || len(tDeviceID) != ids.DeviceIDSize {
		return nil, fmt.Errorf("%w: device ids must be %d bytes", ErrBadPairing, ids.DeviceIDSize)
	}
	out := make([]byte, WrapAADLength)
	copy(out[0:16], groupID)
	binary.BigEndian.PutUint32(out[16:20], epoch)
	copy(out[20:36], cDeviceID)
	copy(out[36:52], tDeviceID)
	return out, nil
}

// Validate checks field lengths and the epoch set.
func (w PairWrap) Validate() error {
	if len(w.Nonce) != crypto.NonceSize {
		return fmt.Errorf("%w: wrap nonce is %d bytes", ErrBadPairing, len(w.Nonce))
	}
	if len(w.CT) < crypto.TagSize {
		return fmt.Errorf("%w: wrap ct is too short", ErrBadPairing)
	}
	if len(w.KeyEpochs) == 0 {
		return fmt.Errorf("%w: wrap key_epochs is empty", ErrBadPairing)
	}
	seen := make(map[uint32]bool, len(w.KeyEpochs))
	for _, e := range w.KeyEpochs {
		if seen[e] {
			return fmt.Errorf("%w: duplicate wrap key_epoch %d", ErrBadPairing, e)
		}
		seen[e] = true
	}
	if !seen[w.Epoch] {
		return fmt.Errorf("%w: wrap key_epochs does not include epoch %d", ErrBadPairing, w.Epoch)
	}
	return nil
}

// Encode returns the canonical CBOR for wrap_C.
func (w PairWrap) Encode() ([]byte, error) {
	if err := w.Validate(); err != nil {
		return nil, err
	}
	epochs := make([]any, len(w.KeyEpochs))
	for i, e := range w.KeyEpochs {
		epochs[i] = e
	}
	b, err := codec.Encode(map[uint8]any{
		1: w.Epoch,
		2: w.Nonce,
		3: w.CT,
		4: epochs,
		5: w.IssuedAtMs,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	return b, nil
}

// DecodePairWrap parses the canonical CBOR bytes found in PairAccept.wrap_C.
func DecodePairWrap(data []byte) (PairWrap, error) {
	var w PairWrap
	v, err := codec.Decode(data)
	if err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	if w.Epoch, err = codec.GetUint32(m, 1); err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	if w.Nonce, err = codec.GetBytes(m, 2); err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	if w.CT, err = codec.GetBytes(m, 3); err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	arr, err := codec.GetArray(m, 4)
	if err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	w.KeyEpochs = make([]uint32, len(arr))
	for i, raw := range arr {
		e, err := codec.AsUint32(raw)
		if err != nil {
			return w, fmt.Errorf("%w: key_epochs[%d]: %v", ErrBadPairing, i, err)
		}
		w.KeyEpochs[i] = e
	}
	if w.IssuedAtMs, err = codec.GetInt(m, 5); err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	if err := w.Validate(); err != nil {
		return w, err
	}
	return w, nil
}

// SealWrap creates wrap_C from T's static X25519 private key and C's X25519
// public key. r supplies the 24-byte AEAD nonce.
func SealWrap(r io.Reader, groupID, cDeviceID, tDeviceID, cXPub, tXPriv []byte, epoch uint32, entries []keygrant.KeyEntry, issuedAtMs int64) (PairWrap, error) {
	var w PairWrap
	if r == nil {
		return w, fmt.Errorf("%w: nil random reader", ErrBadPairing)
	}
	if len(cDeviceID) != ids.DeviceIDSize || len(tDeviceID) != ids.DeviceIDSize {
		return w, fmt.Errorf("%w: device ids must be %d bytes", ErrBadPairing, ids.DeviceIDSize)
	}
	if len(cXPub) != 32 || len(tXPriv) != 32 {
		return w, fmt.Errorf("%w: X25519 keys must be 32 bytes", ErrBadPairing)
	}
	foundEpoch := false
	for _, e := range entries {
		if e.Epoch == epoch {
			foundEpoch = true
			break
		}
	}
	if !foundEpoch {
		return w, fmt.Errorf("%w: entries do not include epoch %d", ErrBadPairing, epoch)
	}
	material, err := keygrant.EncodeKeyMaterial(entries)
	if err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	shared, err := crypto.X25519(tXPriv, cXPub)
	if err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	defer crypto.Wipe(shared)
	kWrap, err := crypto.DeriveWrapKey(shared, groupID, epoch, cDeviceID)
	if err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	defer crypto.Wipe(kWrap)
	aad, err := WrapAAD(groupID, epoch, cDeviceID, tDeviceID)
	if err != nil {
		return w, err
	}
	nonce := make([]byte, crypto.NonceSize)
	if _, err := io.ReadFull(r, nonce); err != nil {
		return w, fmt.Errorf("%w: read wrap nonce: %v", ErrBadPairing, err)
	}
	ct, err := crypto.Seal(kWrap, nonce, material, aad)
	if err != nil {
		return w, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	epochs := make([]uint32, len(entries))
	for i, e := range entries {
		epochs[i] = e.Epoch
	}
	w = PairWrap{Epoch: epoch, Nonce: nonce, CT: ct, KeyEpochs: epochs, IssuedAtMs: issuedAtMs}
	if err := w.Validate(); err != nil {
		return PairWrap{}, err
	}
	return w, nil
}

// Open unwraps wrap_C using C's static X25519 private key and T's X25519 public
// key, then returns the carried key entries.
func (w PairWrap) Open(groupID, cDeviceID, tDeviceID, cXPriv, tXPub []byte) ([]keygrant.KeyEntry, error) {
	if err := w.Validate(); err != nil {
		return nil, err
	}
	if len(cXPriv) != 32 || len(tXPub) != 32 {
		return nil, fmt.Errorf("%w: X25519 keys must be 32 bytes", ErrBadPairing)
	}
	shared, err := crypto.X25519(cXPriv, tXPub)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	defer crypto.Wipe(shared)
	kWrap, err := crypto.DeriveWrapKey(shared, groupID, w.Epoch, cDeviceID)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	defer crypto.Wipe(kWrap)
	aad, err := WrapAAD(groupID, w.Epoch, cDeviceID, tDeviceID)
	if err != nil {
		return nil, err
	}
	material, err := crypto.Open(kWrap, w.Nonce, w.CT, aad)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrBadPairing, err)
	}
	entries, err := keygrant.DecodeKeyMaterial(material)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	if len(entries) != len(w.KeyEpochs) {
		return nil, fmt.Errorf("%w: key_epochs has %d entries, key material has %d", ErrBadPairing, len(w.KeyEpochs), len(entries))
	}
	listed := make(map[uint32]bool, len(w.KeyEpochs))
	for _, e := range w.KeyEpochs {
		listed[e] = true
	}
	for _, e := range entries {
		if !listed[e.Epoch] {
			return nil, fmt.Errorf("%w: epoch %d not listed in key_epochs", ErrBadPairing, e.Epoch)
		}
	}
	return entries, nil
}

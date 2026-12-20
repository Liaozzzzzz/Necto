// Package pairing implements the necto/1 pairing transcripts and the three
// plaintext pairing message bodies (PairHello / PairAccept / PairConfirm)
// described in docs/protocol.md §4.6 and docs/security.md §4.
package pairing

import (
	"bytes"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/ids"
)

var (
	// ErrBadPairing means a pairing message or transcript input is invalid.
	ErrBadPairing = errors.New("pairing: invalid pairing data")
)

// PairHello is C's first pairing message.
type PairHello struct {
	JoinToken []byte // 256-bit join token
	DeviceID  []byte // C.device_id
	IDPub     []byte // C Ed25519 public key
	XPub      []byte // C X25519 public key
	Nonce     []byte // 32-byte C nonce
	// Optional display metadata (fields 6/7). Older peers omit them; they are
	// advisory labels and are not covered by the pairing transcript.
	Name     string
	Platform uint8
}

// PairAccept is T's response. WrapC is the canonical CBOR bytes of the
// PairWrap map (decode it with DecodePairWrap).
type PairAccept struct {
	IDPub   []byte // T Ed25519 public key
	XPub    []byte // T X25519 public key
	Nonce   []byte // 32-byte T nonce
	Confirm []byte // Ed25519(T, transcript) 64 bytes
	WrapC   []byte // wrap_C bytes
	// Optional display metadata (fields 6/7), same semantics as PairHello.
	Name     string
	Platform uint8
}

// PairConfirm is C's final confirmation.
type PairConfirm struct {
	Confirm []byte // Ed25519(C, transcript) 64 bytes
	Ack     bool
}

// Validate checks PairHello field lengths and that device_id derives from the
// included Ed25519 public key.
func (p PairHello) Validate() error {
	if len(p.JoinToken) != 32 {
		return fmt.Errorf("%w: join_token is %d bytes, want 32", ErrBadPairing, len(p.JoinToken))
	}
	if len(p.DeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: device_id is %d bytes, want %d", ErrBadPairing, len(p.DeviceID), ids.DeviceIDSize)
	}
	if len(p.IDPub) != 32 {
		return fmt.Errorf("%w: id_pub is %d bytes, want 32", ErrBadPairing, len(p.IDPub))
	}
	if len(p.XPub) != 32 {
		return fmt.Errorf("%w: x_pub is %d bytes, want 32", ErrBadPairing, len(p.XPub))
	}
	if len(p.Nonce) != 32 {
		return fmt.Errorf("%w: nonce is %d bytes, want 32", ErrBadPairing, len(p.Nonce))
	}
	want, err := ids.DeviceID(p.IDPub)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	if !bytes.Equal(want, p.DeviceID) {
		return fmt.Errorf("%w: device_id does not derive from id_pub", ErrBadPairing)
	}
	return nil
}

// Validate checks PairAccept field lengths.
func (p PairAccept) Validate() error {
	if len(p.IDPub) != 32 {
		return fmt.Errorf("%w: id_pub is %d bytes, want 32", ErrBadPairing, len(p.IDPub))
	}
	if len(p.XPub) != 32 {
		return fmt.Errorf("%w: x_pub is %d bytes, want 32", ErrBadPairing, len(p.XPub))
	}
	if len(p.Nonce) != 32 {
		return fmt.Errorf("%w: nonce is %d bytes, want 32", ErrBadPairing, len(p.Nonce))
	}
	if len(p.Confirm) != 64 {
		return fmt.Errorf("%w: confirm is %d bytes, want 64", ErrBadPairing, len(p.Confirm))
	}
	if len(p.WrapC) == 0 {
		return fmt.Errorf("%w: wrap_C is empty", ErrBadPairing)
	}
	return nil
}

// Validate checks PairConfirm field lengths. A false ack is not a valid
// completion message; it must be rejected by the caller as an abort.
func (p PairConfirm) Validate() error {
	if len(p.Confirm) != 64 {
		return fmt.Errorf("%w: confirm_C is %d bytes, want 64", ErrBadPairing, len(p.Confirm))
	}
	if !p.Ack {
		return fmt.Errorf("%w: ack is false", ErrBadPairing)
	}
	return nil
}

// EncodePairHello returns canonical CBOR for the PairHello body.
func EncodePairHello(p PairHello) ([]byte, error) {
	if err := p.Validate(); err != nil {
		return nil, err
	}
	fields := map[uint8]any{
		1: p.JoinToken,
		2: p.DeviceID,
		3: p.IDPub,
		4: p.XPub,
		5: p.Nonce,
	}
	if p.Name != "" {
		fields[6] = p.Name
	}
	if p.Platform != 0 || p.Name != "" {
		fields[7] = p.Platform
	}
	b, err := codec.Encode(fields)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	return b, nil
}

// DecodePairHello parses a canonical PairHello body.
func DecodePairHello(data []byte) (PairHello, error) {
	var p PairHello
	m, err := decodeMap(data)
	if err != nil {
		return p, err
	}
	if p.JoinToken, err = codec.GetBytes(m, 1); err != nil {
		return p, err
	}
	if p.DeviceID, err = codec.GetBytes(m, 2); err != nil {
		return p, err
	}
	if p.IDPub, err = codec.GetBytes(m, 3); err != nil {
		return p, err
	}
	if p.XPub, err = codec.GetBytes(m, 4); err != nil {
		return p, err
	}
	if p.Nonce, err = codec.GetBytes(m, 5); err != nil {
		return p, err
	}
	if v, ok := m[6]; ok && v != nil {
		if p.Name, err = codec.AsText(v); err != nil {
			return p, err
		}
	}
	if v, ok := m[7]; ok && v != nil {
		if p.Platform, err = codec.GetUint8(m, 7); err != nil {
			return p, err
		}
	}
	if err := p.Validate(); err != nil {
		return p, err
	}
	return p, nil
}

// EncodePairAccept returns canonical CBOR for the PairAccept body.
func EncodePairAccept(p PairAccept) ([]byte, error) {
	if err := p.Validate(); err != nil {
		return nil, err
	}
	fields := map[uint8]any{
		1: p.IDPub,
		2: p.XPub,
		3: p.Nonce,
		4: p.Confirm,
		5: p.WrapC,
	}
	if p.Name != "" {
		fields[6] = p.Name
	}
	if p.Platform != 0 || p.Name != "" {
		fields[7] = p.Platform
	}
	b, err := codec.Encode(fields)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	return b, nil
}

// DecodePairAccept parses a canonical PairAccept body.
func DecodePairAccept(data []byte) (PairAccept, error) {
	var p PairAccept
	m, err := decodeMap(data)
	if err != nil {
		return p, err
	}
	if p.IDPub, err = codec.GetBytes(m, 1); err != nil {
		return p, err
	}
	if p.XPub, err = codec.GetBytes(m, 2); err != nil {
		return p, err
	}
	if p.Nonce, err = codec.GetBytes(m, 3); err != nil {
		return p, err
	}
	if p.Confirm, err = codec.GetBytes(m, 4); err != nil {
		return p, err
	}
	if p.WrapC, err = codec.GetBytes(m, 5); err != nil {
		return p, err
	}
	if v, ok := m[6]; ok && v != nil {
		if p.Name, err = codec.AsText(v); err != nil {
			return p, err
		}
	}
	if v, ok := m[7]; ok && v != nil {
		if p.Platform, err = codec.GetUint8(m, 7); err != nil {
			return p, err
		}
	}
	if err := p.Validate(); err != nil {
		return p, err
	}
	return p, nil
}

// EncodePairConfirm returns canonical CBOR for the PairConfirm body.
func EncodePairConfirm(p PairConfirm) ([]byte, error) {
	if err := p.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{1: p.Confirm, 2: p.Ack})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	return b, nil
}

// DecodePairConfirm parses a canonical PairConfirm body.
func DecodePairConfirm(data []byte) (PairConfirm, error) {
	var p PairConfirm
	m, err := decodeMap(data)
	if err != nil {
		return p, err
	}
	if p.Confirm, err = codec.GetBytes(m, 1); err != nil {
		return p, err
	}
	if p.Ack, err = codec.GetBool(m, 2); err != nil {
		return p, err
	}
	if err := p.Validate(); err != nil {
		return p, err
	}
	return p, nil
}

func decodeMap(data []byte) (map[uint8]any, error) {
	v, err := codec.Decode(data)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	return m, nil
}

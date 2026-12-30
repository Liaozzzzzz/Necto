package keygrant

import (
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
)

// GrantIDDomain separates the derived 16-byte grant identifier from every
// other hash in the protocol.
const GrantIDDomain = "necto/1/keygrant-id"

// ID returns the 16-byte grant_id referenced by KeyAck:
//
//	BLAKE3("necto/1/keygrant-id" ‖ canonical KeyGrant body)[0..16]
func (g Grant) ID() ([]byte, error) {
	body, err := g.Encode()
	if err != nil {
		return nil, err
	}
	sum := crypto.Hash([]byte(GrantIDDomain), body)
	return append([]byte(nil), sum[:ids.MsgIDSize]...), nil
}

// KeyAck is the 0x0053 Control message body acknowledging one KeyGrant.
type KeyAck struct {
	Epoch   uint32
	GrantID []byte
}

// Validate checks the 16-byte grant id.
func (a KeyAck) Validate() error {
	if len(a.GrantID) != ids.MsgIDSize {
		return fmt.Errorf("%w: grant_id is %d bytes, want %d", ErrBadGrant, len(a.GrantID), ids.MsgIDSize)
	}
	return nil
}

// Encode returns canonical CBOR for KeyAck: {1: epoch, 2: grant_id}.
func (a KeyAck) Encode() ([]byte, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{1: a.Epoch, 2: a.GrantID})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	return b, nil
}

// DecodeKeyAck parses a canonical KeyAck body.
func DecodeKeyAck(data []byte) (KeyAck, error) {
	var a KeyAck
	v, err := codec.Decode(data)
	if err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if a.Epoch, err = codec.GetUint32(m, 1); err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if a.GrantID, err = codec.GetBytes(m, 2); err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadGrant, err)
	}
	if err := a.Validate(); err != nil {
		return a, err
	}
	return a, nil
}

// Ack builds the KeyAck for a grant using its derived grant_id.
func (g Grant) Ack() (KeyAck, error) {
	id, err := g.ID()
	if err != nil {
		return KeyAck{}, err
	}
	return KeyAck{Epoch: g.Epoch, GrantID: id}, nil
}

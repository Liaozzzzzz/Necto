package frame

import (
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// SealedKind is Message.kind inside a SEALED frame (protocol.md §5.2).
type SealedKind uint8

const (
	SealedEnvelope SealedKind = 1
	SealedControl  SealedKind = 2
	SealedKeyGrant SealedKind = 3
)

func (k SealedKind) String() string {
	switch k {
	case SealedEnvelope:
		return "Envelope"
	case SealedControl:
		return "Control"
	case SealedKeyGrant:
		return "KeyGrant"
	default:
		return fmt.Sprintf("Unknown(%d)", uint8(k))
	}
}

// ErrBadMessage means the decoded SEALED message/control wrapper is invalid.
var ErrBadMessage = errors.New("frame: invalid sealed message")

// Message is the plaintext inside a SEALED frame after session decryption:
//
//	{1: kind u8, 2: payload bytes}
type Message struct {
	Kind    SealedKind
	Payload []byte
}

// MaxMessagePayload is a conservative bound for Message.Payload: the frame
// payload limit minus the 24-byte nonce, 16-byte tag and at most 16 bytes of
// CBOR wrapper overhead. A Message that passes Validate therefore always fits
// after frame.SealPayload.
const MaxMessagePayload = MaxPayload - crypto.NonceSize - crypto.TagSize - 16

// Validate checks the wrapper kind and that the payload fits a frame.
func (m Message) Validate() error {
	if m.Kind == 0 {
		return fmt.Errorf("%w: kind 0", ErrBadMessage)
	}
	if len(m.Payload) > MaxMessagePayload {
		return fmt.Errorf("%w: payload %d exceeds %d", ErrBadMessage, len(m.Payload), MaxMessagePayload)
	}
	return nil
}

// Encode returns canonical CBOR for the Message wrapper.
func (m Message) Encode() ([]byte, error) {
	if err := m.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{1: uint8(m.Kind), 2: m.Payload})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	return b, nil
}

// DecodeMessage parses a canonical Message wrapper. Unknown non-zero kinds are
// preserved for forward compatibility; callers decide whether to ignore them.
func DecodeMessage(data []byte) (Message, error) {
	var m Message
	v, err := codec.Decode(data)
	if err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	raw, err := codec.AsMap(v)
	if err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	k, err := codec.GetUint8(raw, 1)
	if err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	m.Kind = SealedKind(k)
	if m.Payload, err = codec.GetBytes(raw, 2); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if err := m.Validate(); err != nil {
		return m, err
	}
	return m, nil
}

// Control is the payload of Message{kind:Control}:
//
//	{1: type u16, 2: msg CBOR map}
type Control struct {
	Type protocol.MessageType
	Msg  map[uint8]any
}

// Validate checks the Control type and message map presence.
func (c Control) Validate() error {
	if c.Type == 0 {
		return fmt.Errorf("%w: control type 0", ErrBadMessage)
	}
	if c.Msg == nil {
		return fmt.Errorf("%w: nil control msg", ErrBadMessage)
	}
	if _, err := codec.Encode(c.Msg); err != nil {
		return fmt.Errorf("%w: msg: %v", ErrBadMessage, err)
	}
	return nil
}

// Encode returns canonical CBOR for the Control payload.
func (c Control) Encode() ([]byte, error) {
	if err := c.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{1: uint16(c.Type), 2: c.Msg})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	return b, nil
}

// DecodeControl parses a canonical Control payload.
func DecodeControl(data []byte) (Control, error) {
	var c Control
	v, err := codec.Decode(data)
	if err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	raw, err := codec.AsMap(v)
	if err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	t, err := codec.GetUint16(raw, 1)
	if err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	c.Type = protocol.MessageType(t)
	if c.Msg, err = codec.GetMap(raw, 2); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if err := c.Validate(); err != nil {
		return c, err
	}
	return c, nil
}

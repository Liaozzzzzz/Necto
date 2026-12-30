// Package itemstate implements the signed MsgItemState body (0x0062).
package itemstate

import (
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/ids"
)

// Op is ItemState.op.
type Op uint8

const (
	OpPin    Op = 0
	OpUnpin  Op = 1
	OpRead   Op = 2
	OpDelete Op = 3
)

func (o Op) String() string {
	switch o {
	case OpPin:
		return "pin"
	case OpUnpin:
		return "unpin"
	case OpRead:
		return "read"
	case OpDelete:
		return "delete"
	default:
		return fmt.Sprintf("unknown(%d)", uint8(o))
	}
}

// ErrBadItemState means an ItemState body is malformed.
var ErrBadItemState = errors.New("itemstate: invalid message")

// ItemState is the MsgItemState body. OriginDevice names the item's origin
// device; when empty it falls back to the envelope sender for compatibility.
type ItemState struct {
	OriginID     []byte
	OriginDevice []byte
	Op           Op
	Lamport      uint64
	Actor        []byte
	ActionID     []byte
}

// Validate checks structural rules.
func (m ItemState) Validate() error {
	if len(m.OriginID) != ids.GroupIDSize {
		return fmt.Errorf("%w: origin_id is %d bytes, want %d", ErrBadItemState, len(m.OriginID), ids.GroupIDSize)
	}
	if len(m.ActionID) != 16 {
		return fmt.Errorf("%w: action_id is %d bytes, want 16", ErrBadItemState, len(m.ActionID))
	}
	if len(m.Actor) != 0 && len(m.Actor) != ids.DeviceIDSize {
		return fmt.Errorf("%w: actor is %d bytes", ErrBadItemState, len(m.Actor))
	}
	if len(m.OriginDevice) != 0 && len(m.OriginDevice) != ids.DeviceIDSize {
		return fmt.Errorf("%w: origin_device is %d bytes", ErrBadItemState, len(m.OriginDevice))
	}
	switch m.Op {
	case OpPin, OpUnpin, OpRead, OpDelete:
	default:
		return fmt.Errorf("%w: unknown op %d", ErrBadItemState, m.Op)
	}
	return nil
}

// Encode returns canonical CBOR for the ItemState body.
func (m ItemState) Encode() ([]byte, error) {
	if err := m.Validate(); err != nil {
		return nil, err
	}
	fields := map[uint8]any{
		1: m.OriginID,
		2: uint8(m.Op),
		3: m.Lamport,
		4: m.Actor,
		5: m.ActionID,
	}
	if len(m.OriginDevice) != 0 {
		fields[6] = m.OriginDevice
	}
	b, err := codec.Encode(fields)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadItemState, err)
	}
	return b, nil
}

// Decode parses the canonical ItemState body.
func Decode(data []byte) (ItemState, error) {
	var m ItemState
	v, err := codec.Decode(data)
	if err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadItemState, err)
	}
	fields, err := codec.AsMap(v)
	if err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadItemState, err)
	}
	if m.OriginID, err = codec.GetBytes(fields, 1); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadItemState, err)
	}
	op, err := codec.GetUint8(fields, 2)
	if err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadItemState, err)
	}
	m.Op = Op(op)
	if m.Lamport, err = codec.GetUint(fields, 3); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadItemState, err)
	}
	if m.Actor, err = codec.GetBytes(fields, 4); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadItemState, err)
	}
	if m.ActionID, err = codec.GetBytes(fields, 5); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadItemState, err)
	}
	if m.OriginDevice, _, err = codec.GetOptionalBytes(fields, 6); err != nil {
		return m, fmt.Errorf("%w: %v", ErrBadItemState, err)
	}
	if err := m.Validate(); err != nil {
		return m, err
	}
	return m, nil
}

package clipboard

import (
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
)

// PinMessage is the signed MsgClipPin body. EventID is the 16-byte UUID of
// the clipboard event whose pin flag changed.
type PinMessage struct {
	EventID []byte
	Pinned  bool
}

func (p PinMessage) Validate() error {
	if len(p.EventID) != 16 {
		return fmt.Errorf("clipboard: pin event_id is %d bytes, want 16", len(p.EventID))
	}
	return nil
}

func (p PinMessage) Encode() ([]byte, error) {
	if err := p.Validate(); err != nil {
		return nil, err
	}
	return codec.Encode(map[uint8]any{1: p.EventID, 2: p.Pinned})
}

func DecodePinMessage(data []byte) (PinMessage, error) {
	var p PinMessage
	v, err := codec.Decode(data)
	if err != nil {
		return p, err
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return p, err
	}
	if p.EventID, err = codec.GetBytes(m, 1); err != nil {
		return p, err
	}
	if p.Pinned, err = codec.GetBool(m, 2); err != nil {
		return p, err
	}
	if err := p.Validate(); err != nil {
		return PinMessage{}, err
	}
	return p, nil
}

// DeleteMessage is the signed MsgClipDelete body.
type DeleteMessage struct {
	EventID []byte
}

func (d DeleteMessage) Validate() error {
	if len(d.EventID) != 16 {
		return fmt.Errorf("clipboard: delete event_id is %d bytes, want 16", len(d.EventID))
	}
	return nil
}

func (d DeleteMessage) Encode() ([]byte, error) {
	if err := d.Validate(); err != nil {
		return nil, err
	}
	return codec.Encode(map[uint8]any{1: d.EventID})
}

func DecodeDeleteMessage(data []byte) (DeleteMessage, error) {
	var d DeleteMessage
	v, err := codec.Decode(data)
	if err != nil {
		return d, err
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return d, err
	}
	if d.EventID, err = codec.GetBytes(m, 1); err != nil {
		return d, err
	}
	if err := d.Validate(); err != nil {
		return DeleteMessage{}, err
	}
	return d, nil
}

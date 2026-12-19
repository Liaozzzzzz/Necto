package frame

import (
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/ids"
)

// RelayOpen is the CBOR payload of a RELAY_OPEN frame (protocol.md §6/§7):
// {1: target_device, 2: stream_id}. The stream id is chosen by the initiator.
type RelayOpen struct {
	TargetDevice []byte
	StreamID     uint64
}

func (r RelayOpen) Validate() error {
	if len(r.TargetDevice) != ids.DeviceIDSize {
		return fmt.Errorf("frame: relay target is %d bytes, want %d", len(r.TargetDevice), ids.DeviceIDSize)
	}
	return nil
}

func (r RelayOpen) Encode() ([]byte, error) {
	if err := r.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{1: append([]byte(nil), r.TargetDevice...), 2: r.StreamID})
	if err != nil {
		return nil, err
	}
	return b, nil
}

func DecodeRelayOpen(data []byte) (RelayOpen, error) {
	var out RelayOpen
	v, err := codec.Decode(data)
	if err != nil {
		return out, err
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return out, err
	}
	if out.TargetDevice, err = codec.GetBytes(m, 1); err != nil {
		return out, err
	}
	if out.StreamID, err = codec.GetUint(m, 2); err != nil {
		return out, err
	}
	if err := out.Validate(); err != nil {
		return RelayOpen{}, err
	}
	return out, nil
}

// RelayOpened is the CBOR payload of a RELAY_OPENED frame:
// {1: stream_id, 2: ok, 3: reason?}.
type RelayOpened struct {
	StreamID uint64
	OK       bool
	Reason   *string
}

func (r RelayOpened) Encode() ([]byte, error) {
	var reason any
	if r.Reason != nil {
		reason = *r.Reason
	}
	b, err := codec.Encode(map[uint8]any{1: r.StreamID, 2: r.OK, 3: reason})
	if err != nil {
		return nil, err
	}
	return b, nil
}

func DecodeRelayOpened(data []byte) (RelayOpened, error) {
	var out RelayOpened
	v, err := codec.Decode(data)
	if err != nil {
		return out, err
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return out, err
	}
	if out.StreamID, err = codec.GetUint(m, 1); err != nil {
		return out, err
	}
	if out.OK, err = codec.GetBool(m, 2); err != nil {
		return out, err
	}
	if out.Reason, err = codec.GetOptionalText(m, 3); err != nil {
		return out, err
	}
	if !out.OK && (out.Reason == nil || *out.Reason == "") {
		return RelayOpened{}, errors.New("frame: rejected RELAY_OPENED needs a reason")
	}
	return out, nil
}

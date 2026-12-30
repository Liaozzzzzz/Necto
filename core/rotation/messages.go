// Package rotation implements the key-rotation / revocation wire events and
// the pure epoch-plan builder around keygrant (docs/protocol.md §7.11,
// docs/security.md §5).
package rotation

import (
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/ids"
)

// ErrBadRotation means a KeyRotate/Revoke event or a rotation request is
// malformed.
var ErrBadRotation = errors.New("rotation: invalid rotation message")

// Reason is the optional reason carried by KeyRotate/Revoke. Unknown values
// are preserved for forward compatibility; only the known values mean
// something to this version.
type Reason uint8

const (
	ReasonUnspecified   Reason = 0
	ReasonManual        Reason = 1
	ReasonScheduled     Reason = 2
	ReasonSuspectedLeak Reason = 3
	ReasonDeviceRemoved Reason = 4
)

// Rotate is the Control message body for KeyRotate (0x0051):
//
//	{1: group_id, 2: epoch, 3: previous_epoch, 4: issued_at_ms, 5: reason}
//
// Epoch must be previous_epoch+1. A KeyRotate is only an announcement: the
// new key itself is delivered in one KeyGrant per remaining member.
type Rotate struct {
	GroupID        []byte
	Epoch         uint32
	PreviousEpoch uint32
	IssuedAtMs    int64
	Reason        Reason
}

// Validate checks field lengths and that the epoch is the immediate successor.
func (r Rotate) Validate() error {
	if len(r.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("%w: group_id is %d bytes, want %d", ErrBadRotation, len(r.GroupID), ids.GroupIDSize)
	}
	if r.PreviousEpoch == ^uint32(0) || r.Epoch != r.PreviousEpoch+1 {
		return fmt.Errorf("%w: epoch %d is not the successor of %d", ErrBadRotation, r.Epoch, r.PreviousEpoch)
	}
	return nil
}

// Encode returns the canonical CBOR map body for KeyRotate.
func (r Rotate) Encode() ([]byte, error) {
	if err := r.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{
		1: r.GroupID,
		2: r.Epoch,
		3: r.PreviousEpoch,
		4: r.IssuedAtMs,
		5: uint8(r.Reason),
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadRotation, err)
	}
	return b, nil
}

// DecodeRotate parses a canonical KeyRotate body.
func DecodeRotate(data []byte) (Rotate, error) {
	var r Rotate
	m, err := decodeMap(data)
	if err != nil {
		return r, err
	}
	if r.GroupID, err = codec.GetBytes(m, 1); err != nil {
		return r, err
	}
	if r.Epoch, err = codec.GetUint32(m, 2); err != nil {
		return r, err
	}
	if r.PreviousEpoch, err = codec.GetUint32(m, 3); err != nil {
		return r, err
	}
	if r.IssuedAtMs, err = codec.GetInt(m, 4); err != nil {
		return r, err
	}
	reason, err := codec.GetUint8(m, 5)
	if err != nil {
		return r, err
	}
	r.Reason = Reason(reason)
	if err := r.Validate(); err != nil {
		return r, err
	}
	return r, nil
}

// Revoke is the Control message body for Revoke (0x0052):
//
//	{1: group_id, 2: device_id, 3: epoch, 4: previous_epoch, 5: issued_at_ms, 6: reason}
//
// Epoch is the new epoch after removing DeviceID, again previous_epoch+1.
// The new key is distributed only to the remaining members in KeyGrants.
type Revoke struct {
	GroupID        []byte
	DeviceID      []byte
	Epoch         uint32
	PreviousEpoch uint32
	IssuedAtMs    int64
	Reason        Reason
}

// Validate checks field lengths and the immediate-successor epoch rule.
func (r Revoke) Validate() error {
	if len(r.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("%w: group_id is %d bytes, want %d", ErrBadRotation, len(r.GroupID), ids.GroupIDSize)
	}
	if len(r.DeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: revoked device_id is %d bytes, want %d", ErrBadRotation, len(r.DeviceID), ids.DeviceIDSize)
	}
	if r.PreviousEpoch == ^uint32(0) || r.Epoch != r.PreviousEpoch+1 {
		return fmt.Errorf("%w: epoch %d is not the successor of %d", ErrBadRotation, r.Epoch, r.PreviousEpoch)
	}
	return nil
}

// Encode returns the canonical CBOR map body for Revoke.
func (r Revoke) Encode() ([]byte, error) {
	if err := r.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{
		1: r.GroupID,
		2: r.DeviceID,
		3: r.Epoch,
		4: r.PreviousEpoch,
		5: r.IssuedAtMs,
		6: uint8(r.Reason),
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadRotation, err)
	}
	return b, nil
}

// DecodeRevoke parses a canonical Revoke body.
func DecodeRevoke(data []byte) (Revoke, error) {
	var r Revoke
	m, err := decodeMap(data)
	if err != nil {
		return r, err
	}
	if r.GroupID, err = codec.GetBytes(m, 1); err != nil {
		return r, err
	}
	if r.DeviceID, err = codec.GetBytes(m, 2); err != nil {
		return r, err
	}
	if r.Epoch, err = codec.GetUint32(m, 3); err != nil {
		return r, err
	}
	if r.PreviousEpoch, err = codec.GetUint32(m, 4); err != nil {
		return r, err
	}
	if r.IssuedAtMs, err = codec.GetInt(m, 5); err != nil {
		return r, err
	}
	reason, err := codec.GetUint8(m, 6)
	if err != nil {
		return r, err
	}
	r.Reason = Reason(reason)
	if err := r.Validate(); err != nil {
		return r, err
	}
	return r, nil
}

func decodeMap(data []byte) (map[uint8]any, error) {
	v, err := codec.Decode(data)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadRotation, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadRotation, err)
	}
	return m, nil
}

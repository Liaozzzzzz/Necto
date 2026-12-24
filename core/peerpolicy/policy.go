// Package peerpolicy encodes the small E2EE control body that exchanges each
// device's directional content permissions with a peer.
package peerpolicy

import (
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// Version is the only peer-policy schema implemented.
const Version uint8 = 1

// Snapshot is one device's consent for a single peer. SendMask describes what
// the sender allows itself to send to the peer; RecvMask describes what the
// sender allows the peer to send to it.
type Snapshot struct {
	Version  uint8
	Revision uint64
	SendMask protocol.ContentMask
	RecvMask protocol.ContentMask
}

func (s Snapshot) Validate() error {
	if s.Version != Version {
		return fmt.Errorf("peerpolicy: version %d, want %d", s.Version, Version)
	}
	if s.SendMask&^protocol.ContentMaskAll != 0 || s.RecvMask&^protocol.ContentMaskAll != 0 {
		return fmt.Errorf("peerpolicy: mask contains unknown content categories")
	}
	return nil
}

// Encode returns canonical CBOR for a Snapshot.
func (s Snapshot) Encode() ([]byte, error) {
	if err := s.Validate(); err != nil {
		return nil, err
	}
	return codec.Encode(map[uint8]any{
		1: s.Version,
		2: s.Revision,
		3: uint8(s.SendMask),
		4: uint8(s.RecvMask),
	})
}

// Decode parses canonical CBOR for a Snapshot.
func Decode(data []byte) (Snapshot, error) {
	var s Snapshot
	v, err := codec.Decode(data)
	if err != nil {
		return s, fmt.Errorf("peerpolicy: %w", err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return s, fmt.Errorf("peerpolicy: %w", err)
	}
	if s.Version, err = codec.GetUint8(m, 1); err != nil {
		return s, fmt.Errorf("peerpolicy: %w", err)
	}
	if s.Revision, err = codec.GetUint(m, 2); err != nil {
		return s, fmt.Errorf("peerpolicy: %w", err)
	}
	send, err := codec.GetUint8(m, 3)
	if err != nil {
		return s, fmt.Errorf("peerpolicy: %w", err)
	}
	recv, err := codec.GetUint8(m, 4)
	if err != nil {
		return s, fmt.Errorf("peerpolicy: %w", err)
	}
	s.SendMask, s.RecvMask = protocol.ContentMask(send), protocol.ContentMask(recv)
	if err := s.Validate(); err != nil {
		return s, err
	}
	return s, nil
}

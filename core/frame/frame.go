// Package frame implements the 13-byte necto/1 frame header (docs/protocol.md
// §3) and the session layer encryption that is applied to SEALED frames.
package frame

import (
	"encoding/binary"
	"errors"
	"fmt"
)

const (
	// Magic is the four-byte frame magic.
	Magic = "NCTO"
	// Version is the necto/1 major frame version.
	Version = 1
	// HeaderSize is the fixed frame header length.
	HeaderSize = 13
	// MaxPayload is the hard payload (after optional AEAD) limit.
	MaxPayload = 1 << 20 // 1048576
)

// Type is the coarse frame type visible to a relay.
type Type uint16

const (
	TypeHandshake   Type = 0x0001
	TypeSealed      Type = 0x0002
	TypeBlobChunk   Type = 0x0003
	TypeRelayOpen   Type = 0x0004
	TypeRelayOpened Type = 0x0005
	TypePing        Type = 0x0006
	TypePong        Type = 0x0007
	TypeClose       Type = 0x0008
	TypeError       Type = 0x0009
	// TypeRelayData wraps one complete necto frame inside a NAS relay
	// connection. Its payload is opaque to the NAS; the two endpoints speak a
	// second necto handshake over it (see docs/protocol.md §2.2).
	TypeRelayData Type = 0x000A
)

// Known reports whether t is defined by this protocol version. Unknown types
// are decodable and must be ignored by callers, not treated as fatal.
func (t Type) Known() bool {
	switch t {
	case TypeHandshake, TypeSealed, TypeBlobChunk, TypeRelayOpen, TypeRelayOpened,
		TypePing, TypePong, TypeClose, TypeError, TypeRelayData:
		return true
	default:
		return false
	}
}

// String returns a human-readable name for logs.
func (t Type) String() string {
	switch t {
	case TypeHandshake:
		return "HANDSHAKE"
	case TypeSealed:
		return "SEALED"
	case TypeBlobChunk:
		return "BLOB_CHUNK"
	case TypeRelayOpen:
		return "RELAY_OPEN"
	case TypeRelayOpened:
		return "RELAY_OPENED"
	case TypePing:
		return "PING"
	case TypePong:
		return "PONG"
	case TypeClose:
		return "CLOSE"
	case TypeError:
		return "ERROR"
	case TypeRelayData:
		return "RELAY_DATA"
	default:
		return fmt.Sprintf("UNKNOWN(0x%04x)", uint16(t))
	}
}

const (
	// FlagMore is reserved for fragmentation and must be zero in necto/1.
	FlagMore uint16 = 1 << 0
	// FlagAckReq requests an acknowledgement from the receiver.
	FlagAckReq uint16 = 1 << 1

	allowedFlags = FlagAckReq
)

var (
	ErrShort           = errors.New("frame: truncated")
	ErrBadMagic        = errors.New("frame: bad magic")
	ErrBadVersion      = errors.New("frame: unsupported version")
	ErrBadFlags        = errors.New("frame: reserved flags set")
	ErrPayloadTooLarge = errors.New("frame: payload exceeds 1 MiB")
	ErrLengthMismatch  = errors.New("frame: payload length mismatch")
)

// Header is the decoded 13-byte frame header.
type Header struct {
	Type       Type
	Flags      uint16
	PayloadLen uint32
}

// Encode returns the 13-byte wire encoding of h. It does not validate the
// payload; callers build a Header from an already validated Frame.
func (h Header) Encode() []byte {
	b := make([]byte, HeaderSize)
	copy(b[0:4], Magic)
	b[4] = Version
	binary.BigEndian.PutUint16(b[5:7], uint16(h.Type))
	binary.BigEndian.PutUint16(b[7:9], h.Flags)
	binary.BigEndian.PutUint32(b[9:13], h.PayloadLen)
	return b
}

// Frame is one complete frame (header plus payload).
type Frame struct {
	Type    Type
	Flags   uint16
	Payload []byte
}

// EncodeFrame serializes f with the fixed header. Unknown frame types are
// permitted so new protocol features can be ignored by older peers; flags and
// length are always enforced.
func EncodeFrame(f Frame) ([]byte, error) {
	if err := validateFlags(f.Flags); err != nil {
		return nil, err
	}
	if len(f.Payload) > MaxPayload {
		return nil, fmt.Errorf("%w: %d bytes", ErrPayloadTooLarge, len(f.Payload))
	}
	out := make([]byte, HeaderSize+len(f.Payload))
	copy(out, Header{Type: f.Type, Flags: f.Flags, PayloadLen: uint32(len(f.Payload))}.Encode())
	copy(out[HeaderSize:], f.Payload)
	return out, nil
}

// DecodeFrame parses exactly one complete frame. Bytes after the announced
// payload are a length mismatch; one frame per buffer is the transport rule.
func DecodeFrame(data []byte) (Frame, error) {
	if len(data) < HeaderSize {
		return Frame{}, ErrShort
	}
	if string(data[0:4]) != Magic {
		return Frame{}, ErrBadMagic
	}
	if data[4] != Version {
		return Frame{}, fmt.Errorf("%w: %d", ErrBadVersion, data[4])
	}
	flags := binary.BigEndian.Uint16(data[7:9])
	if err := validateFlags(flags); err != nil {
		return Frame{}, err
	}
	payloadLen := binary.BigEndian.Uint32(data[9:13])
	if payloadLen > MaxPayload {
		return Frame{}, fmt.Errorf("%w: %d bytes", ErrPayloadTooLarge, payloadLen)
	}
	if len(data) != HeaderSize+int(payloadLen) {
		return Frame{}, fmt.Errorf("%w: header says %d, buffer has %d", ErrLengthMismatch, payloadLen, len(data)-HeaderSize)
	}
	f := Frame{
		Type:  Type(binary.BigEndian.Uint16(data[5:7])),
		Flags: flags,
	}
	if payloadLen > 0 {
		f.Payload = append([]byte(nil), data[HeaderSize:]...)
	}
	return f, nil
}

func validateFlags(flags uint16) error {
	if flags & ^uint16(allowedFlags) != 0 {
		return fmt.Errorf("%w: 0x%04x", ErrBadFlags, flags)
	}
	return nil
}

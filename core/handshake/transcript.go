package handshake

import (
	"fmt"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// BindingMethod identifies how the handshake is bound to the transport.
type BindingMethod uint8

const (
	BindingQUIC BindingMethod = 0x01 // TLS exporter with QUIC
	BindingWSS  BindingMethod = 0x02 // ephemeral X25519, no exporter
)

func (m BindingMethod) valid() bool { return m == BindingQUIC || m == BindingWSS }

// BindingDataWSS returns the all-zero 32-byte binding data required for the
// WSS binding (its secrecy comes from the ephemeral X25519 exchange instead).
func BindingDataWSS() []byte { return make([]byte, 32) }

// TranscriptHash computes the shared handshake transcript:
//
//	BLAKE3(
//	  "necto/1/hs" ‖ binding_method(u8) ‖
//	  "C" ‖ Hello_canonical ‖ "S" ‖ HelloAck_canonical ‖
//	  "B" ‖ binding_data
//	)
//
// helloBody and helloAckBody must be the canonical CBOR of the body maps (the
// bytes stored in Message.BodyBytes), not the wrapper around them. The WSS
// binding requires bindingData to be exactly 32 zero bytes.
func TranscriptHash(method BindingMethod, helloBody, helloAckBody, bindingData []byte) ([32]byte, error) {
	var zero [32]byte
	if !method.valid() {
		return zero, fmt.Errorf("%w: unknown binding method 0x%02x", ErrBadHandshake, byte(method))
	}
	if len(bindingData) != 32 {
		return zero, fmt.Errorf("%w: binding data is %d bytes, want 32", ErrBadHandshake, len(bindingData))
	}
	if method == BindingWSS {
		for _, b := range bindingData {
			if b != 0 {
				return zero, fmt.Errorf("%w: WSS binding data must be all zero", ErrBadHandshake)
			}
		}
	}
	return crypto.Hash(
		[]byte("necto/1/hs"),
		[]byte{byte(method)},
		[]byte("C"), helloBody,
		[]byte("S"), helloAckBody,
		[]byte("B"), bindingData,
	), nil
}

// ValidatePairForBinding checks the Hello/HelloAck pair against the selected
// transport binding. Only version 1 is accepted by this implementation.
func ValidatePairForBinding(method BindingMethod, hello Hello, ack HelloAck) error {
	if !method.valid() {
		return fmt.Errorf("%w: unknown binding method 0x%02x", ErrBadHandshake, byte(method))
	}
	if err := hello.Validate(); err != nil {
		return err
	}
	if err := ack.Validate(); err != nil {
		return err
	}
	if hello.MinVersion > protocol.ProtocolVersion || hello.MaxVersion < protocol.ProtocolVersion {
		return fmt.Errorf("%w: no common protocol version (client %d..%d, server %d)",
			ErrBadHandshake, hello.MinVersion, hello.MaxVersion, protocol.ProtocolVersion)
	}
	if ack.ChosenVersion != protocol.ProtocolVersion {
		return fmt.Errorf("%w: server chose unsupported version %d", ErrBadHandshake, ack.ChosenVersion)
	}
	if ack.ChosenVersion < hello.MinVersion || ack.ChosenVersion > hello.MaxVersion {
		return fmt.Errorf("%w: chosen version %d outside client range %d..%d",
			ErrBadHandshake, ack.ChosenVersion, hello.MinVersion, hello.MaxVersion)
	}
	switch method {
	case BindingQUIC:
		if len(hello.EphPub) != 0 || len(ack.EphPub) != 0 {
			return fmt.Errorf("%w: eph_pub must be null for QUIC binding", ErrBadHandshake)
		}
	case BindingWSS:
		if len(hello.EphPub) != 32 || len(ack.EphPub) != 32 {
			return fmt.Errorf("%w: eph_pub must be 32 bytes for WSS binding", ErrBadHandshake)
		}
	}
	return nil
}

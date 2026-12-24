// Package session applies the per-connection session keys and direction tags
// to SEALED frames carrying protocol Message wrappers.
package session

import (
	"errors"
	"fmt"
	"io"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// ErrBadSession means session keys or a frame are invalid for this session.
var ErrBadSession = errors.New("session: invalid session operation")

// ErrPairingRequired means the caller tried to use a message that protocol.md
// §4.3/§4.6 does not allow on a still-unpaired session. Only PairHello,
// PairAccept, PairConfirm, PairReject and DevList Control messages are permitted there.
var ErrPairingRequired = errors.New("session: peer is not paired")

// Session holds the directional keys for one connection. The client puts c2s
// on send and s2c on receive; the server does the opposite.
type Session struct {
	sendKey []byte
	recvKey []byte
	sendDir byte
	recvDir byte
	closed  bool
}

// NewClient builds the client side from the handshake-derived keys.
func NewClient(c2s, s2c []byte) (*Session, error) {
	return newSession(c2s, s2c, false)
}

// NewServer builds the server side from the handshake-derived keys.
func NewServer(c2s, s2c []byte) (*Session, error) {
	return newSession(c2s, s2c, true)
}

func newSession(c2s, s2c []byte, server bool) (*Session, error) {
	if len(c2s) != 32 || len(s2c) != 32 {
		return nil, fmt.Errorf("%w: session keys must be 32 bytes (got %d/%d)", ErrBadSession, len(c2s), len(s2c))
	}
	s := &Session{
		sendKey: append([]byte(nil), c2s...),
		recvKey: append([]byte(nil), s2c...),
		sendDir: frame.DirectionClientToServer,
		recvDir: frame.DirectionServerToClient,
	}
	if server {
		s.sendKey, s.recvKey = s.recvKey, s.sendKey
		s.sendDir, s.recvDir = s.recvDir, s.sendDir
	}
	return s, nil
}

// Seal encodes a Message wrapper, encrypts it into a SEALED frame payload and
// returns the frame. r supplies the 24-byte random nonce.
func (s *Session) Seal(m frame.Message, flags uint16, r io.Reader) (frame.Frame, error) {
	if s.closed {
		return frame.Frame{}, fmt.Errorf("%w: session is closed", ErrBadSession)
	}
	plain, err := m.Encode()
	if err != nil {
		return frame.Frame{}, fmt.Errorf("%w: %v", ErrBadSession, err)
	}
	return frame.SealPayload(s.sendKey, frame.TypeSealed, flags, plain, s.sendDir, r)
}

// Open authenticates/decrypts a SEALED frame from the peer and decodes its
// Message wrapper. The caller decides whether the Message.kind is expected.
func (s *Session) Open(f frame.Frame) (frame.Message, error) {
	if s.closed {
		return frame.Message{}, fmt.Errorf("%w: session is closed", ErrBadSession)
	}
	if f.Type != frame.TypeSealed {
		return frame.Message{}, fmt.Errorf("%w: frame type %s is not SEALED", ErrBadSession, f.Type)
	}
	plain, err := frame.OpenPayload(s.recvKey, f, s.recvDir)
	if err != nil {
		return frame.Message{}, fmt.Errorf("%w: %w", ErrBadSession, err)
	}
	m, err := frame.DecodeMessage(plain)
	if err != nil {
		return frame.Message{}, fmt.Errorf("%w: %v", ErrBadSession, err)
	}
	return m, nil
}

// SealPayload encrypts an arbitrary frame payload with this session's send
// key and direction. It is used for BLOB_CHUNK frames whose plaintext is a
// transfer.ChunkFrame CBOR body rather than a Message wrapper.
func (s *Session) SealPayload(typ frame.Type, flags uint16, plaintext []byte, r io.Reader) (frame.Frame, error) {
	if s.closed {
		return frame.Frame{}, fmt.Errorf("%w: session is closed", ErrBadSession)
	}
	return frame.SealPayload(s.sendKey, typ, flags, plaintext, s.sendDir, r)
}

// OpenPayload authenticates and decrypts a frame payload from this session's
// peer without decoding a Message wrapper. Callers dispatch by frame type.
func (s *Session) OpenPayload(f frame.Frame) ([]byte, error) {
	if s.closed {
		return nil, fmt.Errorf("%w: session is closed", ErrBadSession)
	}
	plain, err := frame.OpenPayload(s.recvKey, f, s.recvDir)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrBadSession, err)
	}
	return plain, nil
}

// SealControl wraps a Control payload in Message{kind:Control} and seals it.
func (s *Session) SealControl(c frame.Control, flags uint16, r io.Reader) (frame.Frame, error) {
	payload, err := c.Encode()
	if err != nil {
		return frame.Frame{}, fmt.Errorf("%w: %v", ErrBadSession, err)
	}
	return s.Seal(frame.Message{Kind: frame.SealedControl, Payload: payload}, flags, r)
}

// OpenControl requires the opened Message.kind to be Control.
func (s *Session) OpenControl(f frame.Frame) (frame.Control, error) {
	m, err := s.Open(f)
	if err != nil {
		return frame.Control{}, err
	}
	if m.Kind != frame.SealedControl {
		return frame.Control{}, fmt.Errorf("%w: message kind is %s, want Control", ErrBadSession, m.Kind)
	}
	c, err := frame.DecodeControl(m.Payload)
	if err != nil {
		return frame.Control{}, fmt.Errorf("%w: %v", ErrBadSession, err)
	}
	return c, nil
}

// CheckPairingPolicy enforces the needs_pairing rule from protocol.md §4.3:
// an unpaired session may carry only Pair* and DevList Control messages. Once
// pairing has completed, needsPairing is false and all message kinds are
// allowed to pass this policy check.
//
// Call this after Open (to decide whether to dispatch a decoded message) and
// symmetrically before Seal on the sending side.
func CheckPairingPolicy(m frame.Message, needsPairing bool) error {
	if !needsPairing {
		return nil
	}
	if m.Kind != frame.SealedControl {
		return fmt.Errorf("%w: message kind %s is not allowed before pairing", ErrPairingRequired, m.Kind)
	}
	c, err := frame.DecodeControl(m.Payload)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrBadSession, err)
	}
	switch c.Type {
	case protocol.MsgPairHello, protocol.MsgPairAccept, protocol.MsgPairConfirm, protocol.MsgPairReject,
		protocol.MsgPairRequest, protocol.MsgPairOffer, protocol.MsgDevList:
		return nil
	default:
		return fmt.Errorf("%w: control type %s is not allowed before pairing", ErrPairingRequired, c.Type)
	}
}

// Close wipes the copied session keys.
func (s *Session) Close() {
	if s == nil {
		return
	}
	for i := range s.sendKey {
		s.sendKey[i] = 0
	}
	for i := range s.recvKey {
		s.recvKey[i] = 0
	}
	s.closed = true
}

// Package handshake implements the necto/1 four-message handshake payloads,
// transcript hashing and binding validation (docs/protocol.md §4).
package handshake

import (
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// Kind is HandshakeMsg.kind.
type Kind uint8

const (
	KindHello    Kind = 1
	KindHelloAck Kind = 2
	KindAuth     Kind = 3
	KindAuthOk   Kind = 4
	KindError    Kind = 5
)

// ErrBadHandshake is the sentinel for malformed handshake messages or a
// binding that violates protocol.md §4.3.
var ErrBadHandshake = errors.New("handshake: invalid handshake message")

// Hello is the client's plaintext first handshake message.
type Hello struct {
	DeviceID     []byte
	MinVersion   uint8
	MaxVersion   uint8
	Capabilities uint64
	Nonce        []byte
	PayloadForS  []byte // optional; nil means CBOR null
	EphPub       []byte // optional; nil = QUIC binding, 32 bytes = WSS binding
	// IDPub is the client's Ed25519 identity public key. It is optional for
	// known members (the server can resolve them via PeerLookup) but required
	// when a first-time device asks to pair: without it the server cannot
	// verify Auth for a device that is not in its member table yet.
	IDPub []byte
}

// HelloAck is the server's plaintext response.
type HelloAck struct {
	DeviceID      []byte
	ChosenVersion uint8
	Capabilities  uint64
	Nonce         []byte
	ServerTimeMs  int64
	NeedsPairing  bool
	GroupID        []byte // optional; nil means CBOR null
	EphPub        []byte // optional
	// IDPub is the server's Ed25519 identity public key. It is present when
	// NeedsPairing is true so an as-yet-unpaired client can verify AuthOk and
	// then verify the pairing transcript against the invited device_id.
	IDPub []byte
}

// Auth is the client's signed authentication message.
type Auth struct {
	Sig       []byte
	SigScheme uint8 // 0 = Ed25519
}

// AuthOk is the server's signed auth confirmation.
type AuthOk struct {
	Sig       []byte
	SessionID []byte
	KeyEpoch  uint32
}

// Error is the plaintext HandshakeError body (kind=5).
type Error struct {
	Code         protocol.ErrorCode
	Reason       string
	RetryAfterMs *uint64
}

func (k Kind) valid() bool {
	return k >= KindHello && k <= KindError
}

func (k Kind) String() string {
	switch k {
	case KindHello:
		return "Hello"
	case KindHelloAck:
		return "HelloAck"
	case KindAuth:
		return "Auth"
	case KindAuthOk:
		return "AuthOk"
	case KindError:
		return "HandshakeError"
	default:
		return fmt.Sprintf("Unknown(%d)", uint8(k))
	}
}

// Validate checks field lengths and version ranges. It does not check transport
// binding rules; see ValidatePairForBinding for that.
func (h Hello) Validate() error {
	if len(h.DeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: Hello.device_id is %d bytes", ErrBadHandshake, len(h.DeviceID))
	}
	if len(h.Nonce) != 32 {
		return fmt.Errorf("%w: Hello.nonce is %d bytes, want 32", ErrBadHandshake, len(h.Nonce))
	}
	if h.MinVersion == 0 || h.MaxVersion == 0 || h.MinVersion > h.MaxVersion {
		return fmt.Errorf("%w: Hello version range %d..%d", ErrBadHandshake, h.MinVersion, h.MaxVersion)
	}
	if len(h.EphPub) != 0 && len(h.EphPub) != 32 {
		return fmt.Errorf("%w: Hello.eph_pub is %d bytes, want 32 or null", ErrBadHandshake, len(h.EphPub))
	}
	if len(h.IDPub) != 0 && len(h.IDPub) != 32 {
		return fmt.Errorf("%w: Hello.id_pub is %d bytes, want 32 or null", ErrBadHandshake, len(h.IDPub))
	}
	return nil
}

// Validate checks HelloAck field lengths.
func (a HelloAck) Validate() error {
	if len(a.DeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: HelloAck.device_id is %d bytes", ErrBadHandshake, len(a.DeviceID))
	}
	if len(a.Nonce) != 32 {
		return fmt.Errorf("%w: HelloAck.nonce is %d bytes, want 32", ErrBadHandshake, len(a.Nonce))
	}
	if a.ChosenVersion == 0 {
		return fmt.Errorf("%w: HelloAck.chosen_version is 0", ErrBadHandshake)
	}
	if len(a.GroupID) != 0 && len(a.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("%w: HelloAck.group_id is %d bytes, want 16 or null", ErrBadHandshake, len(a.GroupID))
	}
	if len(a.EphPub) != 0 && len(a.EphPub) != 32 {
		return fmt.Errorf("%w: HelloAck.eph_pub is %d bytes, want 32 or null", ErrBadHandshake, len(a.EphPub))
	}
	if len(a.IDPub) != 0 && len(a.IDPub) != 32 {
		return fmt.Errorf("%w: HelloAck.id_pub is %d bytes, want 32 or null", ErrBadHandshake, len(a.IDPub))
	}
	return nil
}

// Validate checks Auth field lengths and the currently only signature scheme.
func (a Auth) Validate() error {
	if len(a.Sig) != 64 {
		return fmt.Errorf("%w: Auth.sig is %d bytes, want 64", ErrBadHandshake, len(a.Sig))
	}
	if a.SigScheme != 0 {
		return fmt.Errorf("%w: unsupported sig_scheme %d", ErrBadHandshake, a.SigScheme)
	}
	return nil
}

// Validate checks AuthOk field lengths.
func (a AuthOk) Validate() error {
	if len(a.Sig) != 64 {
		return fmt.Errorf("%w: AuthOk.sig is %d bytes, want 64", ErrBadHandshake, len(a.Sig))
	}
	if len(a.SessionID) != 16 {
		return fmt.Errorf("%w: AuthOk.session_id is %d bytes, want 16", ErrBadHandshake, len(a.SessionID))
	}
	return nil
}

// Validate checks the Error body. Reason is a display string, not a security
// decision input; retry_after_ms is optional.
func (e Error) Validate() error {
	if e.Code == 0 {
		return fmt.Errorf("%w: HandshakeError.code is 0", ErrBadHandshake)
	}
	return nil
}

func (h Hello) encode() ([]byte, error) {
	m := map[uint8]any{
		1: h.DeviceID,
		2: h.MinVersion,
		3: h.MaxVersion,
		4: h.Capabilities,
		5: h.Nonce,
		6: nullableBytes(h.PayloadForS),
		7: nullableBytes(h.EphPub),
	}
	// Field 8 was added in protocol v0.12. Omit it for known members so old
	// vectors (and peers that do not know the field) keep the same bytes.
	if h.IDPub != nil {
		m[8] = h.IDPub
	}
	return codec.Encode(m)
}

func (a HelloAck) encode() ([]byte, error) {
	m := map[uint8]any{
		1: a.DeviceID,
		2: a.ChosenVersion,
		3: a.Capabilities,
		4: a.Nonce,
		5: a.ServerTimeMs,
		6: a.NeedsPairing,
		7: nullableBytes(a.GroupID),
		8: nullableBytes(a.EphPub),
	}
	if a.IDPub != nil {
		m[9] = a.IDPub
	}
	return codec.Encode(m)
}

func (a Auth) encode() ([]byte, error) {
	return codec.Encode(map[uint8]any{1: a.Sig, 2: a.SigScheme})
}

func (a AuthOk) encode() ([]byte, error) {
	return codec.Encode(map[uint8]any{1: a.Sig, 2: a.SessionID, 3: a.KeyEpoch})
}

func (e Error) encode() ([]byte, error) {
	var retry any
	if e.RetryAfterMs != nil {
		retry = *e.RetryAfterMs
	}
	return codec.Encode(map[uint8]any{
		1: uint16(e.Code),
		2: e.Reason,
		3: retry,
	})
}

func nullableBytes(b []byte) any {
	if b == nil {
		return nil
	}
	return b
}

func decodeBody(kind Kind, body []byte) (any, error) {
	v, err := codec.Decode(body)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return nil, fmt.Errorf("%w: body: %v", ErrBadHandshake, err)
	}
	switch kind {
	case KindHello:
		return decodeHello(m)
	case KindHelloAck:
		return decodeHelloAck(m)
	case KindAuth:
		return decodeAuth(m)
	case KindAuthOk:
		return decodeAuthOk(m)
	case KindError:
		return decodeError(m)
	default:
		return nil, fmt.Errorf("%w: unknown kind %d", ErrBadHandshake, kind)
	}
}

func decodeHello(m map[uint8]any) (Hello, error) {
	var h Hello
	var err error
	if h.DeviceID, err = codec.GetBytes(m, 1); err != nil {
		return h, err
	}
	if h.MinVersion, err = codec.GetUint8(m, 2); err != nil {
		return h, err
	}
	if h.MaxVersion, err = codec.GetUint8(m, 3); err != nil {
		return h, err
	}
	if h.Capabilities, err = codec.GetUint(m, 4); err != nil {
		return h, err
	}
	if h.Nonce, err = codec.GetBytes(m, 5); err != nil {
		return h, err
	}
	if h.PayloadForS, _, err = codec.GetOptionalBytes(m, 6); err != nil {
		return h, err
	}
	if h.EphPub, _, err = codec.GetOptionalBytes(m, 7); err != nil {
		return h, err
	}
	if h.IDPub, _, err = codec.GetOptionalBytes(m, 8); err != nil {
		return h, err
	}
	if err := h.Validate(); err != nil {
		return h, err
	}
	return h, nil
}

func decodeHelloAck(m map[uint8]any) (HelloAck, error) {
	var a HelloAck
	var err error
	if a.DeviceID, err = codec.GetBytes(m, 1); err != nil {
		return a, err
	}
	if a.ChosenVersion, err = codec.GetUint8(m, 2); err != nil {
		return a, err
	}
	if a.Capabilities, err = codec.GetUint(m, 3); err != nil {
		return a, err
	}
	if a.Nonce, err = codec.GetBytes(m, 4); err != nil {
		return a, err
	}
	if a.ServerTimeMs, err = codec.GetInt(m, 5); err != nil {
		return a, err
	}
	if a.NeedsPairing, err = codec.GetBool(m, 6); err != nil {
		return a, err
	}
	if a.GroupID, _, err = codec.GetOptionalBytes(m, 7); err != nil {
		return a, err
	}
	if a.EphPub, _, err = codec.GetOptionalBytes(m, 8); err != nil {
		return a, err
	}
	if a.IDPub, _, err = codec.GetOptionalBytes(m, 9); err != nil {
		return a, err
	}
	if err := a.Validate(); err != nil {
		return a, err
	}
	return a, nil
}

func decodeAuth(m map[uint8]any) (Auth, error) {
	var a Auth
	var err error
	if a.Sig, err = codec.GetBytes(m, 1); err != nil {
		return a, err
	}
	if a.SigScheme, err = codec.GetUint8(m, 2); err != nil {
		return a, err
	}
	if err := a.Validate(); err != nil {
		return a, err
	}
	return a, nil
}

func decodeAuthOk(m map[uint8]any) (AuthOk, error) {
	var a AuthOk
	var err error
	if a.Sig, err = codec.GetBytes(m, 1); err != nil {
		return a, err
	}
	if a.SessionID, err = codec.GetBytes(m, 2); err != nil {
		return a, err
	}
	if a.KeyEpoch, err = codec.GetUint32(m, 3); err != nil {
		return a, err
	}
	if err := a.Validate(); err != nil {
		return a, err
	}
	return a, nil
}

func decodeError(m map[uint8]any) (Error, error) {
	var e Error
	code, err := codec.GetUint16(m, 1)
	if err != nil {
		return e, err
	}
	e.Code = protocol.ErrorCode(code)
	if e.Reason, err = codec.GetText(m, 2); err != nil {
		return e, err
	}
	if v, ok := m[3]; ok && v != nil {
		retry, err := codec.AsUint(v)
		if err != nil {
			return e, err
		}
		e.RetryAfterMs = &retry
	}
	if err := e.Validate(); err != nil {
		return e, err
	}
	return e, nil
}

// EncodeBody returns the canonical CBOR bytes of a handshake body. For Hello
// and HelloAck these are exactly the bytes that go into the transcript hash.
func EncodeBody(kind Kind, body any) ([]byte, error) {
	var (
		b   []byte
		err error
	)
	switch kind {
	case KindHello:
		h, ok := body.(Hello)
		if !ok {
			if p, ok2 := body.(*Hello); ok2 && p != nil {
				h, ok = *p, true
			}
		}
		if !ok {
			return nil, fmt.Errorf("%w: body type %T for Hello", ErrBadHandshake, body)
		}
		if err := h.Validate(); err != nil {
			return nil, err
		}
		b, err = h.encode()
	case KindHelloAck:
		a, ok := body.(HelloAck)
		if !ok {
			if p, ok2 := body.(*HelloAck); ok2 && p != nil {
				a, ok = *p, true
			}
		}
		if !ok {
			return nil, fmt.Errorf("%w: body type %T for HelloAck", ErrBadHandshake, body)
		}
		if err := a.Validate(); err != nil {
			return nil, err
		}
		b, err = a.encode()
	case KindAuth:
		a, ok := body.(Auth)
		if !ok {
			if p, ok2 := body.(*Auth); ok2 && p != nil {
				a, ok = *p, true
			}
		}
		if !ok {
			return nil, fmt.Errorf("%w: body type %T for Auth", ErrBadHandshake, body)
		}
		if err := a.Validate(); err != nil {
			return nil, err
		}
		b, err = a.encode()
	case KindAuthOk:
		a, ok := body.(AuthOk)
		if !ok {
			if p, ok2 := body.(*AuthOk); ok2 && p != nil {
				a, ok = *p, true
			}
		}
		if !ok {
			return nil, fmt.Errorf("%w: body type %T for AuthOk", ErrBadHandshake, body)
		}
		if err := a.Validate(); err != nil {
			return nil, err
		}
		b, err = a.encode()
	case KindError:
		e, ok := body.(Error)
		if !ok {
			if p, ok2 := body.(*Error); ok2 && p != nil {
				e, ok = *p, true
			}
		}
		if !ok {
			return nil, fmt.Errorf("%w: body type %T for HandshakeError", ErrBadHandshake, body)
		}
		if err := e.Validate(); err != nil {
			return nil, err
		}
		b, err = e.encode()
	default:
		return nil, fmt.Errorf("%w: unknown kind %d", ErrBadHandshake, kind)
	}
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	return b, nil
}

// Message is a decoded HandshakeMsg wrapper plus its canonical body bytes.
type Message struct {
	Kind    Kind
	Body    any
	bodyRaw []byte
}

// BodyBytes returns the canonical bytes of the body exactly as they appeared
// on the wire. Hello/HelloAck callers feed these to TranscriptHash.
func (m Message) BodyBytes() []byte { return append([]byte(nil), m.bodyRaw...) }

// EncodeMessage wraps a handshake body in HandshakeMsg {1:kind, 2:body}.
func EncodeMessage(kind Kind, body any) ([]byte, error) {
	bodyBytes, err := EncodeBody(kind, body)
	if err != nil {
		return nil, err
	}
	return codec.Encode(map[uint8]any{1: uint8(kind), 2: bodyBytes})
}

// DecodeMessage parses a complete HandshakeMsg payload and validates its body.
func DecodeMessage(data []byte) (Message, error) {
	v, err := codec.Decode(data)
	if err != nil {
		return Message{}, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return Message{}, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	kindByte, err := codec.GetUint8(m, 1)
	if err != nil {
		return Message{}, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	kind := Kind(kindByte)
	if !kind.valid() {
		return Message{}, fmt.Errorf("%w: unknown kind %d", ErrBadHandshake, kind)
	}
	body, err := codec.GetBytes(m, 2)
	if err != nil {
		return Message{}, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	decoded, err := decodeBody(kind, body)
	if err != nil {
		if errors.Is(err, ErrBadHandshake) {
			return Message{}, err
		}
		return Message{}, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	return Message{Kind: kind, Body: decoded, bodyRaw: append([]byte(nil), body...)}, nil
}

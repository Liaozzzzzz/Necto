package handshake

import (
	"bytes"
	"crypto/ed25519"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

var (
	// ErrUnexpectedState means a message was passed in the wrong handshake
	// state (or a previously failed attempt is being reused).
	ErrUnexpectedState = errors.New("handshake: unexpected state")
	// ErrBadSignature means Auth/AuthOk.sig failed verification.
	ErrBadSignature = errors.New("handshake: bad signature")
	// ErrUnknownPeer can be returned (directly or wrapped) by a PeerLookup to
	// say that the device_id is not a trusted member. A server with
	// AllowPairing set accepts such a first-time client only when Hello brings
	// its Ed25519 identity key. A client with AllowUnpaired set uses the same
	// sentinel to accept a server whose identity it does not know yet.
	ErrUnknownPeer = errors.New("handshake: peer is not a known member")
)

// PeerLookup resolves a device_id to its long-term Ed25519 public key. A
// missing/invalid return rejects the handshake. Implementations should answer
// only for trusted, non-revoked members.
type PeerLookup func(deviceID []byte) (ed25519.PublicKey, error)

// Result is the established session material after AuthOk / Auth.
type Result struct {
	PeerDeviceID      []byte
	PeerEd25519Public ed25519.PublicKey
	SessionID         []byte
	KeyEpoch          uint32
	Capabilities      uint64
	NeedsPairing      bool
	Binding           BindingMethod
	Transcript        [32]byte
	C2S               []byte
	S2C               []byte
}

// RemoteError is a decoded HandshakeError message (kind=5).
type RemoteError struct {
	Code         protocol.ErrorCode
	Reason       string
	RetryAfterMs *uint64
}

func (e *RemoteError) Error() string {
	return fmt.Sprintf("handshake: remote error %s: %s", e.Code, e.Reason)
}

func remoteErrorFromMessage(m Message) error {
	if m.Kind != KindError {
		return nil
	}
	e, ok := m.Body.(Error)
	if !ok {
		return fmt.Errorf("%w: malformed HandshakeError body", ErrBadHandshake)
	}
	return &RemoteError{Code: e.Code, Reason: e.Reason, RetryAfterMs: e.RetryAfterMs}
}

// EncodeErrorMessage builds a HandshakeError message for a peer.
func EncodeErrorMessage(code protocol.ErrorCode, reason string, retryAfterMs *uint64) ([]byte, error) {
	return EncodeMessage(KindError, Error{Code: code, Reason: reason, RetryAfterMs: retryAfterMs})
}

func normalizeBindingData(method BindingMethod, data []byte) ([]byte, error) {
	switch method {
	case BindingQUIC:
		if len(data) != 32 {
			return nil, fmt.Errorf("%w: QUIC binding data is %d bytes, want 32", ErrBadHandshake, len(data))
		}
		return append([]byte(nil), data...), nil
	case BindingWSS:
		// The WSS binding's binding_data is always 32 zero bytes; whatever the
		// caller passes for this method is ignored.
		return BindingDataWSS(), nil
	default:
		return nil, fmt.Errorf("%w: unknown binding method 0x%02x", ErrBadHandshake, byte(method))
	}
}

// ClientConfig configures the initiator side of a handshake.
type ClientConfig struct {
	Identity     *identity.Identity
	Binding      BindingMethod
	BindingData  []byte // QUIC: 32-byte TLS exporter; ignored for WSS
	Capabilities uint64
	PeerLookup   PeerLookup
	// AllowUnpaired permits an unknown server, but only when HelloAck says
	// NeedsPairing and carries its Ed25519 identity key. The pairing transcript
	// must still bind that key to the out-of-band invited device_id.
	AllowUnpaired bool
	// AdvertiseIdentity includes Hello.id_pub even though the client will not
	// accept a needs-pairing result. A server that no longer lists this device
	// as a member can then answer HelloAck{needs_pairing:true} instead of
	// dropping the handshake, which gives the client durable evidence that the
	// pairing was dissolved on the far side.
	AdvertiseIdentity bool
	// ExpectedServerID, when non-empty, pins the server device_id from the
	// out-of-band invitation/QR. It is independent of AllowUnpaired.
	ExpectedServerID []byte
	Rand             io.Reader
}

// Client drives the initiator side of the four-message handshake.
type Client struct {
	cfg         ClientConfig
	bindingData []byte
	hello       Hello
	helloBody   []byte
	helloWire   []byte
	ephPriv     []byte

	ack        HelloAck
	serverPub  ed25519.PublicKey
	transcript [32]byte
	c2s        []byte
	s2c        []byte

	state int
}

const (
	clientWaitHelloAck = iota + 1
	clientWaitAuthOk
	clientReady
)

// NewClient creates the client state and its Hello handshake message.
func NewClient(cfg ClientConfig) (*Client, error) {
	if cfg.Identity == nil {
		return nil, fmt.Errorf("%w: nil identity", ErrBadHandshake)
	}
	if err := cfg.Identity.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	if cfg.PeerLookup == nil {
		return nil, fmt.Errorf("%w: nil peer lookup", ErrBadHandshake)
	}
	if len(cfg.ExpectedServerID) != 0 && len(cfg.ExpectedServerID) != ids.DeviceIDSize {
		return nil, fmt.Errorf("%w: expected server device_id is %d bytes", ErrBadHandshake, len(cfg.ExpectedServerID))
	}
	if cfg.Rand == nil {
		return nil, fmt.Errorf("%w: nil random reader", ErrBadHandshake)
	}
	bindingData, err := normalizeBindingData(cfg.Binding, cfg.BindingData)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, 32)
	if _, err := io.ReadFull(cfg.Rand, nonce); err != nil {
		return nil, fmt.Errorf("%w: read client nonce: %v", ErrBadHandshake, err)
	}
	var ephPriv, ephPub []byte
	if cfg.Binding == BindingWSS {
		ephPriv, ephPub, err = crypto.GenerateX25519(cfg.Rand)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
		}
	}
	hello := Hello{
		DeviceID:     cfg.Identity.DeviceID,
		MinVersion:   protocol.ProtocolVersion,
		MaxVersion:   protocol.ProtocolVersion,
		Capabilities: cfg.Capabilities,
		Nonce:        nonce,
		EphPub:       ephPub,
	}
	if cfg.AllowUnpaired || cfg.AdvertiseIdentity {
		hello.IDPub = append(ed25519.PublicKey(nil), cfg.Identity.Ed25519Public...)
	}
	helloBody, err := EncodeBody(KindHello, hello)
	if err != nil {
		return nil, err
	}
	helloWire, err := EncodeMessage(KindHello, hello)
	if err != nil {
		return nil, err
	}
	return &Client{
		cfg: cfg, bindingData: bindingData, hello: hello,
		helloBody: helloBody, helloWire: helloWire, ephPriv: ephPriv,
		state: clientWaitHelloAck,
	}, nil
}

// HelloPayload returns the encoded HandshakeMsg(Hello) to send.
func (c *Client) HelloPayload() []byte { return append([]byte(nil), c.helloWire...) }

// HandleHelloAck processes the server's HelloAck and returns the encoded
// HandshakeMsg(Auth) to send.
func (c *Client) HandleHelloAck(data []byte) ([]byte, error) {
	if c.state != clientWaitHelloAck {
		return nil, ErrUnexpectedState
	}
	m, err := DecodeMessage(data)
	if err != nil {
		return nil, err
	}
	if err := remoteErrorFromMessage(m); err != nil {
		return nil, err
	}
	if m.Kind != KindHelloAck {
		return nil, fmt.Errorf("%w: got %s, want HelloAck", ErrBadHandshake, m.Kind)
	}
	ack, ok := m.Body.(HelloAck)
	if !ok {
		return nil, fmt.Errorf("%w: bad HelloAck body", ErrBadHandshake)
	}
	if err := ValidatePairForBinding(c.cfg.Binding, c.hello, ack); err != nil {
		return nil, err
	}
	if bytes.Equal(ack.DeviceID, c.cfg.Identity.DeviceID) {
		return nil, fmt.Errorf("%w: server device_id equals our own", ErrBadHandshake)
	}
	if len(c.cfg.ExpectedServerID) != 0 && !bytes.Equal(c.cfg.ExpectedServerID, ack.DeviceID) {
		return nil, fmt.Errorf("%w: server device_id does not match the invitation", ErrBadHandshake)
	}
	serverPub, lookupErr := c.cfg.PeerLookup(ack.DeviceID)
	knownServer := lookupErr == nil
	if !knownServer {
		if errors.Is(lookupErr, ErrUnknownPeer) && c.cfg.AllowUnpaired {
			if !ack.NeedsPairing {
				return nil, fmt.Errorf("%w: unknown server did not mark the connection as needing pairing", ErrBadHandshake)
			}
			if len(ack.IDPub) != 32 {
				return nil, fmt.Errorf("%w: unknown server did not send a 32-byte id_pub", ErrBadHandshake)
			}
			serverPub = append(ed25519.PublicKey(nil), ack.IDPub...)
		} else {
			// Keep both sentinels inspectable: callers can distinguish an
			// unknown peer from a malformed lookup error.
			return nil, fmt.Errorf("%w: lookup server: %w", ErrBadHandshake, lookupErr)
		}
	} else if len(ack.IDPub) != 0 && !bytes.Equal(ack.IDPub, serverPub) {
		return nil, fmt.Errorf("%w: HelloAck.id_pub does not match the trusted server key", ErrBadHandshake)
	}
	if len(serverPub) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("%w: server public key has %d bytes", ErrBadHandshake, len(serverPub))
	}
	derived, _ := ids.DeviceID(serverPub)
	if !bytes.Equal(derived, ack.DeviceID) {
		return nil, fmt.Errorf("%w: server public key does not match HelloAck.device_id", ErrBadHandshake)
	}
	transcript, err := TranscriptHash(c.cfg.Binding, c.helloBody, m.BodyBytes(), c.bindingData)
	if err != nil {
		return nil, err
	}
	var ikm []byte
	if c.cfg.Binding == BindingQUIC {
		ikm = c.bindingData
	} else {
		shared, err := crypto.X25519(c.ephPriv, ack.EphPub)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
		}
		ikm = shared
		defer crypto.Wipe(shared)
	}
	c2s, s2c, err := crypto.DeriveSessionKeys(ikm, transcript[:], c.hello.Nonce, ack.Nonce)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	sig, err := c.cfg.Identity.Sign(transcript[:])
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	authWire, err := EncodeMessage(KindAuth, Auth{Sig: sig, SigScheme: 0})
	if err != nil {
		return nil, err
	}
	c.ack = ack
	c.serverPub = append(ed25519.PublicKey(nil), serverPub...)
	c.transcript = transcript
	c.c2s, c.s2c = c2s, s2c
	c.state = clientWaitAuthOk
	if len(c.ephPriv) > 0 {
		crypto.Wipe(c.ephPriv)
		c.ephPriv = nil
	}
	return authWire, nil
}

// HandleAuthOk verifies the server's AuthOk and returns the established
// session material.
func (c *Client) HandleAuthOk(data []byte) (*Result, error) {
	if c.state != clientWaitAuthOk {
		return nil, ErrUnexpectedState
	}
	m, err := DecodeMessage(data)
	if err != nil {
		return nil, err
	}
	if err := remoteErrorFromMessage(m); err != nil {
		return nil, err
	}
	if m.Kind != KindAuthOk {
		return nil, fmt.Errorf("%w: got %s, want AuthOk", ErrBadHandshake, m.Kind)
	}
	ok, ok2 := m.Body.(AuthOk)
	if !ok2 {
		return nil, fmt.Errorf("%w: bad AuthOk body", ErrBadHandshake)
	}
	if !crypto.VerifyEd25519(c.serverPub, c.transcript[:], ok.Sig) {
		return nil, ErrBadSignature
	}
	res := &Result{
		PeerDeviceID:      append([]byte(nil), c.ack.DeviceID...),
		PeerEd25519Public: append(ed25519.PublicKey(nil), c.serverPub...),
		SessionID:         append([]byte(nil), ok.SessionID...),
		KeyEpoch:          ok.KeyEpoch,
		Capabilities:      c.ack.Capabilities,
		NeedsPairing:      c.ack.NeedsPairing,
		Binding:           c.cfg.Binding,
		Transcript:        c.transcript,
		C2S:               append([]byte(nil), c.c2s...),
		S2C:               append([]byte(nil), c.s2c...),
	}
	c.state = clientReady
	return res, nil
}

// ServerConfig configures the responder side of a handshake. One Server value
// is one connection's handshake state.
type ServerConfig struct {
	Identity     *identity.Identity
	Binding      BindingMethod
	BindingData  []byte // QUIC: 32-byte TLS exporter; ignored for WSS
	Capabilities uint64
	GroupID      []byte
	KeyEpoch     uint32
	PeerLookup   PeerLookup
	// PairingPeerLookup is consulted instead of PeerLookup when the client
	// sends Hello.id_pub (the pairing-candidate marker) and AllowPairing is
	// enabled. A hub uses it to treat a revoked member as an unknown pairing
	// candidate after the member clears its binding; the fresh QR invitation
	// and SAS confirmation still authorize re-admission.
	PairingPeerLookup PeerLookup
	// AllowPairing lets an unknown first-time client complete the handshake
	// when Hello carries a valid Ed25519 identity key. The resulting session
	// has NeedsPairing=true and the caller must allow only Pair* / DevList
	// messages until pairing succeeds.
	AllowPairing bool
	Rand         io.Reader
	Now          func() time.Time
}

// Server drives the responder side of the four-message handshake.
type Server struct {
	cfg         ServerConfig
	bindingData []byte
	now         func() time.Time

	hello      Hello
	helloBody  []byte
	ack        HelloAck
	clientPub  ed25519.PublicKey
	ephPriv    []byte
	transcript [32]byte
	c2s        []byte
	s2c        []byte

	state int
}

const (
	serverWaitHello = iota + 1
	serverWaitAuth
	serverReady
)

// NewServer creates the responder state. It waits for HandleHello.
func NewServer(cfg ServerConfig) (*Server, error) {
	if cfg.Identity == nil {
		return nil, fmt.Errorf("%w: nil identity", ErrBadHandshake)
	}
	if err := cfg.Identity.Validate(); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	if cfg.PeerLookup == nil {
		return nil, fmt.Errorf("%w: nil peer lookup", ErrBadHandshake)
	}
	if cfg.Rand == nil {
		return nil, fmt.Errorf("%w: nil random reader", ErrBadHandshake)
	}
	if len(cfg.GroupID) != 0 && len(cfg.GroupID) != ids.GroupIDSize {
		return nil, fmt.Errorf("%w: group_id is %d bytes", ErrBadHandshake, len(cfg.GroupID))
	}
	bindingData, err := normalizeBindingData(cfg.Binding, cfg.BindingData)
	if err != nil {
		return nil, err
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	return &Server{
		cfg: cfg, bindingData: bindingData, now: now, state: serverWaitHello,
	}, nil
}

// HandleHello processes a Hello message and returns the encoded HelloAck.
func (s *Server) HandleHello(data []byte) ([]byte, error) {
	if s.state != serverWaitHello {
		return nil, ErrUnexpectedState
	}
	m, err := DecodeMessage(data)
	if err != nil {
		return nil, err
	}
	if err := remoteErrorFromMessage(m); err != nil {
		return nil, err
	}
	if m.Kind != KindHello {
		return nil, fmt.Errorf("%w: got %s, want Hello", ErrBadHandshake, m.Kind)
	}
	hello, ok := m.Body.(Hello)
	if !ok {
		return nil, fmt.Errorf("%w: bad Hello body", ErrBadHandshake)
	}
	if err := hello.Validate(); err != nil {
		return nil, err
	}
	if hello.MinVersion > protocol.ProtocolVersion || hello.MaxVersion < protocol.ProtocolVersion {
		return nil, fmt.Errorf("%w: no common protocol version", ErrBadHandshake)
	}
	switch s.cfg.Binding {
	case BindingQUIC:
		if len(hello.EphPub) != 0 {
			return nil, fmt.Errorf("%w: eph_pub must be null for QUIC", ErrBadHandshake)
		}
	case BindingWSS:
		if len(hello.EphPub) != 32 {
			return nil, fmt.Errorf("%w: WSS Hello needs 32-byte eph_pub", ErrBadHandshake)
		}
	}
	if bytes.Equal(hello.DeviceID, s.cfg.Identity.DeviceID) {
		return nil, fmt.Errorf("%w: client device_id equals our own", ErrBadHandshake)
	}
	lookup := s.cfg.PeerLookup
	if s.cfg.AllowPairing && len(hello.IDPub) != 0 && s.cfg.PairingPeerLookup != nil {
		lookup = s.cfg.PairingPeerLookup
	}
	clientPub, lookupErr := lookup(hello.DeviceID)
	needsPairing := false
	if lookupErr != nil {
		if errors.Is(lookupErr, ErrUnknownPeer) && s.cfg.AllowPairing {
			if len(hello.IDPub) != 32 {
				return nil, fmt.Errorf("%w: first-time client must send a 32-byte Hello.id_pub", ErrBadHandshake)
			}
			clientPub = append(ed25519.PublicKey(nil), hello.IDPub...)
			needsPairing = true
		} else {
			return nil, fmt.Errorf("%w: lookup client: %w", ErrBadHandshake, lookupErr)
		}
	} else if len(hello.IDPub) != 0 && !bytes.Equal(hello.IDPub, clientPub) {
		return nil, fmt.Errorf("%w: Hello.id_pub does not match the trusted client key", ErrBadHandshake)
	}
	if len(clientPub) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("%w: client public key has %d bytes", ErrBadHandshake, len(clientPub))
	}
	derived, _ := ids.DeviceID(clientPub)
	if !bytes.Equal(derived, hello.DeviceID) {
		return nil, fmt.Errorf("%w: client public key does not match Hello.device_id", ErrBadHandshake)
	}
	nonce := make([]byte, 32)
	if _, err := io.ReadFull(s.cfg.Rand, nonce); err != nil {
		return nil, fmt.Errorf("%w: read server nonce: %v", ErrBadHandshake, err)
	}
	var ephPriv, ephPub []byte
	if s.cfg.Binding == BindingWSS {
		ephPriv, ephPub, err = crypto.GenerateX25519(s.cfg.Rand)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
		}
	}
	ack := HelloAck{
		DeviceID:      s.cfg.Identity.DeviceID,
		ChosenVersion: protocol.ProtocolVersion,
		Capabilities:  s.cfg.Capabilities,
		Nonce:         nonce,
		ServerTimeMs:  s.now().UnixMilli(),
		NeedsPairing:  needsPairing,
		GroupID:       s.cfg.GroupID,
		EphPub:        ephPub,
	}
	if needsPairing {
		ack.IDPub = append(ed25519.PublicKey(nil), s.cfg.Identity.Ed25519Public...)
	}
	if err := ValidatePairForBinding(s.cfg.Binding, hello, ack); err != nil {
		return nil, err
	}
	ackBody, err := EncodeBody(KindHelloAck, ack)
	if err != nil {
		return nil, err
	}
	transcript, err := TranscriptHash(s.cfg.Binding, m.BodyBytes(), ackBody, s.bindingData)
	if err != nil {
		return nil, err
	}
	var ikm []byte
	if s.cfg.Binding == BindingQUIC {
		ikm = s.bindingData
	} else {
		shared, err := crypto.X25519(ephPriv, hello.EphPub)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
		}
		ikm = shared
		defer crypto.Wipe(shared)
	}
	c2s, s2c, err := crypto.DeriveSessionKeys(ikm, transcript[:], hello.Nonce, ack.Nonce)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	ackWire, err := EncodeMessage(KindHelloAck, ack)
	if err != nil {
		return nil, err
	}
	s.hello = hello
	s.helloBody = m.BodyBytes()
	s.ack = ack
	s.clientPub = append(ed25519.PublicKey(nil), clientPub...)
	s.ephPriv = ephPriv
	s.transcript = transcript
	s.c2s, s.s2c = c2s, s2c
	s.state = serverWaitAuth
	return ackWire, nil
}

// HandleAuth verifies the client's Auth message and returns the encoded
// HelloAck/AuthOk payload plus the established session material.
func (s *Server) HandleAuth(data []byte) ([]byte, *Result, error) {
	if s.state != serverWaitAuth {
		return nil, nil, ErrUnexpectedState
	}
	m, err := DecodeMessage(data)
	if err != nil {
		return nil, nil, err
	}
	if err := remoteErrorFromMessage(m); err != nil {
		return nil, nil, err
	}
	if m.Kind != KindAuth {
		return nil, nil, fmt.Errorf("%w: got %s, want Auth", ErrBadHandshake, m.Kind)
	}
	auth, ok := m.Body.(Auth)
	if !ok {
		return nil, nil, fmt.Errorf("%w: bad Auth body", ErrBadHandshake)
	}
	if !crypto.VerifyEd25519(s.clientPub, s.transcript[:], auth.Sig) {
		return nil, nil, ErrBadSignature
	}
	sessionID := make([]byte, 16)
	if _, err := io.ReadFull(s.cfg.Rand, sessionID); err != nil {
		return nil, nil, fmt.Errorf("%w: read session id: %v", ErrBadHandshake, err)
	}
	sig, err := s.cfg.Identity.Sign(s.transcript[:])
	if err != nil {
		return nil, nil, fmt.Errorf("%w: %v", ErrBadHandshake, err)
	}
	authOK := AuthOk{Sig: sig, SessionID: sessionID, KeyEpoch: s.cfg.KeyEpoch}
	wire, err := EncodeMessage(KindAuthOk, authOK)
	if err != nil {
		return nil, nil, err
	}
	res := &Result{
		PeerDeviceID:      append([]byte(nil), s.hello.DeviceID...),
		PeerEd25519Public: append(ed25519.PublicKey(nil), s.clientPub...),
		SessionID:         append([]byte(nil), sessionID...),
		KeyEpoch:          s.cfg.KeyEpoch,
		Capabilities:      s.hello.Capabilities,
		NeedsPairing:      s.ack.NeedsPairing,
		Binding:           s.cfg.Binding,
		Transcript:        s.transcript,
		C2S:               append([]byte(nil), s.c2s...),
		S2C:               append([]byte(nil), s.s2c...),
	}
	s.state = serverReady
	if len(s.ephPriv) > 0 {
		crypto.Wipe(s.ephPriv)
		s.ephPriv = nil
	}
	return wire, res, nil
}

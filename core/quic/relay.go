package quic

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/session"
)

// A relay circuit is:
//
//	A --(outer QUIC, exporter)--> NAS <--(outer QUIC, exporter)-- B
//
// Both outer legs authenticate an active member to the NAS. After RELAY_OPEN /
// RELAY_OPENED, the NAS blindly forwards opaque RELAY_DATA frames. Those carry
// a second necto handshake between A and B using the ephemeral-X25519 binding
// (BindingWSS, 0x02), because the two devices do not share a TLS exporter.

// RelayDialConfig pins the NAS and the target device for a relay connection.
type RelayDialConfig struct {
	Identity         *identity.Identity
	ServerDeviceID   []byte
	ServerPublicKey  ed25519.PublicKey
	TargetDeviceID   []byte
	TargetPublicKey  ed25519.PublicKey
	Capabilities     uint64
	Rand             io.Reader
	HandshakeTimeout time.Duration
	Now              func() time.Time
}

// RelayListenerConfig pins the NAS for a relay listener and supplies the local
// membership material needed by the inner handshake.
type RelayListenerConfig struct {
	Identity        *identity.Identity
	ServerDeviceID  []byte
	ServerPublicKey ed25519.PublicKey
	// PeerLookup resolves the initiator's trusted Ed25519 key. Only active
	// members should be returned; the inner Auth signature is still verified.
	PeerLookup       handshake.PeerLookup
	Capabilities     uint64
	GroupID           []byte
	KeyEpoch         uint32
	Rand             io.Reader
	HandshakeTimeout time.Duration
	Now              func() time.Time
}

func lookupOne(want []byte, pub ed25519.PublicKey) handshake.PeerLookup {
	return func(got []byte) (ed25519.PublicKey, error) {
		if !bytes.Equal(got, want) || len(pub) != ed25519.PublicKeySize {
			return nil, handshake.ErrUnknownPeer
		}
		return append(ed25519.PublicKey(nil), pub...), nil
	}
}

func outerRelayClient(ctx context.Context, endpoint string, identity *identity.Identity, serverID []byte,
	serverPub ed25519.PublicKey, capabilities uint64, random io.Reader, timeout time.Duration, now func() time.Time) (*Client, error) {
	if len(serverID) != ids.DeviceIDSize || len(serverPub) != ed25519.PublicKeySize {
		return nil, errors.New("quic: relay requires the NAS device id and public key")
	}
	if now == nil {
		now = time.Now
	}
	return Dial(ctx, endpoint, ClientConfig{
		Identity: identity, PeerLookup: lookupOne(serverID, serverPub),
		ExpectedServerID: serverID, Capabilities: capabilities,
		Rand: random, HandshakeTimeout: timeout, Now: now, ALPN: RelayALPN,
	})
}

// DialRelay opens a dedicated QUIC relay connection to the NAS, asks it to
// pair with targetDevice, then authenticates the target end to end over the
// opaque relay frames. The returned client has the same message API as a
// normal QUIC client; callers use it exactly like a direct peer transport.
func DialRelay(ctx context.Context, endpoint string, cfg RelayDialConfig) (*Client, error) {
	if cfg.Identity == nil {
		return nil, errors.New("quic: relay identity is required")
	}
	if len(cfg.TargetDeviceID) != ids.DeviceIDSize || len(cfg.TargetPublicKey) != ed25519.PublicKeySize {
		return nil, errors.New("quic: relay target device id and public key are required")
	}
	if cfg.Rand == nil {
		cfg.Rand = rand.Reader
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	capabilities := cfg.Capabilities
	if capabilities == 0 {
		capabilities = uint64(protocol.CapText | protocol.CapFileDrop | protocol.CapManifest | protocol.CapRelay)
	}
	outer, err := outerRelayClient(ctx, endpoint, cfg.Identity, cfg.ServerDeviceID, cfg.ServerPublicKey,
		capabilities, cfg.Rand, cfg.HandshakeTimeout, cfg.Now)
	if err != nil {
		return nil, fmt.Errorf("quic: relay outer handshake: %w", err)
	}
	success := false
	defer func() {
		if !success {
			_ = outer.Close()
		}
	}()

	streamID := randomRelayStreamID(cfg.Rand)
	if streamID == 0 {
		streamID = 1
	}
	openPayload, err := (frame.RelayOpen{TargetDevice: cfg.TargetDeviceID, StreamID: streamID}).Encode()
	if err != nil {
		return nil, err
	}
	if err := outer.writePlain(frame.Frame{Type: frame.TypeRelayOpen, Payload: openPayload}); err != nil {
		return nil, err
	}
	deadline := cfg.Now().Add(configuredTimeout(cfg.HandshakeTimeout))
	_ = outer.SetReadDeadline(deadline)
	for {
		f, err := outer.readPlainFrame()
		if err != nil {
			return nil, fmt.Errorf("quic: read RELAY_OPENED: %w", err)
		}
		if f.Type != frame.TypeRelayOpened {
			continue
		}
		opened, err := frame.DecodeRelayOpened(f.Payload)
		if err != nil {
			return nil, err
		}
		if opened.StreamID != streamID {
			continue
		}
		if !opened.OK {
			reason := "relay rejected"
			if opened.Reason != nil {
				reason = *opened.Reason
			}
			return nil, fmt.Errorf("quic: NAS relay rejected: %s", reason)
		}
		break
	}
	_ = outer.SetReadDeadline(time.Time{})

	rt := &relayFrameTransport{outer: outer}
	hs, err := handshake.NewClient(handshake.ClientConfig{
		Identity: cfg.Identity, Binding: handshake.BindingWSS,
		Capabilities: capabilities, PeerLookup: lookupOne(cfg.TargetDeviceID, cfg.TargetPublicKey),
		ExpectedServerID: cfg.TargetDeviceID, Rand: cfg.Rand,
	})
	if err != nil {
		return nil, fmt.Errorf("quic: create relay peer handshake: %w", err)
	}
	deadline = cfg.Now().Add(configuredTimeout(cfg.HandshakeTimeout))
	if err := rt.SetReadDeadline(deadline); err != nil {
		return nil, err
	}
	if err := rt.WriteFrame(frame.Frame{Type: frame.TypeHandshake, Payload: hs.HelloPayload()}); err != nil {
		return nil, err
	}
	ack, err := rt.ReadFrame()
	if err != nil {
		return nil, fmt.Errorf("quic: relay peer HelloAck: %w", err)
	}
	if ack.Type != frame.TypeHandshake {
		return nil, fmt.Errorf("%w: relay peer expected HANDSHAKE(HelloAck), got %s", ErrUnexpectedFrame, ack.Type)
	}
	auth, err := hs.HandleHelloAck(ack.Payload)
	if err != nil {
		return nil, err
	}
	if err := rt.WriteFrame(frame.Frame{Type: frame.TypeHandshake, Payload: auth}); err != nil {
		return nil, err
	}
	ok, err := rt.ReadFrame()
	if err != nil {
		return nil, fmt.Errorf("quic: relay peer AuthOk: %w", err)
	}
	if ok.Type != frame.TypeHandshake {
		return nil, fmt.Errorf("%w: relay peer expected HANDSHAKE(AuthOk), got %s", ErrUnexpectedFrame, ok.Type)
	}
	res, err := hs.HandleAuthOk(ok.Payload)
	if err != nil {
		return nil, err
	}
	if !bytes.Equal(res.PeerDeviceID, cfg.TargetDeviceID) {
		return nil, errors.New("quic: relay peer identity differs from the requested target")
	}
	if err := rt.SetReadDeadline(time.Time{}); err != nil {
		return nil, err
	}
	sess, err := session.NewClient(res.C2S, res.S2C)
	if err != nil {
		return nil, err
	}
	success = true
	return &Client{
		conn: outer.conn, tr: &relayStreamTransport{relay: rt}, sess: sess, res: res,
		selfID: append([]byte(nil), cfg.Identity.DeviceID...), random: cfg.Rand,
	}, nil
}

// RelayListener waits for incoming relay requests that the NAS routed to this
// device. It owns one dedicated relay connection; after Accept the connection
// becomes the accepted peer session and the caller should create a fresh
// listener to remain reachable.
type RelayListener struct {
	outer *Client
	cfg   RelayListenerConfig
}

// ListenRelay registers as the target side of the NAS relay.
func ListenRelay(ctx context.Context, endpoint string, cfg RelayListenerConfig) (*RelayListener, error) {
	if cfg.Identity == nil || cfg.PeerLookup == nil {
		return nil, errors.New("quic: relay listener identity and peer lookup are required")
	}
	if cfg.Rand == nil {
		cfg.Rand = rand.Reader
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	capabilities := cfg.Capabilities
	if capabilities == 0 {
		capabilities = uint64(protocol.CapText | protocol.CapFileDrop | protocol.CapManifest | protocol.CapRelay)
	}
	outer, err := outerRelayClient(ctx, endpoint, cfg.Identity, cfg.ServerDeviceID, cfg.ServerPublicKey,
		capabilities, cfg.Rand, cfg.HandshakeTimeout, cfg.Now)
	if err != nil {
		return nil, fmt.Errorf("quic: relay listener outer handshake: %w", err)
	}
	payload, err := (frame.RelayOpen{
		TargetDevice: append([]byte(nil), cfg.Identity.DeviceID...), StreamID: 0,
	}).Encode()
	if err != nil {
		_ = outer.Close()
		return nil, err
	}
	if err := outer.writePlain(frame.Frame{Type: frame.TypeRelayOpen, Payload: payload}); err != nil {
		_ = outer.Close()
		return nil, err
	}
	_ = outer.SetReadDeadline(cfg.Now().Add(configuredTimeout(cfg.HandshakeTimeout)))
	f, err := outer.readPlainFrame()
	if err != nil {
		_ = outer.Close()
		return nil, fmt.Errorf("quic: read relay listener registration: %w", err)
	}
	if f.Type != frame.TypeRelayOpened {
		_ = outer.Close()
		return nil, fmt.Errorf("%w: relay listener expected RELAY_OPENED, got %s", ErrUnexpectedFrame, f.Type)
	}
	opened, err := frame.DecodeRelayOpened(f.Payload)
	if err != nil || !opened.OK || opened.StreamID != 0 {
		_ = outer.Close()
		if err != nil {
			return nil, err
		}
		return nil, errors.New("quic: NAS rejected relay listener registration")
	}
	_ = outer.SetReadDeadline(time.Time{})
	return &RelayListener{outer: outer, cfg: cfg}, nil
}

// Accept waits for the next relay request and completes its end-to-end
// handshake. The returned client is a server-role necto peer.
func (l *RelayListener) Accept(ctx context.Context) (*Client, error) {
	if l == nil || l.outer == nil {
		return nil, errors.New("quic: nil relay listener")
	}
	accepted := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = l.outer.Close()
		case <-accepted:
		}
	}()
	f, err := l.outer.readPlainFrame()
	if err != nil {
		return nil, fmt.Errorf("quic: wait for relay open: %w", err)
	}
	open, err := frame.DecodeRelayOpen(f.Payload)
	if f.Type != frame.TypeRelayOpen || err != nil {
		return nil, errors.New("quic: listener expected RELAY_OPEN")
	}
	close(accepted)
	if bytes.Equal(open.TargetDevice, l.cfg.Identity.DeviceID) || open.StreamID == 0 {
		return nil, errors.New("quic: malformed relay offer")
	}
	okPayload, err := (frame.RelayOpened{StreamID: open.StreamID, OK: true}).Encode()
	if err != nil {
		return nil, err
	}
	if err := l.outer.writePlain(frame.Frame{Type: frame.TypeRelayOpened, Payload: okPayload}); err != nil {
		return nil, err
	}
	rt := &relayFrameTransport{outer: l.outer}
	hs, err := handshake.NewServer(handshake.ServerConfig{
		Identity: l.cfg.Identity, Binding: handshake.BindingWSS, Capabilities: l.cfg.Capabilities,
		GroupID: l.cfg.GroupID, KeyEpoch: l.cfg.KeyEpoch, PeerLookup: l.cfg.PeerLookup,
		AllowPairing: false, Rand: l.cfg.Rand, Now: l.cfg.Now,
	})
	if err != nil {
		return nil, err
	}
	_ = rt.SetReadDeadline(l.cfg.Now().Add(configuredTimeout(l.cfg.HandshakeTimeout)))
	hello, err := rt.ReadFrame()
	if err != nil {
		return nil, fmt.Errorf("quic: relay peer Hello: %w", err)
	}
	if hello.Type != frame.TypeHandshake {
		return nil, errors.New("quic: relay inner first frame must be HANDSHAKE")
	}
	ack, err := hs.HandleHello(hello.Payload)
	if err != nil {
		return nil, err
	}
	if err := rt.WriteFrame(frame.Frame{Type: frame.TypeHandshake, Payload: ack}); err != nil {
		return nil, err
	}
	auth, err := rt.ReadFrame()
	if err != nil {
		return nil, fmt.Errorf("quic: relay peer Auth: %w", err)
	}
	if auth.Type != frame.TypeHandshake {
		return nil, errors.New("quic: relay inner second frame must be HANDSHAKE(Auth)")
	}
	authOK, res, err := hs.HandleAuth(auth.Payload)
	if err != nil {
		return nil, err
	}
	if err := rt.WriteFrame(frame.Frame{Type: frame.TypeHandshake, Payload: authOK}); err != nil {
		return nil, err
	}
	if !bytes.Equal(res.PeerDeviceID, open.TargetDevice) {
		// open.TargetDevice from the NAS is the initiator id. Compare with the
		// authenticated inner peer below; the NAS-supplied hint must agree.
		return nil, errors.New("quic: relay peer identity differs from the relay offer")
	}
	_ = rt.SetReadDeadline(time.Time{})
	sess, err := session.NewServer(res.C2S, res.S2C)
	if err != nil {
		return nil, err
	}
	l.outer = nil
	return &Client{
		conn: rt.outer.conn, tr: &relayStreamTransport{relay: rt}, sess: sess, res: res,
		selfID: append([]byte(nil), l.cfg.Identity.DeviceID...), random: l.cfg.Rand,
	}, nil
}

// Close releases a listener that has not accepted a relay yet.
func (l *RelayListener) Close() error {
	if l == nil || l.outer == nil {
		return nil
	}
	err := l.outer.Close()
	l.outer = nil
	return err
}

type relayFrameTransport struct {
	outer *Client
}

func (t *relayFrameTransport) WriteFrame(f frame.Frame) error {
	inner, err := frame.EncodeFrame(f)
	if err != nil {
		return err
	}
	return t.outer.writePlain(frame.Frame{Type: frame.TypeRelayData, Payload: inner})
}

func (t *relayFrameTransport) ReadFrame() (frame.Frame, error) {
	for {
		f, err := t.outer.readPlainFrame()
		if err != nil {
			return frame.Frame{}, err
		}
		switch f.Type {
		case frame.TypeRelayData:
			return frame.DecodeFrame(f.Payload)
		case frame.TypeClose:
			return frame.Frame{}, io.EOF
		default:
			// RELAY_OPENED and future extension frames are not part of the
			// inner stream; skip them while waiting for relayed frames.
		}
	}
}

func (t *relayFrameTransport) SetReadDeadline(deadline time.Time) error {
	return t.outer.tr.SetReadDeadline(deadline)
}

func (t *relayFrameTransport) SetWriteDeadline(deadline time.Time) error {
	return t.outer.tr.SetWriteDeadline(deadline)
}

func (t *relayFrameTransport) Close() error {
	return t.outer.tr.Close()
}

// relayStreamTransport adapts the relay inner frame transport to the
// streamTransport methods used by Client. Client.Close writes a final CLOSE
// frame through it, then closes the QUIC connection.
type relayStreamTransport struct {
	relay *relayFrameTransport
}

func (t *relayStreamTransport) ReadFrame() (frame.Frame, error) { return t.relay.ReadFrame() }
func (t *relayStreamTransport) WriteFrame(f frame.Frame) error  { return t.relay.WriteFrame(f) }
func (t *relayStreamTransport) SetReadDeadline(d time.Time) error {
	return t.relay.SetReadDeadline(d)
}
func (t *relayStreamTransport) SetWriteDeadline(d time.Time) error {
	return t.relay.SetWriteDeadline(d)
}
func (t *relayStreamTransport) Close() error { return t.relay.Close() }

func (c *Client) readPlainFrame() (frame.Frame, error) {
	c.readMu.Lock()
	defer c.readMu.Unlock()
	return c.tr.ReadFrame()
}

func randomRelayStreamID(random io.Reader) uint64 {
	var buf [8]byte
	if _, err := io.ReadFull(random, buf[:]); err != nil {
		return 0
	}
	var v uint64
	for _, b := range buf {
		v = v<<8 | uint64(b)
	}
	if v == 0 {
		return 1
	}
	return v
}

func configuredTimeout(d time.Duration) time.Duration {
	if d <= 0 {
		return 5 * time.Second
	}
	return d
}

package quic

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"time"

	quicgo "github.com/quic-go/quic-go"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/session"
)

// PeerServerConfig configures an inbound LAN peer listener. Unlike Listen,
// which serves NAS hub sessions, this listener authenticates another active
// device directly and returns a peer session without involving the NAS.
type PeerServerConfig struct {
	ListenAddr string
	// Identity is the local device identity. The listener proves possession of
	// it during the same four-message handshake as a normal member session.
	Identity *identity.Identity
	// Capabilities is the local direct-peer capability set. Zero selects the
	// protocol defaults used by Dial.
	Capabilities uint64
	GroupID       []byte
	KeyEpoch     uint32
	// PeerLookup must only return active members of the same device group.
	PeerLookup handshake.PeerLookup
	// AllowPairing lets an unknown device complete the handshake with
	// NeedsPairing set. Such a session may only exchange Pair* controls
	// (enforced by the session layer); the caller decides whether an active
	// invitation exists before accepting its PairHello.
	AllowPairing     bool
	Rand             io.Reader
	Now              func() time.Time
	HandshakeTimeout time.Duration
	IdleTimeout      time.Duration
	KeepAlive        time.Duration
}

// PeerServer accepts direct QUIC sessions from already-paired devices. It only
// advertises an address through the caller's mDNS record; every connection is
// still authenticated and pinned by the necto handshake.
type PeerServer struct {
	cfg      PeerServerConfig
	listener *quicgo.Listener
}

// ListenPeer opens a direct-peer QUIC listener and returns its UDP address.
// The caller must close the server when the device leaves the paired runtime.
func ListenPeer(cfg PeerServerConfig) (*PeerServer, string, error) {
	if cfg.Identity == nil {
		return nil, "", errors.New("quic: peer listener identity is required")
	}
	if cfg.PeerLookup == nil {
		return nil, "", errors.New("quic: peer listener peer lookup is required")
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
	cfg.Capabilities = capabilities
	addr := cfg.ListenAddr
	if addr == "" {
		addr = ":0"
	}
	if _, _, err := net.SplitHostPort(addr); err != nil {
		return nil, "", fmt.Errorf("quic: peer listen address: %w", err)
	}
	tlsConfig, err := selfSignedTLS()
	if err != nil {
		return nil, "", fmt.Errorf("quic: create peer TLS identity: %w", err)
	}
	idle := cfg.IdleTimeout
	if idle <= 0 {
		idle = 60 * time.Second
	}
	heartbeat := cfg.KeepAlive
	if heartbeat <= 0 {
		heartbeat = 20 * time.Second
	}
	listener, err := quicgo.ListenAddr(addr, tlsConfig, &quicgo.Config{
		HandshakeIdleTimeout:  5 * time.Second,
		MaxIdleTimeout:        idle,
		KeepAlivePeriod:       heartbeat,
		MaxIncomingStreams:    4,
		MaxIncomingUniStreams: 0,
	})
	if err != nil {
		return nil, "", fmt.Errorf("quic: listen for LAN peers on %s: %w", addr, err)
	}
	return &PeerServer{cfg: cfg, listener: listener}, listener.Addr().String(), nil
}

// Addr returns the bound UDP address.
func (s *PeerServer) Addr() net.Addr { return s.listener.Addr() }

// Close stops accepting new LAN peers. Existing sessions are owned by the
// caller and must be closed by it.
func (s *PeerServer) Close() error {
	if s == nil || s.listener == nil {
		return nil
	}
	return s.listener.Close()
}

// Accept waits for one LAN peer, completes the direct necto handshake, and
// returns a ready peer session. The returned client is authenticated as an
// active member by PeerLookup; no pairing is allowed on this path.
func (s *PeerServer) Accept(ctx context.Context) (*Client, error) {
	if s == nil || s.listener == nil {
		return nil, errors.New("quic: nil peer listener")
	}
	conn, err := s.listener.Accept(ctx)
	if err != nil {
		return nil, err
	}
	success := false
	defer func() {
		if !success {
			_ = conn.CloseWithError(0, "peer handshake failed")
		}
	}()

	timeout := s.cfg.HandshakeTimeout
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	select {
	case <-conn.HandshakeComplete():
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(timeout):
		return nil, errors.New("quic: peer TLS handshake timed out")
	}
	state := conn.ConnectionState()
	if state.TLS.NegotiatedProtocol != ALPN {
		return nil, fmt.Errorf("quic: peer negotiated ALPN %q, want %q", state.TLS.NegotiatedProtocol, ALPN)
	}
	exporter, err := state.TLS.ExportKeyingMaterial(exporterLabel, nil, 32)
	if err != nil {
		return nil, fmt.Errorf("quic: peer exporter: %w", err)
	}
	streamCtx, cancelStream := context.WithTimeout(ctx, timeout)
	stream, err := conn.AcceptStream(streamCtx)
	cancelStream()
	if err != nil {
		return nil, fmt.Errorf("quic: accept peer stream: %w", err)
	}
	tr := newStreamTransport(stream)
	deadline := s.cfg.Now().Add(timeout)
	if err := tr.SetReadDeadline(deadline); err != nil {
		return nil, err
	}
	hs, err := handshake.NewServer(handshake.ServerConfig{
		Identity: s.cfg.Identity, Binding: handshake.BindingQUIC, BindingData: exporter,
		Capabilities: s.cfg.Capabilities, GroupID: s.cfg.GroupID, KeyEpoch: s.cfg.KeyEpoch,
		PeerLookup: s.cfg.PeerLookup, AllowPairing: s.cfg.AllowPairing,
		Rand: s.cfg.Rand, Now: s.cfg.Now,
	})
	if err != nil {
		return nil, fmt.Errorf("quic: create peer handshake: %w", err)
	}
	hello, err := tr.ReadFrame()
	if err != nil {
		return nil, fmt.Errorf("quic: read peer Hello: %w", err)
	}
	if hello.Type != frame.TypeHandshake {
		return nil, errors.New("quic: peer first frame must be HANDSHAKE(Hello)")
	}
	ack, err := hs.HandleHello(hello.Payload)
	if err != nil {
		return nil, err
	}
	if err := writeFrame(tr, frame.Frame{Type: frame.TypeHandshake, Payload: ack}); err != nil {
		return nil, err
	}
	auth, err := tr.ReadFrame()
	if err != nil {
		return nil, fmt.Errorf("quic: read peer Auth: %w", err)
	}
	if auth.Type != frame.TypeHandshake {
		return nil, errors.New("quic: peer second frame must be HANDSHAKE(Auth)")
	}
	authOK, res, err := hs.HandleAuth(auth.Payload)
	if err != nil {
		return nil, err
	}
	if err := writeFrame(tr, frame.Frame{Type: frame.TypeHandshake, Payload: authOK}); err != nil {
		return nil, err
	}
	if res.NeedsPairing && !s.cfg.AllowPairing {
		return nil, errors.New("quic: LAN peer is not paired")
	}
	_ = tr.SetReadDeadline(time.Time{})
	sess, err := session.NewServer(res.C2S, res.S2C)
	if err != nil {
		return nil, err
	}
	success = true
	return &Client{
		conn: conn, tr: tr, sess: sess, res: res,
		selfID: append([]byte(nil), s.cfg.Identity.DeviceID...), random: s.cfg.Rand,
	}, nil
}

// Package quic implements the necto/1 QUIC binding. TLS is self-signed and
// untrusted; the application handshake authenticates the NAS identity and the
// "necto/1/bind" TLS exporter binds the exact channel.
package quic

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"time"

	quicgo "github.com/quic-go/quic-go"

	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/wss"
)

const exporterLabel = "necto/1/bind"

// ServerConfig configures the NAS QUIC listener.
type ServerConfig struct {
	// ListenAddr is a UDP host:port. Empty host means all interfaces; port 0
	// asks the OS for an ephemeral port (advertised via mDNS).
	ListenAddr string
	Handler    *wss.Server
	Logger     *slog.Logger
	// IdleTimeout defaults to 60 s; keepalive defaults to 20 s.
	IdleTimeout time.Duration
	Heartbeat   time.Duration
}

// Server listens for devices and feeds each authenticated stream into the
// shared WSS hub session manager, so online presence and broadcasts span both
// transports.
type Server struct {
	cfg      ServerConfig
	listener *quicgo.Listener
	logger   *slog.Logger
}

// Listen opens the UDP listener and returns the server plus the actual
// host:port (useful when ListenAddr uses port 0).
func Listen(cfg ServerConfig) (*Server, string, error) {
	if cfg.Handler == nil {
		return nil, "", errors.New("quic: handler is required")
	}
	addr := cfg.ListenAddr
	if addr == "" {
		addr = ":0"
	}
	if _, _, err := net.SplitHostPort(addr); err != nil {
		return nil, "", fmt.Errorf("quic: listen address: %w", err)
	}
	tlsConfig, err := selfSignedTLS()
	if err != nil {
		return nil, "", fmt.Errorf("quic: create TLS identity: %w", err)
	}
	idle := cfg.IdleTimeout
	if idle <= 0 {
		idle = 60 * time.Second
	}
	heartbeat := cfg.Heartbeat
	if heartbeat <= 0 {
		heartbeat = 20 * time.Second
	}
	qcfg := &quicgo.Config{
		HandshakeIdleTimeout:  5 * time.Second,
		MaxIdleTimeout:        idle,
		KeepAlivePeriod:       heartbeat,
		MaxIncomingStreams:    4,
		MaxIncomingUniStreams: 0,
	}
	listener, err := quicgo.ListenAddr(addr, tlsConfig, qcfg)
	if err != nil {
		return nil, "", fmt.Errorf("quic: listen %s: %w", addr, err)
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	return &Server{cfg: cfg, listener: listener, logger: logger}, listener.Addr().String(), nil
}

// Addr returns the bound UDP address.
func (s *Server) Addr() net.Addr { return s.listener.Addr() }

// Serve accepts QUIC connections until ctx is cancelled or the listener
// fails. Each connection is handled on its own goroutine.
func (s *Server) Serve(ctx context.Context) error {
	for {
		conn, err := s.listener.Accept(ctx)
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return nil
			}
			return err
		}
		go s.handleConn(ctx, conn)
	}
}

// Close stops accepting new connections. Existing connections observe their
// context cancellation from the owner.
func (s *Server) Close() error { return s.listener.Close() }

func (s *Server) handleConn(ctx context.Context, conn *quicgo.Conn) {
	select {
	case <-conn.HandshakeComplete():
	case <-ctx.Done():
		_ = conn.CloseWithError(0, "server shutting down")
		return
	case <-time.After(10 * time.Second):
		_ = conn.CloseWithError(1, "handshake timeout")
		return
	}
	state := conn.ConnectionState()
	alpn := state.TLS.NegotiatedProtocol
	if alpn != ALPN && alpn != RelayALPN {
		_ = conn.CloseWithError(2, "unsupported ALPN")
		return
	}
	exporter, err := state.TLS.ExportKeyingMaterial(exporterLabel, nil, 32)
	if err != nil {
		s.logger.Debug("quic exporter failed", "error", err)
		_ = conn.CloseWithError(3, "exporter unavailable")
		return
	}
	stream, err := conn.AcceptStream(ctx)
	if err != nil {
		_ = conn.CloseWithError(4, "no control stream")
		return
	}
	connCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		select {
		case <-connCtx.Done():
			_ = conn.CloseWithError(0, "bye")
		case <-conn.Context().Done():
		}
	}()
	tr := newStreamTransport(stream)
	if alpn == RelayALPN {
		err = s.cfg.Handler.ServeRelayFrameTransport(connCtx, tr, handshake.BindingQUIC, exporter)
	} else {
		err = s.cfg.Handler.ServeFrameTransport(connCtx, tr, handshake.BindingQUIC, exporter)
	}
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, context.Canceled) && connCtx.Err() == nil {
		s.logger.Debug("quic connection ended", "remote", conn.RemoteAddr().String(), "error", err)
	}
	cancel()
	_ = conn.CloseWithError(0, "bye")
}

// TLSConfigForTest is only for package tests; production clients use
// InsecureSkipVerify and authenticate at the application layer.
func tlsConfigForClient(alpn string) *tls.Config {
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // app-layer Ed25519 + exporter binding
		NextProtos:         []string{alpn},
	}
}

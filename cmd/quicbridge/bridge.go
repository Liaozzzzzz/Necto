// Package main contains the necto QUIC transport bridge: a deliberately thin
// wrapper around quic-go's dial/listen/stream/exporter primitives. It knows
// nothing about necto frames, handshakes, envelopes or clipboard content.
//
// The Go API below is what the C ABI (exports.go) and the in-process tests use.
// Every resource is addressed by an opaque uint64 handle assigned by Bridge.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"strings"
	"sync"
	"time"

	quicgo "github.com/quic-go/quic-go"
)

var (
	// ErrBadHandle is returned when a handle is unknown or already closed.
	ErrBadHandle = errors.New("quicbridge: bad or closed handle")
	// ErrBadALPN is returned when the caller requests an invalid ALPN token.
	ErrBadALPN = errors.New("quicbridge: ALPN token must be non-empty and at most 255 bytes")
	// ErrHandshakeTimeout is returned when a QUIC handshake does not finish in
	// the caller's deadline.
	ErrHandshakeTimeout = errors.New("quicbridge: QUIC handshake timed out")
)

// Bridge owns every listener, connection and stream created through the C ABI.
// A single Bridge can be shared by all native callers; handles are globally
// unique so closing a handle never guesses its type.
type Bridge struct {
	mu          sync.Mutex
	next        uint64
	listeners   map[uint64]*quicgo.Listener
	conns       map[uint64]*quicgo.Conn
	streams     map[uint64]*quicgo.Stream
	streamOwner map[uint64]uint64
	// writeLocks keeps one frame record from interleaving with another writer.
	// The JS transport and the native prepared-file upload share a stream
	// handle, so a single mutex per stream is the serialization boundary.
	writeLocks sync.Map // map[uint64]*sync.Mutex
}

// NewBridge returns an empty bridge registry.
func NewBridge() *Bridge {
	return &Bridge{
		listeners:   make(map[uint64]*quicgo.Listener),
		conns:       make(map[uint64]*quicgo.Conn),
		streams:     make(map[uint64]*quicgo.Stream),
		streamOwner: make(map[uint64]uint64),
	}
}

func (b *Bridge) allocLocked() uint64 {
	b.next++
	if b.next == 0 { // practically unreachable; keep handles non-zero
		b.next++
	}
	return b.next
}

func validateALPN(alpn string) error {
	if alpn == "" || len(alpn) > 255 {
		return ErrBadALPN
	}
	return nil
}

// Listen opens a QUIC listener with a fresh ephemeral TLS 1.3 certificate. The
// certificate is intentionally not a trust anchor: necto authenticates peers
// with its own handshake and binds the channel via the TLS exporter.
//
// addr is a UDP host:port (host may be empty). The returned address is the
// actual bound address, which matters when addr uses port 0.
func (b *Bridge) Listen(addr, alpn string) (uint64, string, error) {
	if err := validateALPN(alpn); err != nil {
		return 0, "", err
	}
	if strings.TrimSpace(addr) == "" {
		addr = ":0"
	}
	tlsConfig, err := bridgeServerTLS(alpn)
	if err != nil {
		return 0, "", err
	}
	listener, err := quicgo.ListenAddr(addr, tlsConfig, &quicgo.Config{
		HandshakeIdleTimeout:  5 * time.Second,
		MaxIdleTimeout:        60 * time.Second,
		KeepAlivePeriod:       20 * time.Second,
		MaxIncomingStreams:    16,
		MaxIncomingUniStreams: 0,
	})
	if err != nil {
		return 0, "", fmt.Errorf("quicbridge: listen %s: %w", addr, err)
	}
	b.mu.Lock()
	handle := b.allocLocked()
	b.listeners[handle] = listener
	b.mu.Unlock()
	return handle, listener.Addr().String(), nil
}

func bridgeServerTLS(alpn string) (*tls.Config, error) {
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "necto-quicbridge"},
		NotBefore:    now.Add(-time.Hour),
		NotAfter:     now.Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, key.Public(), key)
	if err != nil {
		return nil, err
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, err
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
	certificate, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return nil, err
	}
	return &tls.Config{
		MinVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{certificate},
		NextProtos:   []string{alpn},
	}, nil
}

func bridgeClientTLS(alpn string) *tls.Config {
	// The certificate is ephemeral and not a trust anchor. Application-layer
	// authentication (necto handshake + pinned device_id) replaces PKI and the
	// exporter makes the session keys unique to this QUIC connection.
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // #nosec G402 -- application-layer authentication
		NextProtos:         []string{alpn},
	}
}

func deadlineContext(timeout time.Duration) (context.Context, context.CancelFunc) {
	if timeout <= 0 {
		return context.Background(), func() {}
	}
	return context.WithTimeout(context.Background(), timeout)
}

// Accept waits for one inbound QUIC connection and its completed handshake.
func (b *Bridge) Accept(listenerHandle uint64, timeout time.Duration) (uint64, error) {
	b.mu.Lock()
	listener := b.listeners[listenerHandle]
	b.mu.Unlock()
	if listener == nil {
		return 0, ErrBadHandle
	}
	ctx, cancel := deadlineContext(timeout)
	defer cancel()
	conn, err := listener.Accept(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return 0, ctx.Err()
		}
		return 0, err
	}
	if err := waitHandshake(ctx, conn); err != nil {
		_ = conn.CloseWithError(1, "handshake failed")
		return 0, err
	}
	b.mu.Lock()
	handle := b.allocLocked()
	b.conns[handle] = conn
	b.mu.Unlock()
	return handle, nil
}

func waitHandshake(ctx context.Context, conn *quicgo.Conn) error {
	select {
	case <-conn.HandshakeComplete():
		return nil
	case <-ctx.Done():
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return ErrHandshakeTimeout
		}
		return ctx.Err()
	}
}

// Dial opens a QUIC connection to addr and waits for the handshake to finish.
func (b *Bridge) Dial(addr, alpn string, timeout time.Duration) (uint64, error) {
	if err := validateALPN(alpn); err != nil {
		return 0, err
	}
	if strings.TrimSpace(addr) == "" {
		return 0, errors.New("quicbridge: empty dial address")
	}
	ctx, cancel := deadlineContext(timeout)
	defer cancel()
	conn, err := quicgo.DialAddr(ctx, addr, bridgeClientTLS(alpn), &quicgo.Config{
		HandshakeIdleTimeout:  5 * time.Second,
		MaxIdleTimeout:        60 * time.Second,
		KeepAlivePeriod:       20 * time.Second,
		MaxIncomingStreams:    16,
		MaxIncomingUniStreams: 0,
	})
	if err != nil {
		if ctx.Err() != nil {
			return 0, ctx.Err()
		}
		return 0, fmt.Errorf("quicbridge: dial %s: %w", addr, err)
	}
	if err := waitHandshake(ctx, conn); err != nil {
		_ = conn.CloseWithError(1, "handshake failed")
		return 0, err
	}
	b.mu.Lock()
	handle := b.allocLocked()
	b.conns[handle] = conn
	b.mu.Unlock()
	return handle, nil
}

// OpenStream opens the next bidirectional stream on a connection.
func (b *Bridge) OpenStream(connHandle uint64) (uint64, error) {
	b.mu.Lock()
	conn := b.conns[connHandle]
	b.mu.Unlock()
	if conn == nil {
		return 0, ErrBadHandle
	}
	stream, err := conn.OpenStreamSync(context.Background())
	if err != nil {
		return 0, err
	}
	b.mu.Lock()
	handle := b.allocLocked()
	b.streams[handle] = stream
	b.streamOwner[handle] = connHandle
	b.mu.Unlock()
	return handle, nil
}

// AcceptStream accepts the next bidirectional stream opened by the peer.
func (b *Bridge) AcceptStream(connHandle uint64, timeout time.Duration) (uint64, error) {
	b.mu.Lock()
	conn := b.conns[connHandle]
	b.mu.Unlock()
	if conn == nil {
		return 0, ErrBadHandle
	}
	ctx, cancel := deadlineContext(timeout)
	defer cancel()
	stream, err := conn.AcceptStream(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return 0, ctx.Err()
		}
		return 0, err
	}
	b.mu.Lock()
	handle := b.allocLocked()
	b.streams[handle] = stream
	b.streamOwner[handle] = connHandle
	b.mu.Unlock()
	return handle, nil
}

func (b *Bridge) stream(handle uint64) (*quicgo.Stream, error) {
	b.mu.Lock()
	stream := b.streams[handle]
	b.mu.Unlock()
	if stream == nil {
		return nil, ErrBadHandle
	}
	return stream, nil
}

// Read reads up to len(buf) bytes. It returns io.EOF when the peer closed the
// send side. Callers that need an exact number of bytes must loop.
func (b *Bridge) Read(streamHandle uint64, buf []byte) (int, error) {
	stream, err := b.stream(streamHandle)
	if err != nil {
		return 0, err
	}
	if len(buf) == 0 {
		return 0, nil
	}
	return stream.Read(buf)
}

// Write writes all of data, looping over short writes. It returns the number
// of bytes written. Whole records are serialized per stream.
func (b *Bridge) Write(streamHandle uint64, data []byte) (int, error) {
	lock := b.streamWriteLock(streamHandle)
	lock.Lock()
	defer lock.Unlock()
	return b.writeLocked(streamHandle, data)
}

func (b *Bridge) streamWriteLock(streamHandle uint64) *sync.Mutex {
	lock, _ := b.writeLocks.LoadOrStore(streamHandle, &sync.Mutex{})
	return lock.(*sync.Mutex)
}

func (b *Bridge) writeLocked(streamHandle uint64, data []byte) (int, error) {
	stream, err := b.stream(streamHandle)
	if err != nil {
		return 0, err
	}
	written := 0
	for written < len(data) {
		n, err := stream.Write(data[written:])
		written += n
		if err != nil {
			return written, err
		}
		if n == 0 {
			return written, io.ErrShortWrite
		}
	}
	return written, nil
}

// ExportKeyingMaterial returns a secret derived from this exact QUIC TLS
// connection. The caller supplies the necto domain label (for example
// "necto/1/bind"); the bridge itself does not interpret it.
func (b *Bridge) ExportKeyingMaterial(connHandle uint64, label string, length int) ([]byte, error) {
	if label == "" {
		return nil, errors.New("quicbridge: exporter label must not be empty")
	}
	if length <= 0 || length > 1024 {
		return nil, fmt.Errorf("quicbridge: invalid exporter length %d", length)
	}
	b.mu.Lock()
	conn := b.conns[connHandle]
	b.mu.Unlock()
	if conn == nil {
		return nil, ErrBadHandle
	}
	state := conn.ConnectionState()
	if state.TLS.NegotiatedProtocol == "" {
		return nil, errors.New("quicbridge: connection handshake is not complete")
	}
	secret, err := state.TLS.ExportKeyingMaterial(label, nil, length)
	if err != nil {
		return nil, fmt.Errorf("quicbridge: export keying material: %w", err)
	}
	return append([]byte(nil), secret...), nil
}

// Close closes a listener, connection or stream by handle. Closing is
// idempotent: an unknown or already-closed handle returns nil.
func (b *Bridge) Close(handle uint64) error {
	b.mu.Lock()
	if listener := b.listeners[handle]; listener != nil {
		delete(b.listeners, handle)
		b.mu.Unlock()
		return listener.Close()
	}
	if conn := b.conns[handle]; conn != nil {
		delete(b.conns, handle)
		streams := make([]*quicgo.Stream, 0)
		for streamHandle, owner := range b.streamOwner {
			if owner == handle {
				if stream := b.streams[streamHandle]; stream != nil {
					streams = append(streams, stream)
				}
				delete(b.streams, streamHandle)
				delete(b.streamOwner, streamHandle)
			}
		}
		b.mu.Unlock()
		for _, stream := range streams {
			stream.CancelRead(0)
			stream.CancelWrite(0)
		}
		return conn.CloseWithError(0, "closed by necto")
	}
	if stream := b.streams[handle]; stream != nil {
		delete(b.streams, handle)
		delete(b.streamOwner, handle)
		b.mu.Unlock()
		stream.CancelRead(0)
		return stream.Close()
	}
	b.mu.Unlock()
	return nil
}

// CloseAll closes every live resource. It is used at shutdown and by tests.
func (b *Bridge) CloseAll() {
	b.mu.Lock()
	handles := make([]uint64, 0, len(b.listeners)+len(b.conns)+len(b.streams))
	for handle := range b.listeners {
		handles = append(handles, handle)
	}
	for handle := range b.conns {
		handles = append(handles, handle)
	}
	for handle := range b.streams {
		handles = append(handles, handle)
	}
	b.mu.Unlock()
	for _, handle := range handles {
		_ = b.Close(handle)
	}
}

package quic

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"strings"
	"sync"
	"time"

	quicgo "github.com/quic-go/quic-go"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/session"
)

// ErrUnexpectedFrame means the peer sent a frame that the client does not
// expose as a SEALED Message.
var ErrUnexpectedFrame = errors.New("quic: unexpected frame type")
var errConnClosed = errors.New("quic: connection is closed")

// frameTransport is the ordered frame boundary used by Client. A normal
// connection uses streamTransport; a relayed connection uses
// relayStreamTransport (which wraps frames in RELAY_DATA).
type frameTransport interface {
	ReadFrame() (frame.Frame, error)
	WriteFrame(frame.Frame) error
	SetReadDeadline(time.Time) error
	SetWriteDeadline(time.Time) error
	Close() error
}

// ClientConfig configures the initiator side of one QUIC binding.
type ClientConfig struct {
	Identity      *identity.Identity
	PeerLookup    func(deviceID []byte) (ed25519.PublicKey, error)
	AllowUnpaired bool
	// AdvertiseIdentity sends Hello.id_pub so a server that dropped this
	// device can answer needs_pairing; see handshake.ClientConfig.
	AdvertiseIdentity bool
	ExpectedServerID  []byte
	Capabilities      uint64
	Rand              io.Reader
	HandshakeTimeout  time.Duration
	Now               func() time.Time
	// ALPN selects the ordinary necto/1 binding (default) or RelayALPN for a
	// dedicated relay connection. Normal callers leave this empty.
	ALPN string
}

// Client is one authenticated necto/1 QUIC session. Its API mirrors the WSS
// client so the service can use either transport without protocol forks.
type Client struct {
	conn   *quicgo.Conn
	tr     frameTransport
	sess   *session.Session
	res    *handshake.Result
	selfID []byte
	random io.Reader

	writeMu sync.Mutex
	readMu  sync.Mutex
	sessMu  sync.RWMutex
	closed  bool

	chunkMu      sync.RWMutex
	chunkHandler func([]byte) error

	// idleReadTimeout, when positive, makes every frame read refresh the
	// transport read deadline. An idle direct peer is then detected after a
	// few missed application heartbeats instead of the QUIC idle timeout.
	idleReadTimeout time.Duration
}

// Dial opens a QUIC connection to a quic://host:port endpoint (or host:port),
// authenticates the NAS with the four-message handshake using the TLS
// exporter, and returns a ready client. The self-signed TLS certificate is
// intentionally not trusted; identity is verified at the application layer.
func Dial(ctx context.Context, endpoint string, cfg ClientConfig) (*Client, error) {
	if cfg.Identity == nil || cfg.PeerLookup == nil {
		return nil, errors.New("quic: identity and peer lookup are required")
	}
	addr, err := endpointAddress(endpoint)
	if err != nil {
		return nil, err
	}
	if cfg.Rand == nil {
		cfg.Rand = rand.Reader
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	timeout := cfg.HandshakeTimeout
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	capabilities := cfg.Capabilities
	if capabilities == 0 {
		capabilities = uint64(protocol.CapText | protocol.CapFileDrop | protocol.CapManifest | protocol.CapRelay)
	}
	dialCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	alpn := cfg.ALPN
	if alpn == "" {
		alpn = ALPN
	}
	conn, err := quicgo.DialAddr(dialCtx, addr, tlsConfigForClient(alpn), &quicgo.Config{
		HandshakeIdleTimeout:  timeout,
		MaxIdleTimeout:        60 * time.Second,
		KeepAlivePeriod:       20 * time.Second,
		MaxIncomingStreams:    4,
		MaxIncomingUniStreams: 0,
	})
	if err != nil {
		return nil, fmt.Errorf("quic: dial %s: %w", addr, err)
	}
	success := false
	defer func() {
		if !success {
			_ = conn.CloseWithError(0, "handshake failed")
		}
	}()
	select {
	case <-conn.HandshakeComplete():
	case <-dialCtx.Done():
		return nil, fmt.Errorf("quic: handshake timeout: %w", dialCtx.Err())
	}
	state := conn.ConnectionState()
	if state.TLS.NegotiatedProtocol != alpn {
		return nil, fmt.Errorf("quic: server negotiated ALPN %q, want %q", state.TLS.NegotiatedProtocol, alpn)
	}
	exporter, err := state.TLS.ExportKeyingMaterial(exporterLabel, nil, 32)
	if err != nil {
		return nil, fmt.Errorf("quic: exporter: %w", err)
	}
	stream, err := conn.OpenStreamSync(dialCtx)
	if err != nil {
		return nil, fmt.Errorf("quic: open control stream: %w", err)
	}
	tr := newStreamTransport(stream)
	hs, err := handshake.NewClient(handshake.ClientConfig{
		Identity: cfg.Identity, Binding: handshake.BindingQUIC, BindingData: exporter,
		Capabilities: capabilities, PeerLookup: cfg.PeerLookup,
		AllowUnpaired: cfg.AllowUnpaired, ExpectedServerID: cfg.ExpectedServerID,
		AdvertiseIdentity: cfg.AdvertiseIdentity,
		Rand:              cfg.Rand,
	})
	if err != nil {
		return nil, fmt.Errorf("quic: create client handshake: %w", err)
	}
	deadline := cfg.Now().Add(timeout)
	if err := tr.SetReadDeadline(deadline); err != nil {
		return nil, err
	}
	if err := writeFrame(tr, frame.Frame{Type: frame.TypeHandshake, Payload: hs.HelloPayload()}); err != nil {
		return nil, err
	}
	ack, err := tr.ReadFrame()
	if err != nil {
		return nil, fmt.Errorf("quic: read HelloAck: %w", err)
	}
	if ack.Type != frame.TypeHandshake {
		return nil, fmt.Errorf("%w: expected HANDSHAKE(HelloAck), got %s", ErrUnexpectedFrame, ack.Type)
	}
	auth, err := hs.HandleHelloAck(ack.Payload)
	if err != nil {
		return nil, err
	}
	if err := writeFrame(tr, frame.Frame{Type: frame.TypeHandshake, Payload: auth}); err != nil {
		return nil, err
	}
	ok, err := tr.ReadFrame()
	if err != nil {
		return nil, fmt.Errorf("quic: read AuthOk: %w", err)
	}
	if ok.Type != frame.TypeHandshake {
		return nil, fmt.Errorf("%w: expected HANDSHAKE(AuthOk), got %s", ErrUnexpectedFrame, ok.Type)
	}
	res, err := hs.HandleAuthOk(ok.Payload)
	if err != nil {
		return nil, err
	}
	if err := tr.SetReadDeadline(time.Time{}); err != nil {
		return nil, err
	}
	sess, err := session.NewClient(res.C2S, res.S2C)
	if err != nil {
		return nil, err
	}
	success = true
	return &Client{
		conn: conn, tr: tr, sess: sess, res: res,
		selfID: append([]byte(nil), cfg.Identity.DeviceID...), random: cfg.Rand,
	}, nil
}

func endpointAddress(endpoint string) (string, error) {
	endpoint = strings.TrimSpace(endpoint)
	if endpoint == "" {
		return "", errors.New("quic: empty endpoint")
	}
	if strings.Contains(endpoint, "://") {
		u, err := url.Parse(endpoint)
		if err != nil || u.Host == "" || u.Scheme != "quic" {
			return "", fmt.Errorf("quic: invalid endpoint %q", endpoint)
		}
		return u.Host, nil
	}
	if !strings.Contains(endpoint, ":") {
		return "", fmt.Errorf("quic: endpoint %q needs a host:port", endpoint)
	}
	return endpoint, nil
}

func writeFrame(tr frameTransport, f frame.Frame) error {
	_ = tr.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return tr.WriteFrame(f)
}

// Result returns the authenticated peer result.
func (c *Client) Result() *handshake.Result { return c.res }

// RemoteAddr reports the authenticated peer's transport address. It is used
// by LAN admission to enforce an explicitly selected set of local networks.
func (c *Client) RemoteAddr() net.Addr {
	if c == nil || c.conn == nil {
		return nil
	}
	return c.conn.RemoteAddr()
}

// SendMessage seals one Message into a SEALED frame and writes it.
func (c *Client) SendMessage(m frame.Message) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.closed {
		return errConnClosed
	}
	c.sessMu.RLock()
	sess := c.sess
	if sess == nil {
		c.sessMu.RUnlock()
		return errConnClosed
	}
	f, err := sess.Seal(m, 0, c.random)
	c.sessMu.RUnlock()
	if err != nil {
		return err
	}
	return writeFrame(c.tr, f)
}

func (c *Client) SendEnvelope(envelopeBytes []byte) error {
	return c.SendMessage(frame.Message{Kind: frame.SealedEnvelope, Payload: envelopeBytes})
}

func (c *Client) SendControl(typ protocol.MessageType, fields map[uint8]any) error {
	payload, err := (frame.Control{Type: typ, Msg: fields}).Encode()
	if err != nil {
		return err
	}
	return c.SendMessage(frame.Message{Kind: frame.SealedControl, Payload: payload})
}

func (c *Client) SendDeliveredAck(msgIDs [][]byte) error {
	ids := make([]any, len(msgIDs))
	for i := range msgIDs {
		ids[i] = append([]byte(nil), msgIDs[i]...)
	}
	return c.SendControl(protocol.MsgDeliveredAck, map[uint8]any{
		1: append([]byte(nil), c.selfID...), 2: ids,
	})
}

func (c *Client) SetChunkHandler(handler func(payload []byte) error) {
	c.chunkMu.Lock()
	c.chunkHandler = handler
	c.chunkMu.Unlock()
}

func (c *Client) SendChunkFrame(payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.closed {
		return errConnClosed
	}
	c.sessMu.RLock()
	sess := c.sess
	if sess == nil {
		c.sessMu.RUnlock()
		return errConnClosed
	}
	f, err := sess.SealPayload(frame.TypeBlobChunk, 0, payload, c.random)
	c.sessMu.RUnlock()
	if err != nil {
		return err
	}
	return writeFrame(c.tr, f)
}

func (c *Client) SendTransportPing(payload []byte) error {
	if len(payload) != 8 {
		return errors.New("quic: PING payload must be 8 bytes")
	}
	return c.writePlain(frame.Frame{Type: frame.TypePing, Payload: append([]byte(nil), payload...)})
}

func (c *Client) writePlain(f frame.Frame) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.closed {
		return errConnClosed
	}
	return writeFrame(c.tr, f)
}

// ReadMessage returns the next SEALED Message. Transport PING is answered and
// BLOB_CHUNK payloads go to the installed chunk handler before returning to
// the message loop.
func (c *Client) ReadMessage() (frame.Message, error) {
	c.readMu.Lock()
	defer c.readMu.Unlock()
	for {
		if c.idleReadTimeout > 0 {
			if err := c.tr.SetReadDeadline(time.Now().Add(c.idleReadTimeout)); err != nil {
				return frame.Message{}, err
			}
		}
		f, err := c.tr.ReadFrame()
		if err != nil {
			return frame.Message{}, err
		}
		if !f.Type.Known() {
			continue
		}
		switch f.Type {
		case frame.TypePing:
			if len(f.Payload) != 8 {
				return frame.Message{}, errors.New("quic: PING payload must be 8 bytes")
			}
			if err := c.writePlain(frame.Frame{Type: frame.TypePong, Payload: f.Payload}); err != nil {
				return frame.Message{}, err
			}
		case frame.TypePong:
			continue
		case frame.TypeClose:
			return frame.Message{}, io.EOF
		case frame.TypeSealed:
			c.sessMu.RLock()
			sess := c.sess
			if sess == nil {
				c.sessMu.RUnlock()
				return frame.Message{}, io.EOF
			}
			m, err := sess.Open(f)
			c.sessMu.RUnlock()
			if err != nil {
				return frame.Message{}, err
			}
			if err := session.CheckPairingPolicy(m, c.res.NeedsPairing); err != nil {
				return frame.Message{}, err
			}
			return m, nil
		case frame.TypeHandshake:
			return frame.Message{}, fmt.Errorf("%w: unexpected HANDSHAKE after ready", ErrUnexpectedFrame)
		case frame.TypeBlobChunk:
			c.sessMu.RLock()
			sess := c.sess
			if sess == nil {
				c.sessMu.RUnlock()
				return frame.Message{}, io.EOF
			}
			plain, err := sess.OpenPayload(f)
			c.sessMu.RUnlock()
			if err != nil {
				return frame.Message{}, err
			}
			c.chunkMu.RLock()
			handler := c.chunkHandler
			c.chunkMu.RUnlock()
			if handler == nil {
				return frame.Message{}, fmt.Errorf("%w: BLOB_CHUNK requires a handler", ErrUnexpectedFrame)
			}
			if err := handler(plain); err != nil {
				return frame.Message{}, err
			}
			continue
		default:
			return frame.Message{}, fmt.Errorf("%w: %s", ErrUnexpectedFrame, f.Type)
		}
	}
}

func (c *Client) SetReadDeadline(deadline time.Time) error {
	return c.tr.SetReadDeadline(deadline)
}

// SetIdleReadTimeout arms a rolling per-frame read deadline. Once set, the
// connection fails when no frame at all arrives for the given duration;
// chunks and transport PINGs count as activity. Call it before the next
// ReadMessage call. A non-positive value disables the check.
func (c *Client) SetIdleReadTimeout(timeout time.Duration) {
	c.idleReadTimeout = timeout
}

func (c *Client) SetWriteDeadline(deadline time.Time) error {
	return c.tr.SetWriteDeadline(deadline)
}

// Close closes the QUIC connection and wipes the session keys. It is safe to
// call twice and safe to call concurrently with ReadMessage.
func (c *Client) Close() error {
	c.writeMu.Lock()
	if c.closed {
		c.writeMu.Unlock()
		return nil
	}
	c.closed = true
	_ = c.tr.SetWriteDeadline(time.Now().Add(time.Second))
	_ = c.tr.WriteFrame(frame.Frame{Type: frame.TypeClose})
	// Close the send side so a frame written immediately before shutdown (for
	// example a FileOffer) is delivered before the connection is torn down.
	if st, ok := c.tr.(*streamTransport); ok {
		_ = st.stream.Close()
	} else {
		_ = c.tr.Close()
	}
	c.writeMu.Unlock()
	c.sessMu.Lock()
	if c.sess != nil {
		c.sess.Close()
		c.sess = nil
	}
	c.sessMu.Unlock()
	// Give the peer a short chance to process the final frames and close its
	// side gracefully. A dead peer must not hold shutdown indefinitely.
	select {
	case <-c.conn.Context().Done():
	case <-time.After(300 * time.Millisecond):
	}
	return c.conn.CloseWithError(0, "bye")
}

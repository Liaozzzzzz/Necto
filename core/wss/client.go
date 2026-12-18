package wss

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/session"
)

// ErrUnexpectedFrame means the peer sent a known frame type that the client
// API does not expose as a SEALED Message (for example BLOB_CHUNK before the
// file-transfer increment).
var ErrUnexpectedFrame = errors.New("wss: unexpected frame type")

// ClientConfig configures the initiator side of one WSS connection.
type ClientConfig struct {
	Identity *identity.Identity
	// PeerLookup resolves the hub device id to its Ed25519 key. Returning
	// handshake.ErrUnknownPeer is allowed only with AllowUnpaired.
	PeerLookup    func(deviceID []byte) (ed25519.PublicKey, error)
	AllowUnpaired bool
	// ExpectedServerID pins the hub device id out of band when non-empty.
	ExpectedServerID []byte
	Capabilities     uint64
	Rand             io.Reader
	HandshakeTimeout time.Duration
	Now              func() time.Time
}

// Client is one authenticated necto/1 WSS connection to the hub.
type Client struct {
	conn   *websocket.Conn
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
}

// Dial connects to wsURL (ws:// or wss://), performs the four-message WSS
// handshake using ephemeral X25519 and returns a ready Client. The URL should
// include the /ws/v1 path. The caller supplies the normal websocket TLS
// configuration when wss:// is used; certificate validation stays on by
// default as with any browser WebSocket client.
func Dial(ctx context.Context, wsURL string, cfg ClientConfig) (*Client, error) {
	if cfg.Identity == nil {
		return nil, errors.New("wss: client identity is required")
	}
	if cfg.PeerLookup == nil {
		return nil, errors.New("wss: client peer lookup is required")
	}
	if cfg.Rand == nil {
		cfg.Rand = rand.Reader
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	timeout := cfg.HandshakeTimeout
	if timeout <= 0 {
		timeout = DefaultHandshakeTimeout
	}
	capabilities := cfg.Capabilities
	if capabilities == 0 {
		capabilities = DefaultCapabilities
	}
	dialer := websocket.Dialer{
		HandshakeTimeout: timeout,
		Subprotocols:     []string{Subprotocol},
	}
	conn, resp, err := dialer.DialContext(ctx, wsURL, http.Header{})
	if err != nil {
		if resp != nil {
			return nil, fmt.Errorf("wss: dial %s: %w (HTTP %d)", wsURL, err, resp.StatusCode)
		}
		return nil, fmt.Errorf("wss: dial %s: %w", wsURL, err)
	}
	if resp != nil && resp.Body != nil {
		_ = resp.Body.Close()
	}
	success := false
	defer func() {
		if !success {
			_ = conn.Close()
		}
	}()
	conn.SetReadLimit(frame.HeaderSize + frame.MaxPayload)

	hs, err := handshake.NewClient(handshake.ClientConfig{
		Identity: cfg.Identity, Binding: handshake.BindingWSS,
		Capabilities: capabilities, PeerLookup: cfg.PeerLookup,
		AllowUnpaired: cfg.AllowUnpaired, ExpectedServerID: cfg.ExpectedServerID,
		Rand: cfg.Rand,
	})
	if err != nil {
		return nil, fmt.Errorf("wss: create client handshake: %w", err)
	}
	deadline := cfg.Now().Add(timeout)
	if err := conn.SetReadDeadline(deadline); err != nil {
		return nil, err
	}
	if err := writeClientFrame(conn, frame.Frame{Type: frame.TypeHandshake, Payload: hs.HelloPayload()}); err != nil {
		return nil, err
	}
	ack, err := readClientFrame(conn)
	if err != nil {
		return nil, fmt.Errorf("wss: read HelloAck: %w", err)
	}
	if ack.Type != frame.TypeHandshake {
		return nil, fmt.Errorf("%w: expected HANDSHAKE(HelloAck), got %s", ErrUnexpectedFrame, ack.Type)
	}
	auth, err := hs.HandleHelloAck(ack.Payload)
	if err != nil {
		return nil, err
	}
	if err := writeClientFrame(conn, frame.Frame{Type: frame.TypeHandshake, Payload: auth}); err != nil {
		return nil, err
	}
	ok, err := readClientFrame(conn)
	if err != nil {
		return nil, fmt.Errorf("wss: read AuthOk: %w", err)
	}
	if ok.Type != frame.TypeHandshake {
		return nil, fmt.Errorf("%w: expected HANDSHAKE(AuthOk), got %s", ErrUnexpectedFrame, ok.Type)
	}
	res, err := hs.HandleAuthOk(ok.Payload)
	if err != nil {
		return nil, err
	}
	if err := conn.SetReadDeadline(time.Time{}); err != nil {
		return nil, err
	}
	sess, err := session.NewClient(res.C2S, res.S2C)
	if err != nil {
		return nil, err
	}
	success = true
	return &Client{
		conn: conn, sess: sess, res: res,
		selfID: append([]byte(nil), cfg.Identity.DeviceID...), random: cfg.Rand,
	}, nil
}

func writeClientFrame(conn *websocket.Conn, f frame.Frame) error {
	data, err := frame.EncodeFrame(f)
	if err != nil {
		return err
	}
	_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return conn.WriteMessage(websocket.BinaryMessage, data)
}

func readClientFrame(conn *websocket.Conn) (frame.Frame, error) {
	typ, data, err := conn.ReadMessage()
	if err != nil {
		return frame.Frame{}, err
	}
	if typ != websocket.BinaryMessage {
		return frame.Frame{}, ErrUnsupportedMessage
	}
	return frame.DecodeFrame(data)
}

// Result returns the handshake result, including the peer device id,
// capabilities and whether the hub marked this session as needs_pairing.
func (c *Client) Result() *handshake.Result { return c.res }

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
	return writeClientFrame(c.conn, f)
}

// SendEnvelope sends an already encoded canonical Envelope inside a SEALED
// Message(kind=Envelope). The hub stores the bytes without re-encoding them.
func (c *Client) SendEnvelope(envelopeBytes []byte) error {
	return c.SendMessage(frame.Message{Kind: frame.SealedEnvelope, Payload: envelopeBytes})
}

// SendControl sends a SEALED Control message. fields is the Control.msg map
// from protocol.md §7.11.
func (c *Client) SendControl(typ protocol.MessageType, fields map[uint8]any) error {
	payload, err := (frame.Control{Type: typ, Msg: fields}).Encode()
	if err != nil {
		return err
	}
	return c.SendMessage(frame.Message{Kind: frame.SealedControl, Payload: payload})
}

// SendDeliveredAck sends a DeliveredAck batch for the authenticated device.
func (c *Client) SendDeliveredAck(msgIDs [][]byte) error {
	msgIDsAny := make([]any, len(msgIDs))
	for i := range msgIDs {
		msgIDsAny[i] = append([]byte(nil), msgIDs[i]...)
	}
	return c.SendControl(protocol.MsgDeliveredAck, map[uint8]any{
		1: append([]byte(nil), c.selfID...), 2: msgIDsAny,
	})
}

// SetChunkHandler installs the callback invoked for each decrypted BLOB_CHUNK
// payload while ReadMessage is reading. The handler runs on the reader
// goroutine and may send control frames through other Client methods.
func (c *Client) SetChunkHandler(handler func(payload []byte) error) {
	c.chunkMu.Lock()
	c.chunkHandler = handler
	c.chunkMu.Unlock()
}

// SendChunkFrame seals one BLOB_CHUNK payload with the current session and
// sends it as a binary WebSocket message. The payload is usually encoded
// transfer.ChunkFrame CBOR (not a frame.Message).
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
	return writeClientFrame(c.conn, f)
}

// SendTransportPing sends a plain PING frame with an 8-byte payload. The
// matching PONG is consumed by ReadMessage's housekeeping loop. Use a Control
// Ping when the application needs the Pong delivered to its reader.
func (c *Client) SendTransportPing(payload []byte) error {
	if len(payload) != 8 {
		return errors.New("wss: PING payload must be 8 bytes")
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.closed {
		return errConnClosed
	}
	return writeClientFrame(c.conn, frame.Frame{Type: frame.TypePing, Payload: append([]byte(nil), payload...)})
}

// ReadMessage returns the next SEALED Message from the hub. Plain PING frames
// are answered with PONG and unknown frame types are skipped; CLOSE returns
// io.EOF. At most one goroutine may call ReadMessage at a time.
func (c *Client) ReadMessage() (frame.Message, error) {
	c.readMu.Lock()
	defer c.readMu.Unlock()
	for {
		f, err := readClientFrame(c.conn)
		if err != nil {
			return frame.Message{}, err
		}
		if !f.Type.Known() {
			continue
		}
		switch f.Type {
		case frame.TypePing:
			if len(f.Payload) != 8 {
				return frame.Message{}, errors.New("wss: PING payload must be 8 bytes")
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
			// A chunk is a transport-level event, not a Message; keep reading
			// until the next SEALED Message is available to the caller.
			continue
		default:
			return frame.Message{}, fmt.Errorf("%w: %s", ErrUnexpectedFrame, f.Type)
		}
	}
}

func (c *Client) writePlain(f frame.Frame) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.closed {
		return errConnClosed
	}
	return writeClientFrame(c.conn, f)
}

// SetReadDeadline sets the deadline for future ReadMessage calls. A zero time
// clears the deadline. ReadMessage returns a net timeout error when it expires.
func (c *Client) SetReadDeadline(t time.Time) error { return c.conn.SetReadDeadline(t) }

// SetWriteDeadline sets the deadline for future writes (SendMessage uses a
// fixed 10 s deadline after this call if the caller did not set a later one).
func (c *Client) SetWriteDeadline(t time.Time) error { return c.conn.SetWriteDeadline(t) }

// Close closes the WebSocket and wipes the session keys. It is safe to call
// twice and safe to call while another goroutine is reading.
func (c *Client) Close() error {
	c.writeMu.Lock()
	if c.closed {
		c.writeMu.Unlock()
		return nil
	}
	c.closed = true
	_ = c.conn.WriteControl(websocket.CloseMessage,
		websocket.FormatCloseMessage(websocket.CloseNormalClosure, "bye"),
		time.Now().Add(time.Second))
	c.writeMu.Unlock()
	c.sessMu.Lock()
	if c.sess != nil {
		c.sess.Close()
		c.sess = nil
	}
	c.sessMu.Unlock()
	return c.conn.Close()
}

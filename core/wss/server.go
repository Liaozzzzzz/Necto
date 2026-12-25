// Package wss implements the necto/1 WebSocket binding used by mobile clients
// when QUIC is unavailable and by the admin web sender. One binary WebSocket
// message carries exactly one complete necto frame (protocol.md §2.5).
package wss

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/hub"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/rotation"
	"github.com/liaozzzzzz/necto/core/session"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/liaozzzzzz/necto/core/transfer"
	"github.com/liaozzzzzz/necto/core/version"
)

const (
	// Subprotocol is the WebSocket subprotocol token accepted by /ws/v1.
	// Browsers enforce RFC 6455 token syntax; "necto/1" contains a slash and
	// is rejected by the WebSocket API, so the wire token uses a dot.
	Subprotocol = "necto.v1"
	// LegacySubprotocol is the pre-v0.16 token, still accepted from existing
	// non-browser clients during migration.
	LegacySubprotocol = "necto/1"
	// DefaultHandshakeTimeout bounds how long a new connection has to finish
	// Hello + HelloAck + Auth + AuthOk.
	DefaultHandshakeTimeout = 5 * time.Second
	// DefaultEnvelopeTTLMs is applied when an envelope header has ttl_ms=0.
	DefaultEnvelopeTTLMs = uint64(7 * 24 * time.Hour / time.Millisecond)
	// DefaultDevListThrottle is the minimum interval between presence-triggered
	// DevList broadcasts (protocol.md §7.7: at most one per 5 s in P0).
	DefaultDevListThrottle = 5 * time.Second
	// DefaultIdleTimeout bounds how long an authenticated session may stay
	// silent before the hub closes it. It is the conservative library default;
	// nectod overrides it with network.idle_timeout_s (15 s by default) so a
	// device that lost its network without a FIN (NAT rebinding, laptop lid,
	// phone radio off) leaves the online list after a few missed heartbeats.
	// The QUIC transport enforces the same configured bound through
	// MaxIdleTimeout.
	DefaultIdleTimeout = 120 * time.Second
	// DefaultPendingIdleTimeout is the same bound for needs_pairing sessions,
	// which may legitimately pause while the user compares a six-digit code.
	DefaultPendingIdleTimeout = 5 * time.Minute
	// DefaultCapabilities advertises the P0 relay/content types.
	DefaultCapabilities = uint64(protocol.CapText | protocol.CapHTML |
		protocol.CapImagePNG | protocol.CapFileDrop | protocol.CapManifest |
		protocol.CapRelay | protocol.CapNotify | protocol.CapSync |
		protocol.CapContentPolicy)
)

var (
	// ErrUnsupportedMessage means a WebSocket message is not a single binary
	// necto frame.
	ErrUnsupportedMessage = errors.New("wss: only one complete binary necto frame is allowed per message")
	// ErrBadControl means a SEALED Control payload is malformed or not allowed.
	ErrBadControl = errors.New("wss: invalid control message")
	errConnClosed = errors.New("wss: connection is closed")
)

// Config configures a WSS server endpoint.
type Config struct {
	// Runtime supplies the NAS identity, group/epoch metadata and PeerLookup.
	Runtime *hub.Runtime
	// Chunks is the NAS content-addressed store for encrypted file chunks.
	// Nil disables BLOB_CHUNK/ChunkFetch handling.
	Chunks *cas.Store
	// Capabilities is sent in HelloAck and advertised to clients.
	Capabilities uint64
	// AllowPairing allows a first-time client to finish a needs_pairing
	// handshake. It still cannot send Envelopes until a pair flow succeeds.
	AllowPairing bool
	// QueueBatch is the maximum number of queued envelopes pushed after auth
	// and after each DeliveredAck. Zero selects store.DefaultQueueBatch.
	QueueBatch int
	// DefaultTTLMs is used when an incoming envelope has ttl_ms=0. Zero selects
	// DefaultEnvelopeTTLMs.
	DefaultTTLMs uint64
	// MaxEnvelopesPerDevice caps queued envelopes per recipient; zero disables
	// the cap. It can be changed live with SetQueueSettings.
	MaxEnvelopesPerDevice int
	// HandshakeTimeout defaults to 5 seconds. Zero selects the default.
	HandshakeTimeout time.Duration
	// DevListThrottle is the minimum interval between DevList broadcasts
	// triggered by members connecting/disconnecting or updating their profile.
	// Zero selects DefaultDevListThrottle.
	DevListThrottle time.Duration
	// IdleTimeout closes an authenticated session that stays silent this long.
	// Zero selects DefaultIdleTimeout; a negative value disables the check.
	IdleTimeout time.Duration
	// PendingIdleTimeout is the equivalent for needs_pairing sessions. Zero
	// selects DefaultPendingIdleTimeout; a negative value disables the check.
	PendingIdleTimeout time.Duration
	// AllowedOrigins is the exact cross-origin allowlist for browser clients.
	// Same-host origins are always allowed. Non-browser clients without an
	// Origin header are accepted.
	AllowedOrigins []string
	Logger         *slog.Logger
	Now            func() time.Time
	Rand           io.Reader
}

// Server implements the necto/1 WSS endpoint as an http.Handler.
type Server struct {
	cfg              Config
	logger           *slog.Logger
	allowedOrigins   map[string]struct{}
	now              func() time.Time
	random           io.Reader
	handshakeTimeout time.Duration
	idleTimeout      time.Duration
	pendingIdle      time.Duration
	queueCfgMu       sync.RWMutex
	queueBatch       int
	defaultTTLMs     uint64
	maxEnvelopeQueue int
	upgrader         websocket.Upgrader

	mu      sync.Mutex
	conns   int
	online  map[string]map[*wsConn]struct{}
	pending map[string]map[*wsConn]struct{}

	devListMu    sync.Mutex
	devListEvery time.Duration
	devListLast  time.Time
	devListTimer *time.Timer

	relay *relayHub
}

// New validates cfg and returns a WebSocket endpoint handler.
func New(cfg Config) (*Server, error) {
	if cfg.Runtime == nil {
		return nil, errors.New("wss: runtime is required")
	}
	if cfg.Runtime.Identity() == nil || len(cfg.Runtime.Identity().DeviceID) != ids.DeviceIDSize {
		return nil, errors.New("wss: runtime identity is not loaded")
	}
	if len(cfg.Runtime.GroupID()) != ids.GroupIDSize {
		return nil, errors.New("wss: runtime group id is malformed")
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	random := cfg.Rand
	if random == nil {
		random = rand.Reader
	}
	hh := cfg.HandshakeTimeout
	if hh <= 0 {
		hh = DefaultHandshakeTimeout
	}
	idle := cfg.IdleTimeout
	if idle == 0 {
		idle = DefaultIdleTimeout
	}
	pendingIdle := cfg.PendingIdleTimeout
	if pendingIdle == 0 {
		pendingIdle = DefaultPendingIdleTimeout
	}
	batch := cfg.QueueBatch
	if batch <= 0 {
		batch = store.DefaultQueueBatch
	}
	if batch > store.MaxQueueBatch {
		batch = store.MaxQueueBatch
	}
	ttl := cfg.DefaultTTLMs
	if ttl == 0 {
		ttl = DefaultEnvelopeTTLMs
	}
	devListEvery := cfg.DevListThrottle
	if devListEvery <= 0 {
		devListEvery = DefaultDevListThrottle
	}
	capabilities := cfg.Capabilities
	if capabilities == 0 {
		capabilities = DefaultCapabilities
	}
	allowed := make(map[string]struct{}, len(cfg.AllowedOrigins))
	for _, origin := range cfg.AllowedOrigins {
		u, err := url.Parse(origin)
		if err != nil || u.Scheme == "" || u.Host == "" || u.Path != "" ||
			u.RawQuery != "" || u.Fragment != "" {
			return nil, fmt.Errorf("wss: invalid allowed origin %q", origin)
		}
		allowed[strings.TrimSuffix(origin, "/")] = struct{}{}
	}
	if cfg.MaxEnvelopesPerDevice < 0 {
		return nil, errors.New("wss: MaxEnvelopesPerDevice must not be negative")
	}
	s := &Server{
		cfg: cfg, logger: logger, allowedOrigins: allowed, now: now, random: random,
		handshakeTimeout: hh, idleTimeout: idle, pendingIdle: pendingIdle,
		queueBatch: batch, defaultTTLMs: ttl,
		maxEnvelopeQueue: cfg.MaxEnvelopesPerDevice,
		devListEvery:     devListEvery,
		online:           make(map[string]map[*wsConn]struct{}), pending: make(map[string]map[*wsConn]struct{}),
	}
	s.relay = newRelayHub(2 * time.Second)
	s.cfg.Capabilities = capabilities
	s.upgrader = websocket.Upgrader{
		ReadBufferSize:  4096,
		WriteBufferSize: 4096,
		Subprotocols:    []string{Subprotocol, LegacySubprotocol},
		CheckOrigin:     s.checkOrigin,
	}
	return s, nil
}

// SetQueueSettings applies queue limits to new envelopes and changes the live
// delivery window without a restart. batch and defaultTTLMs use the same
// zero/default normalisation as New; maxPerDevice <= 0 disables the cap.
func (s *Server) SetQueueSettings(batch int, defaultTTLMs uint64, maxPerDevice int) {
	if batch <= 0 {
		batch = store.DefaultQueueBatch
	}
	if batch > store.MaxQueueBatch {
		batch = store.MaxQueueBatch
	}
	if defaultTTLMs == 0 {
		defaultTTLMs = DefaultEnvelopeTTLMs
	}
	if maxPerDevice < 0 {
		maxPerDevice = 0
	}
	s.queueCfgMu.Lock()
	s.queueBatch = batch
	s.defaultTTLMs = defaultTTLMs
	s.maxEnvelopeQueue = maxPerDevice
	s.queueCfgMu.Unlock()
}

func (s *Server) queueSettings() (batch int, ttlMs uint64, maxPerDevice int) {
	s.queueCfgMu.RLock()
	defer s.queueCfgMu.RUnlock()
	return s.queueBatch, s.defaultTTLMs, s.maxEnvelopeQueue
}

// checkOrigin accepts non-browser clients (no Origin), same-host pages, and
// exact entries from web.allowed_origins. Never wildcard a browser origin.
func (s *Server) checkOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	if origin == "null" {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return false
	}
	if strings.EqualFold(u.Host, r.Host) {
		return true
	}
	_, ok := s.allowedOrigins[strings.TrimSuffix(origin, "/")]
	return ok
}

// ServeHTTP upgrades one request to a binary necto/1 WebSocket connection.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "WebSocket upgrades require GET", http.StatusMethodNotAllowed)
		return
	}
	if !hasSubprotocol(r, Subprotocol) && !hasSubprotocol(r, LegacySubprotocol) {
		http.Error(w, "Sec-WebSocket-Protocol must include necto.v1", http.StatusBadRequest)
		return
	}
	if !s.checkOrigin(r) {
		http.Error(w, "origin is not allowed", http.StatusForbidden)
		return
	}
	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		s.logger.Debug("wss upgrade failed", "error", err)
		return
	}
	s.mu.Lock()
	s.conns++
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.conns--
		s.mu.Unlock()
		_ = conn.Close()
	}()
	conn.SetReadLimit(frame.HeaderSize + frame.MaxPayload)
	ctx := r.Context()
	if err := s.serveTransport(ctx, newWebsocketFrameTransport(conn), handshake.BindingWSS, nil); err != nil {
		s.logger.Debug("wss connection ended", "error", err)
	}
}

func hasSubprotocol(r *http.Request, want string) bool {
	for _, p := range websocket.Subprotocols(r) {
		if p == want {
			return true
		}
	}
	return false
}

// ConnCount returns the number of currently active WebSocket connections.
func (s *Server) ConnCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.conns
}

type wsConn struct {
	server *Server
	c      FrameTransport
	ctx    context.Context

	writeMu sync.Mutex
	closed  bool
	sess    *session.Session

	// Queue delivery window for this connection. queuedInFlight holds message
	// ids already offered but not yet covered by a DeliveredAck; pushQueued
	// re-reads the queue head and skips these rows, so the outstanding window
	// stays bounded to queueBatch and late-arriving envelopes with older
	// timestamps are still delivered in order. It resets on reconnect.
	queueMu        sync.Mutex
	queuedInFlight map[string]struct{}
}

// ServeFrameTransport runs the authenticated necto/1 session loop over an
// already established ordered frame transport. The QUIC transport uses this
// hook with handshake.BindingQUIC and the TLS exporter; WebSocket calls it
// internally with BindingWSS. The server keeps one shared online map so
// broadcasts, revocation and pairing work across both transports.
func (s *Server) ServeFrameTransport(ctx context.Context, tr FrameTransport, binding handshake.BindingMethod, bindingData []byte) error {
	if tr == nil {
		return errors.New("wss: nil frame transport")
	}
	s.mu.Lock()
	s.conns++
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.conns--
		s.mu.Unlock()
		_ = tr.Close()
	}()
	return s.serveTransport(ctx, tr, binding, bindingData)
}

func (s *Server) serveTransport(ctx context.Context, c FrameTransport, binding handshake.BindingMethod, bindingData []byte) error {
	wc := &wsConn{server: s, c: c, ctx: ctx}
	rt := s.cfg.Runtime
	hs, err := handshake.NewServer(handshake.ServerConfig{
		Identity: rt.Identity(), Binding: binding, BindingData: bindingData,
		Capabilities: s.cfg.Capabilities, GroupID: rt.GroupID(),
		KeyEpoch: rt.Epoch(), PeerLookup: rt.PeerLookup(ctx),
		PairingPeerLookup: rt.PairingPeerLookup(ctx),
		AllowPairing:      s.cfg.AllowPairing, Rand: s.random, Now: s.now,
	})
	if err != nil {
		return fmt.Errorf("create server handshake: %w", err)
	}
	if err := c.SetReadDeadline(s.now().Add(s.handshakeTimeout)); err != nil {
		return err
	}
	f, err := wc.readFrame()
	if err != nil {
		return fmt.Errorf("read Hello: %w", err)
	}
	if f.Type != frame.TypeHandshake {
		return wc.failHandshake(protocol.ErrBadHS, "first frame must be HANDSHAKE")
	}
	ack, err := hs.HandleHello(f.Payload)
	if err != nil {
		return wc.handshakeError(err)
	}
	if err := wc.writeFrame(frame.Frame{Type: frame.TypeHandshake, Payload: ack}); err != nil {
		return err
	}
	f, err = wc.readFrame()
	if err != nil {
		return fmt.Errorf("read Auth: %w", err)
	}
	if f.Type != frame.TypeHandshake {
		return wc.failHandshake(protocol.ErrBadHS, "second frame must be HANDSHAKE(Auth)")
	}
	authOK, res, err := hs.HandleAuth(f.Payload)
	if err != nil {
		return wc.handshakeError(err)
	}
	if err := wc.writeFrame(frame.Frame{Type: frame.TypeHandshake, Payload: authOK}); err != nil {
		return err
	}
	// The handshake deadline must not terminate an established session.
	if err := c.SetReadDeadline(time.Time{}); err != nil {
		return err
	}
	sess, err := session.NewServer(res.C2S, res.S2C)
	if err != nil {
		return fmt.Errorf("create server session: %w", err)
	}
	wc.sess = sess
	defer wc.closeSession()
	peerID := append([]byte(nil), res.PeerDeviceID...)
	idle := s.idleTimeout
	if !res.NeedsPairing {
		if err := rt.Store.TouchMember(ctx, peerID, s.now().UnixMilli()); err != nil {
			s.logger.Warn("touch authenticated member failed", "device_id", fmt.Sprintf("%x", peerID), "error", err)
			return err
		}
		firstOnline := s.addOnline(peerID, wc)
		defer func() {
			if s.removeOnline(peerID, wc) {
				s.presenceChanged()
			}
		}()
		if firstOnline {
			s.presenceChanged()
		}
		if err := wc.sendDevList(ctx); err != nil {
			return fmt.Errorf("send initial DevList: %w", err)
		}
		if err := wc.pushKeyAckReceipts(ctx, peerID); err != nil {
			return fmt.Errorf("push queued key ack receipts: %w", err)
		}
		if err := wc.pushKeyGrants(ctx, peerID); err != nil {
			return fmt.Errorf("push queued key grants: %w", err)
		}
		if err := wc.pushQueued(ctx, peerID); err != nil {
			return fmt.Errorf("push queued envelopes: %w", err)
		}
	} else {
		// needs_pairing sessions are only allowed to carry Pair* Controls. They
		// are tracked so the hub can relay the other half of the pairing flow.
		idle = s.pendingIdle
		s.addPending(peerID, wc)
		defer s.removePending(peerID, wc)
	}
	for {
		// Refresh the idle deadline before every read. Without it a silently
		// dead peer keeps its slot in the online map until the kernel gives
		// up on TCP, which can be never for a NAT that dropped the mapping.
		if idle > 0 {
			if err := c.SetReadDeadline(s.now().Add(idle)); err != nil {
				return err
			}
		}
		f, err := wc.readFrame()
		if err != nil {
			return err
		}
		if !f.Type.Known() {
			// Unknown frame types must be ignored for forward compatibility.
			continue
		}
		switch f.Type {
		case frame.TypePing:
			if len(f.Payload) != 8 {
				return fmt.Errorf("wss: PING payload is %d bytes, want 8", len(f.Payload))
			}
			if err := wc.writeFrame(frame.Frame{Type: frame.TypePong, Payload: f.Payload}); err != nil {
				return err
			}
		case frame.TypePong:
			// Heartbeat reply; no state change.
		case frame.TypeClose:
			return nil
		case frame.TypeHandshake:
			return fmt.Errorf("wss: duplicate handshake after session established")
		case frame.TypeSealed:
			more, err := wc.handleSealed(ctx, sess, res, peerID, f)
			if err != nil {
				// Session-layer errors terminate the connection; the peer can
				// reconnect and re-authenticate from scratch.
				return err
			}
			if !more {
				return nil
			}
		case frame.TypeBlobChunk:
			if s.cfg.Chunks == nil {
				return errors.New("wss: chunk storage is not configured")
			}
			plain, err := sess.OpenPayload(f)
			if err != nil {
				return err
			}
			cf, err := transfer.DecodeChunkFrame(plain)
			if err != nil {
				return fmt.Errorf("wss: decode chunk frame: %w", err)
			}
			id := ids.ChunkID(cf.Chunk)
			if err := s.cfg.Chunks.Put(id, cf.Chunk); err != nil {
				return fmt.Errorf("wss: store uploaded chunk: %w", err)
			}
			// No response is defined for an uploaded chunk. Frames on one
			// WebSocket message stream are ordered, so a following FileOffer
			// can rely on the bytes being durable.
		default:
			// TypeError/RELAY_* are not valid in the NAS WebSocket binding.
			// Known-but-unsupported frames are ignored where the protocol says
			// unknown/unsupported types are non-fatal.
		}
	}
}

// handleSealed opens one SEALED frame, enforces the pairing policy and
// dispatches the inner message. It returns false when the peer sent Bye.
func (wc *wsConn) handleSealed(ctx context.Context, sess *session.Session, res *handshake.Result, peerID []byte, f frame.Frame) (bool, error) {
	s := wc.server
	m, err := sess.Open(f)
	if err != nil {
		return false, err
	}
	if err := session.CheckPairingPolicy(m, res.NeedsPairing); err != nil {
		if sendErr := wc.sendError(ctx, protocol.ErrNotPaired, "pairing required before this message"); sendErr != nil {
			return false, sendErr
		}
		return false, err
	}
	switch m.Kind {
	case frame.SealedEnvelope:
		if res.NeedsPairing {
			return false, session.ErrPairingRequired
		}
		env, err := envelope.Decode(m.Payload)
		if err != nil {
			return false, fmt.Errorf("wss: decode envelope: %w", err)
		}
		if !sameBytes(env.Sender, peerID) {
			if err := wc.sendEnvelopeReject(ctx, env.MsgID, protocol.ErrBadSig, "sender does not match authenticated peer"); err != nil {
				return false, err
			}
			return true, nil
		}
		if !env.BodyType.Known() {
			if err := wc.sendEnvelopeReject(ctx, env.MsgID, protocol.ErrUnsupportedType,
				"unsupported body type: 当前 Necto 版本过旧，请升级 Necto 后重试"); err != nil {
				return false, err
			}
			return true, nil
		}
		if !sameBytes(env.GroupID, s.cfg.Runtime.GroupID()) {
			if err := wc.sendEnvelopeReject(ctx, env.MsgID, protocol.ErrNotMember, "envelope group does not match hub"); err != nil {
				return false, err
			}
			return true, nil
		}
		nowMs := s.now().UnixMilli()
		_, ttlMs, maxPerDevice := s.queueSettings()
		enq, err := s.cfg.Runtime.Store.EnqueueEnvelope(ctx, env, nowMs, ttlMs)
		if err != nil {
			code := envelopeRejectCode(err)
			if sendErr := wc.sendEnvelopeReject(ctx, env.MsgID, code, err.Error()); sendErr != nil {
				return false, sendErr
			}
			return true, nil
		}
		if !enq.Duplicate && maxPerDevice > 0 {
			for _, recipient := range enq.Recipients {
				if _, trimErr := s.cfg.Runtime.Store.TrimQueuedEnvelopes(ctx, recipient, maxPerDevice, nowMs); trimErr != nil {
					s.logger.Debug("trim queued envelopes failed", "error", trimErr)
				}
			}
		}
		if err := wc.sendControl(ctx, protocol.MsgEnvelopeAck, map[uint8]any{
			1: append([]byte(nil), env.MsgID...), 2: enq.QueuedAtMs,
		}); err != nil {
			return false, err
		}
		if !enq.Duplicate {
			// Route online delivery through the same per-connection window as
			// reconnect catch-up: it never keeps more than QueueBatch envelopes
			// outstanding ahead of the receiver's DeliveredAck.
			s.pushQueuedToOnline(ctx, enq.Recipients)
		} else {
			// A sender retry of the same msg_id can recover a lost
			// application-level ClipAck. Re-offer it to recipients that are
			// still pending or were delivered but never acknowledged.
			recipients, pushErr := s.cfg.Runtime.Store.PushableEnvelopeRecipients(
				ctx, enq.EnvelopeID, s.now().UnixMilli())
			if pushErr != nil {
				s.logger.Debug("duplicate envelope recipients lookup failed", "error", pushErr)
			} else {
				s.pushEnvelopeToOnline(recipients, m.Payload)
			}
		}
	case frame.SealedControl:
		c, err := frame.DecodeControl(m.Payload)
		if err != nil {
			return false, fmt.Errorf("wss: decode control: %w", err)
		}
		switch c.Type {
		case protocol.MsgDeliveredAck:
			recipient, msgIDs, err := decodeDeliveredAck(c)
			if err != nil {
				return false, err
			}
			if !sameBytes(recipient, peerID) {
				if err := wc.sendError(ctx, protocol.ErrBadFrame, "DeliveredAck recipient does not match session"); err != nil {
					return false, err
				}
				return false, ErrBadControl
			}
			if _, err := s.cfg.Runtime.Store.AckDelivered(ctx, peerID, msgIDs, s.now().UnixMilli()); err != nil {
				if sendErr := wc.sendError(ctx, protocol.ErrInternal, "cannot apply DeliveredAck"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			wc.queueMu.Lock()
			for _, msgID := range msgIDs {
				delete(wc.queuedInFlight, string(msgID))
			}
			wc.queueMu.Unlock()
			// An ack frees window slots even when the row was already delivered;
			// always try to refill them from the queue head (skipping in-flight rows).
			if err := wc.pushQueued(ctx, peerID); err != nil {
				return false, err
			}
		case protocol.MsgBye:
			return false, nil
		case protocol.MsgKeyAck:
			body, err := codec.Encode(c.Msg)
			if err != nil {
				return false, fmt.Errorf("%w: KeyAck body", ErrBadControl)
			}
			ack, err := keygrant.DecodeKeyAck(body)
			if err != nil {
				return false, fmt.Errorf("%w: KeyAck: %v", ErrBadControl, err)
			}
			receipt, changed, err := s.cfg.Runtime.Store.AckKeyGrantWithReceipt(
				ctx, peerID, ack.GrantID, ack.Epoch, s.now().UnixMilli())
			if err != nil {
				if errors.Is(err, store.ErrNotFound) || errors.Is(err, store.ErrInvalidEnvelope) {
					s.logger.Debug("ignoring unmatched KeyAck", "grant_id", fmt.Sprintf("%x", ack.GrantID))
					return true, nil
				}
				if sendErr := wc.sendError(ctx, protocol.ErrInternal, "cannot apply KeyAck"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			if changed {
				if err := wc.pushKeyGrants(ctx, peerID); err != nil {
					return false, err
				}
			}
			if len(receipt.Actor) == ids.DeviceIDSize {
				// The hub acknowledges the grant itself; this second copy is a
				// receipt for the sender, using the same KeyAck body. It is
				// durable and replayed on the sender's next connection.
				s.pushKeyAckReceiptsToOnline(receipt.Actor)
			}
		case protocol.MsgMemberProfile:
			if err := s.updateMemberProfile(ctx, c, peerID); err != nil {
				s.logger.Debug("member profile rejected", "error", err)
				if sendErr := wc.sendError(ctx, protocol.ErrInvalidContent, "MemberProfile rejected"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			s.presenceChanged()
			return true, nil
		case protocol.MsgKeyRotate:
			body, err := codec.Encode(c.Msg)
			if err != nil {
				return false, fmt.Errorf("%w: KeyRotate body", ErrBadControl)
			}
			rotate, err := rotation.DecodeRotate(body)
			if err != nil || !bytes.Equal(rotate.GroupID, s.cfg.Runtime.GroupID()) {
				if sendErr := wc.sendError(ctx, protocol.ErrInvalidContent, "invalid KeyRotate"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			if err := s.cfg.Runtime.AdvanceEpoch(ctx, rotate.PreviousEpoch, rotate.Epoch); err != nil {
				if sendErr := wc.sendError(ctx, protocol.ErrUnknownEpoch, "KeyRotate epoch does not follow current epoch"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			s.broadcastControlExcept(ctx, c, wc)
			return true, nil
		case protocol.MsgRevoke:
			body, err := codec.Encode(c.Msg)
			if err != nil {
				return false, fmt.Errorf("%w: Revoke body", ErrBadControl)
			}
			revoke, err := rotation.DecodeRevoke(body)
			if err != nil || !bytes.Equal(revoke.GroupID, s.cfg.Runtime.GroupID()) ||
				bytes.Equal(revoke.DeviceID, s.cfg.Runtime.DeviceID()) {
				if sendErr := wc.sendError(ctx, protocol.ErrInvalidContent, "invalid Revoke"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			if err := s.cfg.Runtime.AdvanceEpoch(ctx, revoke.PreviousEpoch, revoke.Epoch); err != nil {
				if sendErr := wc.sendError(ctx, protocol.ErrUnknownEpoch, "Revoke epoch does not follow current epoch"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			if err := s.cfg.Runtime.Store.RevokeMember(ctx, revoke.DeviceID, s.now().UnixMilli(), peerID); err != nil {
				if sendErr := wc.sendError(ctx, protocol.ErrNotMember, "cannot revoke member"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			if _, err := s.cfg.Runtime.Store.PurgeMemberQueues(ctx, revoke.DeviceID); err != nil {
				s.logger.Warn("purge revoked member queues failed", "error", err)
			}
			s.evictOnline(revoke.DeviceID)
			s.broadcastDevList(ctx)
			s.broadcastControlExcept(ctx, c, wc)
			return true, nil
		case protocol.MsgPing:
			nonce, err := codec.GetBytes(c.Msg, 1)
			if err != nil || len(nonce) != 8 {
				return false, fmt.Errorf("%w: Ping nonce", ErrBadControl)
			}
			sentAt, err := codec.GetInt(c.Msg, 2)
			if err != nil {
				return false, fmt.Errorf("%w: Ping sent_at_ms", ErrBadControl)
			}
			if err := wc.sendControl(ctx, protocol.MsgPong, map[uint8]any{1: nonce, 2: sentAt}); err != nil {
				return false, err
			}
		case protocol.MsgPong:
			// Heartbeat reply; no state change.
		case protocol.MsgPairHello, protocol.MsgPairConfirm:
			// A needs_pairing candidate initiates or finishes PairHello/Confirm.
			// Forward the original Pair control to every online trusted member;
			// only the inviter whose one-time token matches will respond.
			if !res.NeedsPairing {
				if err := wc.sendError(ctx, protocol.ErrBadFrame, "PairHello/PairConfirm is only valid on a needs_pairing session"); err != nil {
					return false, err
				}
				return true, nil
			}
			s.broadcastControl(ctx, s.snapshotOnline(), c)
			return true, nil
		case protocol.MsgPairReject:
			// PairReject is used in both directions. A candidate cancels a
			// pair attempt for one URI's inviter; an inviter rejects a
			// repeated/expired QR for one pending candidate. Route by the
			// device IDs instead of broadcasting, and bind the claimed sender
			// to the authenticated peer so another member cannot spoof it.
			reject, err := pairing.DecodePairRejectControl(c)
			if err != nil {
				if sendErr := wc.sendError(ctx, protocol.ErrBadFrame, "invalid PairReject"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			if res.NeedsPairing {
				if !sameBytes(reject.CandidateDeviceID, peerID) {
					if sendErr := wc.sendError(ctx, protocol.ErrBadFrame, "PairReject candidate does not match session"); sendErr != nil {
						return false, sendErr
					}
					return true, nil
				}
				s.broadcastControl(ctx, s.snapshotOnlineMember(reject.InviterDeviceID), c)
				return true, nil
			}
			if !sameBytes(reject.InviterDeviceID, peerID) {
				if sendErr := wc.sendError(ctx, protocol.ErrBadFrame, "PairReject inviter does not match session"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			s.broadcastControl(ctx, s.snapshotPendingMember(reject.CandidateDeviceID), c)
			return true, nil
		case protocol.MsgPairAccept:
			// A trusted inviter answers the candidate. PairAccept has no
			// explicit target, so relay it to all needs_pairing sessions; a
			// client ignores accepts whose inviter does not match its QR.
			if res.NeedsPairing {
				if err := wc.sendError(ctx, protocol.ErrBadFrame, "PairAccept is only valid from a trusted member"); err != nil {
					return false, err
				}
				return true, nil
			}
			s.broadcastControl(ctx, s.snapshotPending(), c)
			return true, nil
		case protocol.MsgMemberAdmit:
			if res.NeedsPairing {
				return false, session.ErrPairingRequired
			}
			if err := s.admitMember(ctx, c, peerID); err != nil {
				s.logger.Warn("member admit rejected", "error", err)
				if sendErr := wc.sendError(ctx, protocol.ErrInvalidContent, "MemberAdmit rejected"); sendErr != nil {
					return false, sendErr
				}
				return true, nil
			}
			s.broadcastDevList(ctx)
			return true, nil
		case protocol.MsgDevList:
			if err := wc.sendError(ctx, protocol.ErrUnsupportedType, "DevList is pushed by the hub; client requests are not supported"); err != nil {
				return false, err
			}
		case protocol.MsgChunkFetch:
			if s.cfg.Chunks == nil {
				if err := wc.sendError(ctx, protocol.ErrUnsupportedType, "chunk storage is not configured"); err != nil {
					return false, err
				}
				return true, nil
			}
			body, err := codec.Encode(c.Msg)
			if err != nil {
				return false, fmt.Errorf("%w: ChunkFetch body", ErrBadControl)
			}
			fetch, err := transfer.DecodeChunkFetch(body)
			if err != nil {
				return false, fmt.Errorf("wss: decode ChunkFetch: %w", err)
			}
			for _, want := range fetch.Want {
				ct, err := s.cfg.Chunks.Get(want.ChunkID)
				if err != nil {
					s.logger.Debug("ChunkFetch misses CAS entry", "chunk_id", fmt.Sprintf("%x", want.ChunkID))
					continue
				}
				if uint32(len(ct)) != want.ChunkLen {
					continue
				}
				cf := transfer.ChunkFrame{
					TransferID: fetch.TransferID, Index: want.Index, Offset: want.Offset,
					ChunkLen: want.ChunkLen, Chunk: ct,
				}
				plain, err := cf.Encode()
				if err != nil {
					return false, err
				}
				if err := wc.sendChunk(plain); err != nil {
					return false, err
				}
			}
		default:
			if err := wc.sendError(ctx, protocol.ErrUnsupportedType,
				"unsupported control type: 当前 Necto 版本过旧，请升级 Necto 后重试"); err != nil {
				return false, err
			}
		}
	case frame.SealedKeyGrant:
		if res.NeedsPairing {
			return false, session.ErrPairingRequired
		}
		g, err := keygrant.Decode(m.Payload)
		if err != nil {
			return false, fmt.Errorf("wss: decode KeyGrant: %w", err)
		}
		if !bytes.Equal(g.GroupID, s.cfg.Runtime.GroupID()) {
			if sendErr := wc.sendError(ctx, protocol.ErrNotMember, "KeyGrant group does not match hub"); sendErr != nil {
				return false, sendErr
			}
			return true, nil
		}
		target, err := s.cfg.Runtime.Store.GetMember(ctx, g.GrantTo)
		if err != nil || target.State != 0 {
			if sendErr := wc.sendError(ctx, protocol.ErrNotMember, "KeyGrant recipient is not an active member"); sendErr != nil {
				return false, sendErr
			}
			return true, nil
		}
		// We persist the grant before notifying the recipient so an offline
		// target can fetch it on its next handshake. The hub never decrypts it.
		_, duplicate, err := s.cfg.Runtime.Store.EnqueueKeyGrant(ctx, g, peerID, s.now().UnixMilli(), 0)
		if err != nil {
			if sendErr := wc.sendError(ctx, protocol.ErrInternal, "cannot queue KeyGrant"); sendErr != nil {
				return false, sendErr
			}
			return true, nil
		}
		s.pushKeyGrantToOnline(target.DeviceID, m.Payload)
		if duplicate {
			// The sender retried a KeyGrant because its prior KeyAck receipt
			// may have been lost. EnqueueKeyGrant re-armed the receipt; push
			// it back now so the sender can stop retrying.
			if err := wc.pushKeyAckReceipts(ctx, peerID); err != nil {
				return false, err
			}
		}
		return true, nil
	default:
		// Unknown sealed kinds are ignored (forward compatibility).
	}
	return true, nil
}

func decodeDeliveredAck(c frame.Control) ([]byte, [][]byte, error) {
	recipient, err := codec.GetBytes(c.Msg, 1)
	if err != nil {
		return nil, nil, fmt.Errorf("%w: recipient_device: %v", ErrBadControl, err)
	}
	arr, err := codec.GetArray(c.Msg, 2)
	if err != nil {
		return nil, nil, fmt.Errorf("%w: msg_ids: %v", ErrBadControl, err)
	}
	idsOut := make([][]byte, len(arr))
	for i, v := range arr {
		id, err := codec.AsBytes(v)
		if err != nil {
			return nil, nil, fmt.Errorf("%w: msg_ids[%d]: %v", ErrBadControl, i, err)
		}
		idsOut[i] = id
	}
	return recipient, idsOut, nil
}

func envelopeRejectCode(err error) protocol.ErrorCode {
	switch {
	case errors.Is(err, store.ErrNotMember), errors.Is(err, store.ErrGroupMismatch):
		return protocol.ErrNotMember
	case errors.Is(err, store.ErrMemberRevoked):
		return protocol.ErrRevoked
	case errors.Is(err, store.ErrInvalidEnvelope):
		return protocol.ErrInvalidContent
	default:
		return protocol.ErrInternal
	}
}

func (wc *wsConn) pushQueued(ctx context.Context, deviceID []byte) error {
	wc.queueMu.Lock()
	defer wc.queueMu.Unlock()
	batch, _, _ := wc.server.queueSettings()
	if batch <= 0 {
		batch = store.DefaultQueueBatch
	}
	if len(wc.queuedInFlight) >= batch {
		return nil
	}
	// Re-read from the head and skip rows that were already offered on this
	// connection. The in-flight set is at most batch entries, so this stays a
	// single bounded query and still picks up envelopes with older timestamps
	// that arrive while the connection is open (unlike a monotonic cursor).
	items, err := wc.server.cfg.Runtime.Store.ListQueuedEnvelopes(
		ctx, deviceID, wc.server.now().UnixMilli(), batch)
	if err != nil {
		return err
	}
	for _, item := range items {
		if len(wc.queuedInFlight) >= batch {
			break
		}
		key := string(item.MsgID)
		if _, inFlight := wc.queuedInFlight[key]; inFlight {
			continue
		}
		if err := wc.sendMessage(frame.Message{
			Kind: frame.SealedEnvelope, Payload: item.EnvelopeBytes,
		}); err != nil {
			return err
		}
		if wc.queuedInFlight == nil {
			wc.queuedInFlight = make(map[string]struct{}, batch)
		}
		wc.queuedInFlight[key] = struct{}{}
	}
	return nil
}

// sendDevList pushes a complete member snapshot (including the optional
// id_pub/x_pub fields required for local peer-table maintenance). The hub
// sends it before queued KeyGrants/envelopes and again after membership changes.
func (wc *wsConn) sendDevList(ctx context.Context) error {
	members, err := wc.server.cfg.Runtime.Store.ListMembers(ctx, false)
	if err != nil {
		return err
	}
	online := make(map[string]bool)
	wc.server.mu.Lock()
	for id, set := range wc.server.online {
		online[id] = len(set) > 0
	}
	wc.server.mu.Unlock()
	items := make([]any, 0, len(members))
	for _, m := range members {
		var lastSeen int64
		if m.LastSeenMs != nil {
			lastSeen = *m.LastSeenMs
		}
		items = append(items, map[uint8]any{
			1: m.DeviceID, 2: m.Name, 3: online[string(m.DeviceID)], 4: lastSeen,
			5: m.Capabilities, 6: m.Platform, 7: version.Version, 8: wc.server.cfg.Runtime.Epoch(),
			9: m.IDPub, 10: m.XPub,
		})
	}
	return wc.sendControl(ctx, protocol.MsgDevList, map[uint8]any{
		1: items, 2: true, 3: wc.server.now().UnixMilli(),
	})
}

func (s *Server) broadcastControlExcept(ctx context.Context, c frame.Control, except *wsConn) {
	for _, target := range s.snapshotOnline() {
		if target == except {
			continue
		}
		if err := target.sendControl(ctx, c.Type, c.Msg); err != nil {
			_ = target.c.Close()
		}
	}
}

// evictOnline closes every live trusted connection for a revoked device and
// removes it from the online map immediately. Its handlers will still run their
// deferred cleanup, which is harmless.
func (s *Server) evictOnline(deviceID []byte) {
	key := string(deviceID)
	s.mu.Lock()
	targets := make([]*wsConn, 0)
	for c := range s.online[key] {
		targets = append(targets, c)
	}
	delete(s.online, key)
	// A revoked device that was in the middle of a re-pairing handshake sits
	// in pending, not online; drop those sessions too so it cannot keep
	// talking to the hub while the revocation is in effect.
	for c := range s.pending[key] {
		targets = append(targets, c)
	}
	delete(s.pending, key)
	s.mu.Unlock()
	for _, c := range targets {
		_ = c.c.Close()
	}
	if s.relay != nil {
		s.relay.drop(deviceID)
	}
}

func (s *Server) broadcastDevList(ctx context.Context) {
	for _, target := range s.snapshotOnline() {
		if err := target.sendDevList(ctx); err != nil {
			_ = target.c.Close()
		}
	}
}

// OnlineDeviceIDs returns the lowercase-hex ids of trusted members that
// currently have at least one authenticated WSS or QUIC connection. It reads
// the same live map that DevList uses, so the admin API and desktop device
// lists cannot disagree about who is online.
func (s *Server) OnlineDeviceIDs() map[string]bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]bool, len(s.online))
	for id, set := range s.online {
		if len(set) > 0 {
			out[hex.EncodeToString([]byte(id))] = true
		}
	}
	return out
}

// presenceChanged broadcasts a fresh DevList after an online/offline or
// profile change. Bursts are coalesced so at most one snapshot goes out per
// devListEvery interval; the delayed snapshot sees the latest online map.
func (s *Server) presenceChanged() {
	s.devListMu.Lock()
	if s.devListTimer != nil {
		s.devListMu.Unlock()
		return
	}
	now := s.now()
	wait := s.devListEvery - now.Sub(s.devListLast)
	if wait <= 0 {
		s.devListLast = now
		s.devListMu.Unlock()
		// Do not hold up the connection that triggered this change on writes
		// to other (possibly slow) peers.
		go s.broadcastDevList(context.Background())
		return
	}
	s.devListTimer = time.AfterFunc(wait, func() {
		s.devListMu.Lock()
		s.devListTimer = nil
		s.devListLast = s.now()
		s.devListMu.Unlock()
		s.broadcastDevList(context.Background())
	})
	s.devListMu.Unlock()
}

func (wc *wsConn) pushKeyGrants(ctx context.Context, deviceID []byte) error {
	batch, _, _ := wc.server.queueSettings()
	items, err := wc.server.cfg.Runtime.Store.ListPendingKeyGrants(
		ctx, deviceID, wc.server.now().UnixMilli(), batch)
	if err != nil {
		return err
	}
	for _, item := range items {
		if err := wc.sendMessage(frame.Message{Kind: frame.SealedKeyGrant, Payload: item.Body}); err != nil {
			return err
		}
	}
	return nil
}

// pushKeyAckReceipts delivers durable proof that other members acknowledged
// grants issued by deviceID. The key_grants queue itself only records that
// the recipient acknowledged to the hub; this is the sender-facing receipt.
func (wc *wsConn) pushKeyAckReceipts(ctx context.Context, deviceID []byte) error {
	batch, _, _ := wc.server.queueSettings()
	items, err := wc.server.cfg.Runtime.Store.ListPendingKeyAckReceipts(
		ctx, deviceID, batch)
	if err != nil {
		return err
	}
	if len(items) == 0 {
		return nil
	}
	delivered := make([][]byte, 0, len(items))
	for _, item := range items {
		if err := wc.sendControl(ctx, protocol.MsgKeyAck, map[uint8]any{
			1: item.Epoch, 2: item.GrantID,
		}); err != nil {
			if len(delivered) > 0 {
				_ = wc.server.cfg.Runtime.Store.MarkKeyAckReceiptsDelivered(
					context.Background(), delivered, wc.server.now().UnixMilli())
			}
			return err
		}
		delivered = append(delivered, item.GrantID)
	}
	return wc.server.cfg.Runtime.Store.MarkKeyAckReceiptsDelivered(
		ctx, delivered, wc.server.now().UnixMilli())
}

func (s *Server) pushKeyAckReceiptsToOnline(actor []byte) {
	if len(actor) != ids.DeviceIDSize {
		return
	}
	s.mu.Lock()
	targets := make([]*wsConn, 0)
	for c := range s.online[string(actor)] {
		targets = append(targets, c)
	}
	s.mu.Unlock()
	for _, c := range targets {
		if err := c.pushKeyAckReceipts(context.Background(), actor); err != nil {
			_ = c.c.Close()
		}
	}
}

func (s *Server) pushKeyGrantToOnline(recipient []byte, payload []byte) {
	s.mu.Lock()
	targets := make([]*wsConn, 0)
	for c := range s.online[string(recipient)] {
		targets = append(targets, c)
	}
	s.mu.Unlock()
	m := frame.Message{Kind: frame.SealedKeyGrant, Payload: payload}
	for _, c := range targets {
		if err := c.sendMessage(m); err != nil {
			_ = c.c.Close()
		}
	}
}

func (wc *wsConn) sendControl(ctx context.Context, typ protocol.MessageType, fields map[uint8]any) error {
	_ = ctx
	c := frame.Control{Type: typ, Msg: fields}
	if err := c.Validate(); err != nil {
		return err
	}
	payload, err := c.Encode()
	if err != nil {
		return err
	}
	return wc.sendMessage(frame.Message{Kind: frame.SealedControl, Payload: payload})
}

func (wc *wsConn) sendEnvelopeReject(ctx context.Context, msgID []byte, code protocol.ErrorCode, reason string) error {
	_ = ctx
	return wc.sendControl(ctx, protocol.MsgEnvelopeReject, map[uint8]any{
		1: append([]byte(nil), msgID...), 2: uint16(code), 3: reason,
	})
}

func (wc *wsConn) sendError(ctx context.Context, code protocol.ErrorCode, message string) error {
	_ = ctx
	return wc.sendControl(ctx, protocol.MsgError, map[uint8]any{
		1: uint16(code), 2: message, 3: any(nil), 4: any(nil),
	})
}

func (wc *wsConn) sendChunk(plaintext []byte) error {
	wc.writeMu.Lock()
	defer wc.writeMu.Unlock()
	if wc.closed || wc.sess == nil {
		return errConnClosed
	}
	f, err := wc.sess.SealPayload(frame.TypeBlobChunk, 0, plaintext, wc.server.random)
	if err != nil {
		return err
	}
	return wc.writeFrameLocked(f)
}

func (wc *wsConn) sendMessage(m frame.Message) error {
	wc.writeMu.Lock()
	defer wc.writeMu.Unlock()
	if wc.closed || wc.sess == nil {
		return errConnClosed
	}
	f, err := wc.sess.Seal(m, 0, wc.server.random)
	if err != nil {
		return err
	}
	return wc.writeFrameLocked(f)
}

func (wc *wsConn) readFrame() (frame.Frame, error) {
	return wc.c.ReadFrame()
}

func (wc *wsConn) writeFrame(f frame.Frame) error {
	wc.writeMu.Lock()
	defer wc.writeMu.Unlock()
	if wc.closed {
		return errConnClosed
	}
	return wc.writeFrameLocked(f)
}

func (wc *wsConn) writeFrameLocked(f frame.Frame) error {
	_ = wc.c.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return wc.c.WriteFrame(f)
}

func (wc *wsConn) closeSession() {
	wc.writeMu.Lock()
	defer wc.writeMu.Unlock()
	if wc.closed {
		return
	}
	wc.closed = true
	if wc.sess != nil {
		wc.sess.Close()
		wc.sess = nil
	}
}

// addOnline records a live connection and reports whether it is the device's
// first one (i.e. the device just came online).
func (s *Server) addOnline(deviceID []byte, c *wsConn) bool {
	key := string(deviceID)
	s.mu.Lock()
	defer s.mu.Unlock()
	set := s.online[key]
	if set == nil {
		set = make(map[*wsConn]struct{})
		s.online[key] = set
	}
	first := len(set) == 0
	set[c] = struct{}{}
	return first
}

// removeOnline removes a live connection and reports whether the device has no
// remaining connection (i.e. it just went offline).
func (s *Server) removeOnline(deviceID []byte, c *wsConn) bool {
	key := string(deviceID)
	s.mu.Lock()
	defer s.mu.Unlock()
	set := s.online[key]
	if set == nil {
		return false
	}
	delete(set, c)
	if len(set) == 0 {
		delete(s.online, key)
		return true
	}
	return false
}

func (s *Server) addPending(deviceID []byte, c *wsConn) {
	key := string(deviceID)
	s.mu.Lock()
	defer s.mu.Unlock()
	set := s.pending[key]
	if set == nil {
		set = make(map[*wsConn]struct{})
		s.pending[key] = set
	}
	set[c] = struct{}{}
}

func (s *Server) removePending(deviceID []byte, c *wsConn) {
	key := string(deviceID)
	s.mu.Lock()
	defer s.mu.Unlock()
	set := s.pending[key]
	if set == nil {
		return
	}
	delete(set, c)
	if len(set) == 0 {
		delete(s.pending, key)
	}
}

func (s *Server) snapshotOnline() []*wsConn {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []*wsConn
	for _, set := range s.online {
		for c := range set {
			out = append(out, c)
		}
	}
	return out
}

func (s *Server) snapshotOnlineMember(deviceID []byte) []*wsConn {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*wsConn, 0, len(s.online[string(deviceID)]))
	for c := range s.online[string(deviceID)] {
		out = append(out, c)
	}
	return out
}

func (s *Server) snapshotPending() []*wsConn {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []*wsConn
	for _, set := range s.pending {
		for c := range set {
			out = append(out, c)
		}
	}
	return out
}

func (s *Server) snapshotPendingMember(deviceID []byte) []*wsConn {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*wsConn, 0, len(s.pending[string(deviceID)]))
	for c := range s.pending[string(deviceID)] {
		out = append(out, c)
	}
	return out
}

func (s *Server) broadcastControl(ctx context.Context, targets []*wsConn, c frame.Control) {
	for _, target := range targets {
		if err := target.sendControl(ctx, c.Type, c.Msg); err != nil {
			// Wake the target's reader; its handler removes the connection from
			// the online/pending map and the sender can retry later.
			_ = target.c.Close()
		}
	}
}

// admitMember handles a NAS-local MemberAdmit Control from an already trusted
// member. The hub derives no trust from the frame sender itself: that sender
// was authenticated by the normal handshake against the hub member table.
func (s *Server) admitMember(ctx context.Context, c frame.Control, actor []byte) error {
	deviceID, err := codec.GetBytes(c.Msg, 1)
	if err != nil {
		return fmt.Errorf("device_id: %w", err)
	}
	idPub, err := codec.GetBytes(c.Msg, 2)
	if err != nil {
		return fmt.Errorf("id_pub: %w", err)
	}
	xPub, err := codec.GetBytes(c.Msg, 3)
	if err != nil {
		return fmt.Errorf("x_pub: %w", err)
	}
	name, err := codec.GetText(c.Msg, 4)
	if err != nil {
		return fmt.Errorf("name: %w", err)
	}
	platform, err := codec.GetUint8(c.Msg, 5)
	if err != nil {
		return fmt.Errorf("platform: %w", err)
	}
	capabilities, err := codec.GetUint(c.Msg, 6)
	if err != nil {
		return fmt.Errorf("capabilities: %w", err)
	}
	joinedAt, err := codec.GetInt(c.Msg, 7)
	if err != nil {
		return fmt.Errorf("joined_at_ms: %w", err)
	}
	if len(deviceID) != ids.DeviceIDSize || len(idPub) != 32 || len(xPub) != 32 {
		return fmt.Errorf("%w: malformed member keys", store.ErrInvalidMember)
	}
	if bytes.Equal(deviceID, s.cfg.Runtime.DeviceID()) {
		return fmt.Errorf("%w: hub device cannot admit itself", store.ErrInvalidMember)
	}
	derived, err := ids.DeviceID(idPub)
	if err != nil || !bytes.Equal(derived, deviceID) {
		return fmt.Errorf("%w: member device_id does not derive from id_pub", store.ErrInvalidMember)
	}
	if name == "" {
		name = "Paired device"
	}
	if joinedAt <= 0 {
		joinedAt = s.now().UnixMilli()
	}
	member := store.Member{
		DeviceID: append([]byte(nil), deviceID...), GroupID: s.cfg.Runtime.GroupID(),
		Name: name, Platform: platform, IDPub: append([]byte(nil), idPub...),
		XPub: append([]byte(nil), xPub...), Capabilities: capabilities, JoinedAtMs: joinedAt,
	}
	if err := s.cfg.Runtime.Store.CreateMember(ctx, member); err != nil {
		if !errors.Is(err, store.ErrAlreadyExists) {
			return err
		}
		existing, getErr := s.cfg.Runtime.Store.GetMember(ctx, deviceID)
		if getErr != nil {
			return getErr
		}
		if !bytes.Equal(existing.IDPub, idPub) || !bytes.Equal(existing.XPub, xPub) ||
			!bytes.Equal(existing.GroupID, member.GroupID) {
			return fmt.Errorf("%w: member already exists with different keys or group", store.ErrInvalidMember)
		}
		if err := s.cfg.Runtime.Store.ReactivateMember(ctx, member); err != nil {
			return err
		}
		// Re-admitting a previously revoked device is a trust decision worth
		// an audit row, exactly like a first admission.
		if err := s.cfg.Runtime.Store.AppendAudit(ctx, s.now().UnixMilli(), actor,
			"member.reactivate", fmt.Sprintf("%x", deviceID), "ok", ""); err != nil {
			s.logger.Warn("audit member reactivation failed", "error", err)
		}
		return nil
	}
	if err := s.cfg.Runtime.Store.AppendAudit(ctx, s.now().UnixMilli(), actor,
		"member.admit", fmt.Sprintf("%x", deviceID), "ok", ""); err != nil {
		s.logger.Warn("audit member admission failed", "error", err)
	}
	return nil
}

// updateMemberProfile applies a member's self-reported display metadata to its
// own authenticated member row. The sender id comes from the handshake, never
// from the message, and only active members can update themselves.
func (s *Server) updateMemberProfile(ctx context.Context, c frame.Control, actor []byte) error {
	name, err := codec.GetText(c.Msg, 1)
	if err != nil {
		return fmt.Errorf("%w: MemberProfile name: %v", ErrBadControl, err)
	}
	name, err = store.ValidateDisplayName(name)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrBadControl, err)
	}
	platform, err := codec.GetUint8(c.Msg, 2)
	if err != nil {
		return fmt.Errorf("%w: MemberProfile platform: %v", ErrBadControl, err)
	}
	capabilities, err := codec.GetUint(c.Msg, 3)
	if err != nil {
		return fmt.Errorf("%w: MemberProfile capabilities: %v", ErrBadControl, err)
	}
	if err := s.cfg.Runtime.Store.UpdateMemberProfile(ctx, actor, name, platform, capabilities); err != nil {
		return err
	}
	return nil
}

// pushQueuedToOnline routes new envelopes through each online recipient's
// bounded delivery window. A recipient that already has QueueBatch envelopes
// awaiting DeliveredAck simply leaves the new row queued; its next ack
// refills the window. This replaces the old unbounded immediate push so a
// reconnecting sender with a large backlog cannot flood online receivers.
func (s *Server) pushQueuedToOnline(ctx context.Context, recipients [][]byte) {
	type target struct {
		conn *wsConn
		id   []byte
	}
	var targets []target
	s.mu.Lock()
	for _, recipient := range recipients {
		for c := range s.online[string(recipient)] {
			targets = append(targets, target{conn: c, id: recipient})
		}
	}
	s.mu.Unlock()
	for _, t := range targets {
		if err := t.conn.pushQueued(ctx, t.id); err != nil {
			_ = t.conn.c.Close()
		}
	}
}

// pushEnvelopeToOnline performs best-effort immediate delivery to recipients
// that are connected right now. Persistence already happened in the store, so
// a slow or broken recipient can never lose the envelope: it remains queued
// for the next handshake (or is still queued if this write fails before the
// peer's DeliveredAck).
func (s *Server) pushEnvelopeToOnline(recipients [][]byte, payload []byte) {
	s.mu.Lock()
	targets := make([]*wsConn, 0)
	seen := make(map[*wsConn]struct{})
	for _, recipient := range recipients {
		for c := range s.online[string(recipient)] {
			if _, ok := seen[c]; !ok {
				seen[c] = struct{}{}
				targets = append(targets, c)
			}
		}
	}
	s.mu.Unlock()
	m := frame.Message{Kind: frame.SealedEnvelope, Payload: payload}
	for _, c := range targets {
		if err := c.sendMessage(m); err != nil {
			// Wake the reader so the handler removes this connection. The
			// envelope remains queued and will be retried on the next connect.
			_ = c.c.Close()
		}
	}
}

func (wc *wsConn) failHandshake(code protocol.ErrorCode, reason string) error {
	_ = wc.sendHandshakeError(code, reason)
	return &handshake.RemoteError{Code: code, Reason: reason}
}

func (wc *wsConn) handshakeError(err error) error {
	code := handshakeErrorCode(err)
	reason := shortReason(code, err)
	_ = wc.sendHandshakeError(code, reason)
	// Do not echo signatures, keys or arbitrary internal error text to the
	// peer; log details locally only.
	return err
}

func (wc *wsConn) sendHandshakeError(code protocol.ErrorCode, reason string) error {
	payload, err := handshake.EncodeErrorMessage(code, reason, nil)
	if err != nil {
		return err
	}
	return wc.writeFrame(frame.Frame{Type: frame.TypeHandshake, Payload: payload})
}

func handshakeErrorCode(err error) protocol.ErrorCode {
	switch {
	case errors.Is(err, hub.ErrPeerRevoked), errors.Is(err, store.ErrMemberRevoked):
		return protocol.ErrRevoked
	case errors.Is(err, handshake.ErrUnknownPeer):
		return protocol.ErrNotPaired
	case errors.Is(err, handshake.ErrBadSignature):
		return protocol.ErrBadSig
	case errors.Is(err, handshake.ErrUnexpectedState):
		return protocol.ErrBadHS
	case errors.Is(err, handshake.ErrBadHandshake):
		// state.go wraps the version mismatch in ErrBadHandshake without a
		// dedicated sentinel. This string check is only for the wire error
		// code; the security decision was already made by handshake.
		if strings.Contains(err.Error(), "no common protocol version") {
			return protocol.ErrBadVersion
		}
		return protocol.ErrBadHS
	default:
		return protocol.ErrInternal
	}
}

func shortReason(code protocol.ErrorCode, err error) string {
	switch code {
	case protocol.ErrBadVersion:
		return "protocol version mismatch"
	case protocol.ErrBadSig:
		return "signature verification failed"
	case protocol.ErrRevoked:
		return "device is revoked"
	case protocol.ErrNotPaired:
		return "device is not paired"
	case protocol.ErrBadHS:
		return "invalid handshake message or binding"
	default:
		return "handshake failed"
	}
}

func sameBytes(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

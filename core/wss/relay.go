package wss

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/session"
)

// A relay connection is a second, explicitly negotiated QUIC binding. The
// client first authenticates to the NAS exactly like every other member (TLS
// exporter binding), then sends RELAY_OPEN as its first post-handshake frame.
// After the NAS accepts, subsequent RELAY_DATA frames carry complete necto
// frames for a second, end-to-end necto handshake between the two devices.
//
// The second handshake deliberately uses the ephemeral-X25519 binding form
// (BindingWSS, 0x02): there is no TLS exporter shared by the two devices, so
// this is the binding that prevents the NAS from splicing the two legs of the
// relay. The outer QUIC connection authenticates membership and gives the NAS
// an accountable device id; the inner connection authenticates the peer and
// encrypts the relayed traffic end to end.

const defaultRelayAcceptTimeout = 2 * time.Second

type relayOffer struct {
	initiator []byte
	streamID  uint64
	conn      *wsConn
	reply     chan bool
	done      chan struct{}
}

type relayListener struct {
	peerID []byte
	conn   *wsConn
	offers chan *relayOffer
	done   chan struct{}
}

type relayHub struct {
	mu        sync.Mutex
	listeners map[string][]*relayListener
	active    map[string]map[*wsConn]struct{}
	timeout   time.Duration
}

func newRelayHub(timeout time.Duration) *relayHub {
	if timeout <= 0 {
		timeout = defaultRelayAcceptTimeout
	}
	return &relayHub{
		listeners: make(map[string][]*relayListener),
		active:    make(map[string]map[*wsConn]struct{}),
		timeout:   timeout,
	}
}

func (h *relayHub) addActive(peerID []byte, c *wsConn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	key := string(peerID)
	if h.active[key] == nil {
		h.active[key] = make(map[*wsConn]struct{})
	}
	h.active[key][c] = struct{}{}
}

func (h *relayHub) removeActive(peerID []byte, c *wsConn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	key := string(peerID)
	delete(h.active[key], c)
	if len(h.active[key]) == 0 {
		delete(h.active, key)
	}
}

func relayRejected(wc *wsConn, streamID uint64, reason string) error {
	payload, err := (frame.RelayOpened{StreamID: streamID, OK: false, Reason: &reason}).Encode()
	if err != nil {
		return err
	}
	err = wc.writeFrame(frame.Frame{Type: frame.TypeRelayOpened, Payload: payload})
	// Give the peer a moment to read the terminal frame before the QUIC
	// handler closes the stream and connection. Without this drain window the
	// connection close can race the small rejection frame.
	time.Sleep(20 * time.Millisecond)
	return err
}

func relayAccepted(wc *wsConn, streamID uint64) error {
	payload, err := (frame.RelayOpened{StreamID: streamID, OK: true}).Encode()
	if err != nil {
		return err
	}
	return wc.writeFrame(frame.Frame{Type: frame.TypeRelayOpened, Payload: payload})
}

func (h *relayHub) removeListener(target string, wanted *relayListener) {
	h.mu.Lock()
	defer h.mu.Unlock()
	items := h.listeners[target]
	for i, item := range items {
		if item != wanted {
			continue
		}
		items = append(items[:i], items[i+1:]...)
		break
	}
	if len(items) == 0 {
		delete(h.listeners, target)
	} else {
		h.listeners[target] = items
	}
}

func (h *relayHub) takeListener(target string) *relayListener {
	h.mu.Lock()
	defer h.mu.Unlock()
	items := h.listeners[target]
	for len(items) > 0 {
		item := items[0]
		items = items[1:]
		select {
		case <-item.done:
			continue
		default:
		}
		if len(items) == 0 {
			delete(h.listeners, target)
		} else {
			h.listeners[target] = items
		}
		return item
	}
	delete(h.listeners, target)
	return nil
}

// drop closes every relay connection belonging to deviceID. Online presence
// tracks the normal session, so evicting a revoked member must also tear down
// its separate relay listener and any active relay circuits.
func (h *relayHub) drop(deviceID []byte) {
	key := string(deviceID)
	h.mu.Lock()
	items := h.listeners[key]
	delete(h.listeners, key)
	active := make([]*wsConn, 0, len(h.active[key]))
	for c := range h.active[key] {
		active = append(active, c)
	}
	delete(h.active, key)
	h.mu.Unlock()
	for _, item := range items {
		_ = item.conn.c.Close()
	}
	for _, c := range active {
		_ = c.c.Close()
	}
}

// ServeRelayFrameTransport runs the NAS side of a dedicated relay connection.
// It uses the same necto handshake as ServeFrameTransport, but after the
// handshake it does not enqueue envelopes or publish presence: the connection
// is only a relay control/data pipe for its authenticated device.
func (s *Server) ServeRelayFrameTransport(ctx context.Context, tr FrameTransport, binding handshake.BindingMethod, bindingData []byte) error {
	if tr == nil {
		return errors.New("wss: nil frame transport")
	}
	if binding != handshake.BindingQUIC {
		return errors.New("wss: relay requires the QUIC binding")
	}
	if s.relay == nil {
		return errors.New("wss: relay is not configured")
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
	return s.serveRelayTransport(ctx, tr, binding, bindingData)
}

func (s *Server) serveRelayTransport(ctx context.Context, c FrameTransport, binding handshake.BindingMethod, bindingData []byte) error {
	wc := &wsConn{server: s, c: c, ctx: ctx}
	rt := s.cfg.Runtime
	hs, err := handshake.NewServer(handshake.ServerConfig{
		Identity: rt.Identity(), Binding: binding, BindingData: bindingData,
		Capabilities: s.cfg.Capabilities, GroupID: rt.GroupID(),
		KeyEpoch: rt.Epoch(), PeerLookup: rt.PeerLookup(ctx),
		AllowPairing: false, Rand: s.random, Now: s.now,
	})
	if err != nil {
		return fmt.Errorf("create relay handshake: %w", err)
	}
	if err := c.SetReadDeadline(s.now().Add(s.handshakeTimeout)); err != nil {
		return err
	}
	f, err := wc.readFrame()
	if err != nil {
		return fmt.Errorf("read relay Hello: %w", err)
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
		return fmt.Errorf("read relay Auth: %w", err)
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
	if err := c.SetReadDeadline(time.Time{}); err != nil {
		return err
	}
	sess, err := session.NewServer(res.C2S, res.S2C)
	if err != nil {
		return fmt.Errorf("create relay session: %w", err)
	}
	wc.sess = sess
	defer wc.closeSession()
	if res.NeedsPairing {
		return errors.New("wss: relay requires an active member")
	}
	if res.Capabilities&uint64(protocol.CapRelay) == 0 {
		return errors.New("wss: relay capability not advertised")
	}
	peerID := append([]byte(nil), res.PeerDeviceID...)
	s.relay.addActive(peerID, wc)
	defer s.relay.removeActive(peerID, wc)
	f, err = wc.readFrame()
	if err != nil {
		return fmt.Errorf("read relay open: %w", err)
	}
	if f.Type != frame.TypeRelayOpen {
		return errors.New("wss: relay first frame must be RELAY_OPEN")
	}
	open, err := frame.DecodeRelayOpen(f.Payload)
	if err != nil {
		return fmt.Errorf("wss: decode RELAY_OPEN: %w", err)
	}

	switch {
	case bytes.Equal(open.TargetDevice, peerID) && open.StreamID == 0:
		return s.serveRelayListener(ctx, wc, peerID, open)
	case bytes.Equal(open.TargetDevice, peerID):
		return relayRejected(wc, open.StreamID, "relay target cannot be self")
	case open.StreamID == 0:
		return relayRejected(wc, 0, "relay stream_id 0 is reserved for listener registration")
	default:
		return s.serveRelayRequester(ctx, wc, peerID, open)
	}
}

func (s *Server) serveRelayListener(ctx context.Context, wc *wsConn, peerID []byte, _ frame.RelayOpen) error {
	listener := &relayListener{
		peerID: append([]byte(nil), peerID...), conn: wc,
		offers: make(chan *relayOffer), done: make(chan struct{}),
	}
	defer close(listener.done)
	key := string(peerID)
	s.relay.mu.Lock()
	s.relay.listeners[key] = append(s.relay.listeners[key], listener)
	s.relay.mu.Unlock()
	defer s.relay.removeListener(key, listener)
	if err := relayAccepted(wc, 0); err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case offer := <-listener.offers:
			s.logger.Debug("relay offer received", "peer", fmt.Sprintf("%x", listener.peerID))
			ok := s.handleRelayOffer(wc, offer)
			s.logger.Debug("relay offer result", "ok", ok)
			offer.reply <- ok
			if ok {
				s.pumpRelay(wc, offer.conn)
				close(offer.done)
				return nil
			}
		}
	}
}

func (s *Server) handleRelayOffer(wc *wsConn, offer *relayOffer) bool {
	payload, err := (frame.RelayOpen{
		TargetDevice: append([]byte(nil), offer.initiator...), StreamID: offer.streamID,
	}).Encode()
	if err != nil {
		return false
	}
	if err := wc.writeFrame(frame.Frame{Type: frame.TypeRelayOpen, Payload: payload}); err != nil {
		return false
	}
	// The offer must be answered within the same window the requester waits
	// for. The listener connection has no other read deadline, so without
	// this an unresponsive invitee blocks the listener goroutine forever and
	// takes that device's relay function down until it reconnects.
	_ = wc.c.SetReadDeadline(s.now().Add(s.relay.timeout))
	f, err := wc.readFrame()
	_ = wc.c.SetReadDeadline(time.Time{})
	if err != nil || f.Type != frame.TypeRelayOpened {
		return false
	}
	opened, err := frame.DecodeRelayOpened(f.Payload)
	return err == nil && opened.OK && opened.StreamID == offer.streamID
}

func (s *Server) serveRelayRequester(ctx context.Context, wc *wsConn, peerID []byte, open frame.RelayOpen) error {
	listener := s.relay.takeListener(string(open.TargetDevice))
	if listener == nil {
		s.logger.Debug("relay has no listener", "target", fmt.Sprintf("%x", open.TargetDevice))
		return relayRejected(wc, open.StreamID, "no relay listener for target")
	}
	s.logger.Debug("relay requester got listener", "target", fmt.Sprintf("%x", open.TargetDevice))
	offer := &relayOffer{
		initiator: append([]byte(nil), peerID...), streamID: open.StreamID, conn: wc,
		reply: make(chan bool, 1), done: make(chan struct{}),
	}
	timer := time.NewTimer(s.relay.timeout)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-listener.done:
		return relayRejected(wc, open.StreamID, "relay listener went away")
	case <-timer.C:
		s.logger.Debug("relay target did not answer before offer")
		return relayRejected(wc, open.StreamID, "relay target did not answer")
	case listener.offers <- offer:
		s.logger.Debug("relay offer delivered")
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		s.logger.Debug("relay target did not answer after offer")
		return relayRejected(wc, open.StreamID, "relay target did not answer")
	case ok := <-offer.reply:
		s.logger.Debug("relay target reply", "ok", ok)
		if !ok {
			return relayRejected(wc, open.StreamID, "relay target rejected the connection")
		}
	}
	if err := relayAccepted(wc, open.StreamID); err != nil {
		return err
	}
	// The listener's goroutine owns the copy loop for this pair. Wait until it
	// ends so this connection's ServeRelayFrameTransport does not return early
	// and close the transport underneath the pump.
	select {
	case <-ctx.Done():
		_ = listener.conn.c.Close()
		return ctx.Err()
	case <-offer.done:
		return nil
	}
}

func (s *Server) pumpRelay(a, b *wsConn) error {
	if a == nil || b == nil {
		return errors.New("wss: relay pair is incomplete")
	}
	done := make(chan error, 2)
	copyOne := func(dst, src *wsConn) {
		for {
			f, err := src.readFrame()
			if err != nil {
				done <- err
				return
			}
			if err := dst.writeFrame(f); err != nil {
				done <- err
				return
			}
		}
	}
	go copyOne(a, b)
	go copyOne(b, a)
	err := <-done
	_ = a.c.Close()
	_ = b.c.Close()
	<-done
	return err
}

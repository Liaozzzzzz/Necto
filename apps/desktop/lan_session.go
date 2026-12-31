//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"sync"
	"sync/atomic"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

// Retry delays are intentionally policy, not constants, so tests can inspect
// the exponential sequence without sleeping for real minutes.
var (
	lanSessionRetryBase = 2 * time.Second
	lanSessionRetryMax  = 60 * time.Second
	lanSendAckGrace     = 30 * time.Second
)

var errLanSessionClosed = errors.New("局域网直连会话已关闭")

// lanAcquireSession is replaceable in tests that only need to exercise the
// caller's selection/backoff/dissolution decisions without real QUIC sockets.
// Production always goes through lanSessionManager.acquire.
var lanAcquireSession = func(
	a *DesktopApp, ctx context.Context, rt *desktopSync, peer localstore.Peer,
	address string, force bool,
) (*lanPeerSession, error) {
	return a.lanSessionMgr().acquire(ctx, rt, peer, address, force)
}

var lanDialSession = dialLanClient

// lanRetryPendingError means the most recent attempt for this peer/address
// failed and the caller reached the exponential backoff window. It is not a
// network failure of the current call and should not be logged as one.
type lanRetryPendingError struct {
	Until time.Time
}

func (e *lanRetryPendingError) Error() string {
	wait := time.Until(e.Until)
	if wait < 0 {
		wait = 0
	}
	return fmt.Sprintf("局域网直连：等待重连退避（约 %s）", wait.Round(time.Second))
}

type lanSessionFailure struct {
	attempts int
	address  string
	nextTry  time.Time
}

type lanDialCall struct {
	done chan struct{}
	err  error
}

// lanSessionManager owns outbound authenticated LAN sessions. The same
// connection is reused by background delivery, explicit probes and manual
// sends, so an application-level probe no longer pays for a TLS + necto
// handshake every few seconds. Discovery remains the source of address hints;
// this manager is the source of "connected".
type lanSessionManager struct {
	app *DesktopApp

	mu         sync.Mutex
	generation uint64
	sessions   map[string]*lanPeerSession
	dials      map[string]*lanDialCall
	failures   map[string]lanSessionFailure
	revisions  map[string]uint64
}

func (a *DesktopApp) lanSessionMgr() *lanSessionManager {
	a.lanSessionsOnce.Do(func() {
		a.lanSessions = newLanSessionManager(a)
	})
	return a.lanSessions
}

func newLanSessionManager(app *DesktopApp) *lanSessionManager {
	return &lanSessionManager{
		app:       app,
		sessions:  make(map[string]*lanPeerSession),
		dials:     make(map[string]*lanDialCall),
		failures:  make(map[string]lanSessionFailure),
		revisions: make(map[string]uint64),
	}
}

// acquire returns the live outbound session for peer, dialing it exactly once
// when needed. Concurrent callers for the same peer wait for that single dial.
// force bypasses only an existing failure backoff; it is for an explicit user
// action, never for the periodic delivery worker.
func (m *lanSessionManager) acquire(
	ctx context.Context,
	rt *desktopSync,
	peer localstore.Peer,
	address string,
	force bool,
) (*lanPeerSession, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if rt == nil || rt.identity == nil {
		return nil, errors.New("局域网直连：当前设备身份不可用")
	}
	idHex := hex.EncodeToString(peer.DeviceID)
	if len(idHex) != 32 || address == "" {
		return nil, errors.New("局域网直连：没有可用的设备地址")
	}
	for {
		var stale *lanPeerSession
		m.mu.Lock()
		if existing := m.sessions[idHex]; existing != nil {
			if !existing.closed.Load() && existing.address == address {
				m.mu.Unlock()
				return existing, nil
			}
			delete(m.sessions, idHex)
			stale = existing
		}
		if call := m.dials[idHex]; call != nil {
			m.mu.Unlock()
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-call.done:
				// Join the result of the dial we waited for. Re-dialing here
				// would turn one failed handshake into one handshake per
				// concurrent caller (and could repeat needs-pairing evidence).
				if call.err != nil {
					return nil, call.err
				}
				continue
			}
		}
		if !force {
			if failure, ok := m.failures[idHex]; ok && failure.address == address &&
				m.app.now().Before(failure.nextTry) {
				until := failure.nextTry
				m.mu.Unlock()
				return nil, &lanRetryPendingError{Until: until}
			}
		}
		// An address that changed invalidates the old failure window. A fresh
		// candidate deserves an immediate try even when it was reached through
		// the periodic worker rather than an explicit user action.
		if failure, ok := m.failures[idHex]; ok && failure.address != address {
			delete(m.failures, idHex)
		}
		call := &lanDialCall{done: make(chan struct{})}
		m.dials[idHex] = call
		generation := m.generation
		revision := m.revisions[idHex]
		m.mu.Unlock()

		if stale != nil {
			stale.closeQuietly()
		}

		client, err := lanDialSession(ctx, rt.identity, peer, address)
		if err == nil && client.Result().NeedsPairing {
			_ = client.Close()
			client = nil
			err = errLanPeerDissolved
		}
		var session *lanPeerSession
		if err == nil {
			session = newLanPeerSession(m, rt, peer, address, client)
		}

		m.mu.Lock()
		delete(m.dials, idHex)
		call.err = err
		var replaced *lanPeerSession
		if err == nil {
			if m.generation != generation || m.revisions[idHex] != revision {
				err = errLanSessionClosed
				call.err = err
			} else {
				replaced = m.sessions[idHex]
				m.sessions[idHex] = session
				delete(m.failures, idHex)
			}
		}
		if err != nil && m.generation == generation && m.revisions[idHex] == revision && ctx.Err() == nil &&
			!errors.Is(err, errLanPeerDissolved) && !errors.Is(err, errLanSessionClosed) {
			m.noteFailureLocked(idHex, address)
		}
		// Readers may already be waiting on call.done. Publish the result only
		// after err and the session map are final.
		close(call.done)
		m.mu.Unlock()

		if err != nil {
			if session != nil {
				// The runtime changed while the handshake was in flight.
				_ = session.client.Close()
				session.cancel()
			}
			if replaced != nil {
				replaced.closeQuietly()
			}
			return nil, err
		}
		if replaced != nil {
			replaced.closeQuietly()
		}
		session.start()
		if !session.closed.Load() {
			m.app.markLanSuccess(idHex, m.app.now().UnixMilli())
		}
		return session, nil
	}
}

// online reports whether an outbound authenticated session currently exists.
// Accepted inbound sessions live in core/service and are combined with this in
// GetDevices.
func (m *lanSessionManager) online(deviceID string) bool {
	if m == nil || len(deviceID) != 32 {
		return false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	session := m.sessions[deviceID]
	return session != nil && !session.closed.Load()
}

func (m *lanSessionManager) backoffUntil(deviceID, address string) time.Time {
	m.mu.Lock()
	defer m.mu.Unlock()
	failure, ok := m.failures[deviceID]
	if !ok || failure.address != address {
		return time.Time{}
	}
	return failure.nextTry
}

// addressChanged discards a session tied to the old mDNS address and gives a
// changed candidate a clean retry window. An empty address is an expired hint,
// not proof that an established connection is dead, so it leaves the session
// alone until the transport itself reports failure.
func (m *lanSessionManager) addressChanged(deviceID, address string) {
	if address == "" {
		return
	}
	var stale *lanPeerSession
	m.mu.Lock()
	if failure, ok := m.failures[deviceID]; ok && failure.address != address {
		delete(m.failures, deviceID)
	}
	m.revisions[deviceID]++
	if session := m.sessions[deviceID]; session != nil && session.address != address {
		delete(m.sessions, deviceID)
		stale = session
	}
	m.mu.Unlock()
	if stale != nil {
		stale.closeQuietly()
		m.app.emit(eventDevicesChanged, nil)
	}
}

// closePeer disconnects one pairing without disturbing unrelated peers. A
// later send may create a new session, but a removed pairing stops carrying
// traffic as soon as its removal is known locally.
func (m *lanSessionManager) closePeer(deviceID string) {
	var stale *lanPeerSession
	m.mu.Lock()
	delete(m.failures, deviceID)
	m.revisions[deviceID]++
	if session := m.sessions[deviceID]; session != nil {
		delete(m.sessions, deviceID)
		stale = session
	}
	m.mu.Unlock()
	if stale != nil {
		stale.closeQuietly()
		m.app.emit(eventDevicesChanged, nil)
	}
}

// closeAll tears down every outbound session and invalidates in-flight dials.
// It is called from stopLanFallbackWorker so pause, shutdown, network changes,
// revocation and a runtime replacement all share one cleanup path.
func (m *lanSessionManager) closeAll() {
	m.mu.Lock()
	m.generation++
	sessions := make([]*lanPeerSession, 0, len(m.sessions))
	for _, session := range m.sessions {
		sessions = append(sessions, session)
	}
	clear(m.sessions)
	clear(m.failures)
	m.mu.Unlock()
	for _, session := range sessions {
		session.closeQuietly()
	}
	if len(sessions) > 0 && m.app != nil {
		m.app.emit(eventDevicesChanged, nil)
		m.app.notifyStatus()
	}
}

func (m *lanSessionManager) noteFailureLocked(deviceID, address string) {
	attempts := 1
	if previous, ok := m.failures[deviceID]; ok && previous.address == address {
		attempts = previous.attempts + 1
	}
	if attempts > 30 {
		attempts = 30
	}
	delay := lanSessionRetryBase
	for i := 1; i < attempts && delay < lanSessionRetryMax; i++ {
		delay *= 2
	}
	if delay > lanSessionRetryMax {
		delay = lanSessionRetryMax
	}
	m.failures[deviceID] = lanSessionFailure{
		attempts: attempts,
		address:  address,
		nextTry:  m.app.now().Add(delay),
	}
}

func (m *lanSessionManager) removeSession(session *lanPeerSession, recordFailure bool) {
	if m == nil || session == nil {
		return
	}
	changed := false
	m.mu.Lock()
	if m.sessions[session.idHex] == session {
		delete(m.sessions, session.idHex)
		changed = true
		if recordFailure {
			m.noteFailureLocked(session.idHex, session.address)
		}
	}
	m.mu.Unlock()
	if changed && m.app != nil {
		m.app.emit(eventDevicesChanged, nil)
		m.app.notifyStatus()
	}
}

type lanPeerSession struct {
	mgr     *lanSessionManager
	idHex   string
	peer    localstore.Peer
	address string
	rt      *desktopSync
	client  *quictransport.Client

	ctx       context.Context
	cancel    context.CancelFunc
	closed    atomic.Bool
	closeOnce sync.Once

	// A direct session carries one response stream. Sends are serialized so
	// there is at most one active waiter for EnvelopeAck/ClipAck/chunk requests,
	// while the reader keeps dispatching peer-initiated traffic in the
	// background.
	sendMu sync.Mutex
	waitMu sync.Mutex
	wait   *lanEnvelopeWaiter
}

func newLanPeerSession(
	mgr *lanSessionManager,
	rt *desktopSync,
	peer localstore.Peer,
	address string,
	client *quictransport.Client,
) *lanPeerSession {
	ctx, cancel := context.WithCancel(context.Background())
	if rt != nil && rt.service != nil {
		client.SetChunkHandler(func(payload []byte) error {
			return rt.service.HandleDirectChunk(ctx, client, payload)
		})
	}
	return &lanPeerSession{
		mgr:     mgr,
		idHex:   hex.EncodeToString(peer.DeviceID),
		peer:    peer,
		address: address,
		rt:      rt,
		client:  client,
		ctx:     ctx,
		cancel:  cancel,
	}
}

func (s *lanPeerSession) start() {
	go s.readLoop()
}

func (s *lanPeerSession) closeQuietly() {
	s.closeWithError(errLanSessionClosed, false)
}

func (s *lanPeerSession) closeWithError(err error, recordFailure bool) {
	if err == nil {
		err = errLanSessionClosed
	}
	s.closeOnce.Do(func() {
		s.closed.Store(true)
		s.mgr.removeSession(s, recordFailure)
		s.cancel()
		_ = s.client.Close()
	})
}

func (s *lanPeerSession) readLoop() {
	for {
		message, err := s.client.ReadMessage()
		if err != nil {
			if !s.closed.Load() {
				s.closeWithError(fmt.Errorf("局域网直连会话读取失败：%w", err), true)
			}
			return
		}
		s.handleMessage(message)
	}
}

func (s *lanPeerSession) handleMessage(message frame.Message) {
	switch message.Kind {
	case frame.SealedControl:
		control, err := frame.DecodeControl(message.Payload)
		if err != nil {
			return
		}
		s.handleControl(control)
	case frame.SealedEnvelope:
		env, decodeErr := envelope.Decode(message.Payload)
		var handleErr error
		if s.rt.service != nil {
			handleErr = s.rt.service.HandleDirectEnvelope(s.ctx, s.client, message.Payload)
			if handleErr != nil {
				log.Printf("necto: LAN peer envelope handling failed: %v", handleErr)
			}
		}
		if decodeErr == nil && env.BodyType == protocol.MsgClipAck {
			s.markClipAck()
		}
		if handleErr == nil && s.rt.service != nil && decodeErr == nil {
			if ackErr := s.client.SendControl(protocol.MsgEnvelopeAck, map[uint8]any{
				1: append([]byte(nil), env.MsgID...), 2: s.mgr.app.now().UnixMilli(),
			}); ackErr != nil {
				s.closeWithError(fmt.Errorf("局域网直连：发送接收确认失败：%w", ackErr), true)
			}
		}
	}
}

func (s *lanPeerSession) handleControl(control frame.Control) {
	switch control.Type {
	case protocol.MsgEnvelopeAck:
		if msgID, err := codec.GetBytes(control.Msg, 1); err == nil {
			s.markEnvelopeAck(msgID)
		}
		return
	case protocol.MsgEnvelopeReject:
		if msgID, err := codec.GetBytes(control.Msg, 1); err == nil {
			reason, _ := codec.GetText(control.Msg, 3)
			s.markEnvelopeReject(msgID, reason)
		}
		return
	case protocol.MsgDeliveredAck:
		if s.rt.service != nil {
			s.failDiscardedEnvelope(control.Msg)
		}
		return
	case protocol.MsgChunkFetch:
		// The receiving side may ask for chunks after EnvelopeAck when a large
		// clipboard blob is involved. Keep the send waiter alive until its
		// application ClipAck arrives.
		s.markChunksServed()
	}
	if s.rt.service == nil {
		return
	}
	if err := s.rt.service.HandleDirectControl(s.ctx, s.client, control); err != nil {
		log.Printf("necto: LAN direct control handling failed: %v", err)
	}
}

func (s *lanPeerSession) failDiscardedEnvelope(message map[uint8]any) {
	// A DeliveredAck may name several ids. Match only the active send so a
	// stale ack cannot fail an unrelated message.
	s.waitMu.Lock()
	wait := s.wait
	s.waitMu.Unlock()
	if wait == nil || !deliveredAckContains(message, wait.msgID) {
		return
	}
	msgID := wait.msgID
	if s.rt.service != nil {
		if failErr := s.rt.service.FailDirectDelivery(s.ctx, msgID, "对方无法处理这条消息（已拒绝）"); failErr != nil {
			log.Printf("necto: LAN peer discarded envelope, settle delivery failed: %v", failErr)
		}
	}
	wait.setError(errLanPeerDiscarded)
}

func (s *lanPeerSession) activeWait() *lanEnvelopeWaiter {
	s.waitMu.Lock()
	defer s.waitMu.Unlock()
	return s.wait
}

func (s *lanPeerSession) markEnvelopeAck(msgID []byte) {
	if wait := s.activeWait(); wait != nil && bytes.Equal(wait.msgID, msgID) {
		wait.setEnvelopeAck()
	}
}

func (s *lanPeerSession) markEnvelopeReject(msgID []byte, reason string) {
	if wait := s.activeWait(); wait != nil && bytes.Equal(wait.msgID, msgID) {
		wait.setError(fmt.Errorf("局域网直连：对方拒绝了这条消息：%s", reason))
	}
}

func (s *lanPeerSession) markChunksServed() {
	if wait := s.activeWait(); wait != nil {
		wait.setChunksServed()
	}
}

func (s *lanPeerSession) markClipAck() {
	if wait := s.activeWait(); wait != nil {
		wait.setClipAck()
	}
}

// sendEnvelope sends one envelope over the reused session and waits for the
// same delivery signals as the old per-message connection loop.
func (s *lanPeerSession) sendEnvelope(ctx context.Context, msgID, payload []byte) error {
	s.sendMu.Lock()
	defer s.sendMu.Unlock()
	if s.closed.Load() {
		return errLanSessionClosed
	}
	wait := newLanEnvelopeWaiter(msgID)
	s.waitMu.Lock()
	s.wait = wait
	s.waitMu.Unlock()
	defer func() {
		s.waitMu.Lock()
		if s.wait == wait {
			s.wait = nil
		}
		s.waitMu.Unlock()
	}()

	if err := s.client.SendEnvelope(payload); err != nil {
		s.closeWithError(fmt.Errorf("局域网直连：发送消息失败：%w", err), true)
		return err
	}
	deadline := readDeadline(ctx)
	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	extended := false
	for {
		select {
		case <-wait.wake:
			envelopeAcked, clipAcked, chunksServed, failure := wait.snapshot()
			if failure != nil {
				return failure
			}
			if chunksServed && !extended {
				extended = true
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(lanSendAckGrace)
			}
			if envelopeAcked && (!chunksServed || clipAcked) {
				return nil
			}
		case <-timer.C:
			return errors.New("局域网直连：等待送达确认失败（超时）")
		case <-s.ctx.Done():
			return errLanSessionClosed
		}
	}
}

type lanEnvelopeWaiter struct {
	msgID []byte
	wake  chan struct{}

	mu          sync.Mutex
	envelopeAck bool
	clipAck     bool
	chunks      bool
	err         error
}

func newLanEnvelopeWaiter(msgID []byte) *lanEnvelopeWaiter {
	return &lanEnvelopeWaiter{
		msgID: append([]byte(nil), msgID...),
		wake:  make(chan struct{}, 1),
	}
}

func (w *lanEnvelopeWaiter) notifyLocked() {
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *lanEnvelopeWaiter) setEnvelopeAck() {
	w.mu.Lock()
	w.envelopeAck = true
	w.notifyLocked()
	w.mu.Unlock()
}

func (w *lanEnvelopeWaiter) setChunksServed() {
	w.mu.Lock()
	w.chunks = true
	w.notifyLocked()
	w.mu.Unlock()
}

func (w *lanEnvelopeWaiter) setClipAck() {
	w.mu.Lock()
	w.clipAck = true
	w.notifyLocked()
	w.mu.Unlock()
}

func (w *lanEnvelopeWaiter) setError(err error) {
	w.mu.Lock()
	if w.err == nil {
		w.err = err
	}
	w.notifyLocked()
	w.mu.Unlock()
}

func (w *lanEnvelopeWaiter) snapshot() (envelopeAck, clipAck, chunks bool, err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.envelopeAck, w.clipAck, w.chunks, w.err
}

// sendEnvelope reuses a managed session and applies the peer-level failure
// window. The caller's context bounds the initial dial; a large blob after a
// chunk request gets the same longer acknowledgement grace as before.
func (a *DesktopApp) sendLanSessionEnvelope(
	ctx context.Context,
	id *identity.Identity,
	peer localstore.Peer,
	address string,
	msgID, payload []byte,
) error {
	rt := a.syncRT.Load()
	if rt == nil || rt.identity != id {
		return errors.New("局域网直连：当前设备身份不可用")
	}
	session, err := lanAcquireSession(a, ctx, rt, peer, address, false)
	if err != nil {
		return err
	}
	return session.sendEnvelope(ctx, msgID, payload)
}

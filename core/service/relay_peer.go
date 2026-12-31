package service

import (
	"context"
	"crypto/ed25519"
	"errors"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

// directPeerHeartbeatTimeout is how long a direct session may stay silent
// after its peer has started sending application-level Pings. Mobile clients
// ping every few seconds; waiting for the transport's minute-long idle
// timeout made a vanished phone look online long after it was gone. Peers
// that never send an application Ping keep the old transport-driven timeout.
var directPeerHeartbeatTimeout = 10 * time.Second

// serveRelayPeers keeps a relay listener open so other members can reach this
// service through the NAS when LAN/overlay paths are unavailable. A listener
// connection accepts exactly one circuit, so a fresh listener is registered
// immediately after each accept.
func (s *Service) serveRelayPeers(ctx context.Context) {
	if s.hub.QUICURL == "" || len(s.hub.DeviceID) != 16 ||
		len(s.hub.Ed25519Public) != ed25519.PublicKeySize {
		return
	}
	backoff := s.retryMin
	if backoff <= 0 {
		backoff = time.Second
	}
	for ctx.Err() == nil && !s.isClosed() {
		listener, err := quictransport.ListenRelay(ctx, s.hub.QUICURL, quictransport.RelayListenerConfig{
			Identity: s.identity, ServerDeviceID: append([]byte(nil), s.hub.DeviceID...),
			ServerPublicKey: append(ed25519.PublicKey(nil), s.hub.Ed25519Public...),
			PeerLookup:      s.relayPeerLookup(), Capabilities: s.relayCapabilities(),
			KeyEpoch: s.currentEpoch(),
			Rand:     s.random, HandshakeTimeout: 5 * time.Second, Now: s.now,
		})
		if err != nil {
			s.logger.Debug("relay listener connect failed", "error", err)
			if !sleepContext(ctx, backoff) {
				return
			}
			if backoff < 30*time.Second {
				backoff *= 2
			}
			continue
		}
		backoff = s.retryMin
		if backoff <= 0 {
			backoff = time.Second
		}
		client, err := listener.Accept(ctx)
		if err != nil {
			s.logger.Debug("relay listener accept failed", "error", err)
			_ = listener.Close()
			if !sleepContext(ctx, backoff) {
				return
			}
			continue
		}
		s.markRelayClient(client)
		go func() {
			defer s.unmarkRelayClient(client)
			s.serveDirectPeer(ctx, client)
		}()
	}
}

func (s *Service) currentEpoch() uint32 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.epoch
}

func (s *Service) relayCapabilities() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.capabilities == 0 {
		return 0
	}
	return s.capabilities | uint64(protocol.CapRelay)
}

func (s *Service) relayPeerLookup() handshake.PeerLookup {
	return func(deviceID []byte) (ed25519.PublicKey, error) {
		peer, err := s.store.GetPeer(context.Background(), deviceID)
		if err != nil || peer.State != localstore.PeerActive || len(peer.IDPub) != ed25519.PublicKeySize {
			return nil, handshake.ErrUnknownPeer
		}
		return append(ed25519.PublicKey(nil), peer.IDPub...), nil
	}
}

// ServeLANPeer validates and applies inbound messages from one authenticated
// LAN peer. The listener has already pinned the peer through the direct
// handshake; this loop adds the direct-peer EnvelopeAck that a NAS hub session
// would normally send.
func (s *Service) ServeLANPeer(ctx context.Context, client *quictransport.Client) {
	if client.Result().NeedsPairing {
		s.ServeLANPairing(ctx, client)
		return
	}
	s.serveDirectPeer(ctx, client)
}

// HandleDirectEnvelope applies one end-to-end envelope received on a direct
// peer transport (LAN or relay). The transport listener uses it for all
// envelopes; a desktop initiating a LAN send uses it to process the phone's
// ClipAck on that same connection instead of dropping it while it waits for
// the queue-level EnvelopeAck. The caller remains responsible for the
// transport-level acknowledgement.
func (s *Service) HandleDirectEnvelope(ctx context.Context, client *quictransport.Client, payload []byte) error {
	return s.handleEnvelope(withDirectPeerReply(ctx, client), client, payload)
}

// HandleDirectChunk processes a BLOB_CHUNK received on an outbound LAN peer
// session. Inbound accepted sessions install this same handler in
// serveDirectPeer; the outbound session must do so too, otherwise the QUIC
// client rejects the chunk ("BLOB_CHUNK requires a handler") and closes the
// connection while the peer is sending a file back.
func (s *Service) HandleDirectChunk(ctx context.Context, client *quictransport.Client, payload []byte) error {
	return s.handleChunkFrame(withDirectPeerReply(ctx, client), payload)
}

// HandleDirectControl applies a control frame received on an outbound direct
// peer session (for example a DevList roster pushed by the accepted side).
func (s *Service) HandleDirectControl(ctx context.Context, client hubClient, c frame.Control) error {
	if c.Type == protocol.MsgDevList {
		// Membership comes from the hub (shared group) or from group_members
		// fixed at pairing time (local pair). A direct peer must not be able
		// to rewrite another device's membership list.
		return nil
	}
	return s.handleControl(withDirectPeerReply(ctx, client), client, c)
}

// serveDirectPeer is shared by LAN listeners and the relay listener: both
// produce an end-to-end direct session that bypasses the hub's queue.
func (s *Service) serveDirectPeer(ctx context.Context, client *quictransport.Client) {
	defer func() { _ = client.Close() }()
	peerID := client.Result().PeerDeviceID
	s.setDirectPeerOnline(peerID, true)
	defer s.setDirectPeerOnline(peerID, false)
	s.addDirectClient(peerID, client)
	defer s.removeDirectClient(peerID, client)
	s.sendDeviceProfile(client)
	peerCtx := withConnectionStart(withDirectPeerReply(ctx, client), s.now().UnixMilli())
	go s.flushOutboxToPeer(peerCtx, peerID)
	go s.resumeTransfers(peerCtx)
	if peerID := client.Result().PeerDeviceID; len(peerID) == 16 {
		// Exchange the latest per-peer consent on every fresh authenticated
		// session. This also makes an offline LAN-only pair converge without
		// relying on the server queue.
		if err := s.announcePolicyToPeer(peerCtx, client, peerID); err != nil {
			s.logger.Debug("direct peer policy announcement failed", "error", err)
		}
	}
	client.SetChunkHandler(func(payload []byte) error {
		return s.handleChunkFrame(peerCtx, payload)
	})
	appPingSeen := false
	for {
		m, err := client.ReadMessage()
		if err != nil {
			if ctx.Err() == nil {
				s.logger.Debug("direct peer session ended", "error", err)
			}
			return
		}
		if m.Kind == frame.SealedControl {
			if ctl, decodeErr := frame.DecodeControl(m.Payload); decodeErr == nil && ctl.Type == protocol.MsgPing {
				if !appPingSeen {
					appPingSeen = true
					client.SetIdleReadTimeout(directPeerHeartbeatTimeout)
				}
			}
		}
		if m.Kind == frame.SealedEnvelope {
			env, decodeErr := envelope.Decode(m.Payload)
			if decodeErr != nil {
				continue
			}
			if handleErr := s.handleEnvelope(peerCtx, client, m.Payload); handleErr != nil {
				s.logger.Debug("direct peer envelope rejected", "error", handleErr)
				continue
			}
			_ = client.SendControl(protocol.MsgEnvelopeAck, map[uint8]any{
				1: append([]byte(nil), env.MsgID...), 2: s.now().UnixMilli(),
			})
			continue
		}
		if handleErr := s.handleMessage(peerCtx, client, m); handleErr != nil {
			s.logger.Debug("direct peer control failed", "error", handleErr)
			return
		}
	}
}

func (s *Service) setDirectPeerOnline(peerID []byte, online bool) {
	if len(peerID) != 16 {
		return
	}
	s.mu.Lock()
	if s.directOnlinePeers == nil {
		s.directOnlinePeers = make(map[string]bool)
	}
	if online {
		s.directOnlinePeers[string(peerID)] = true
	} else {
		delete(s.directOnlinePeers, string(peerID))
	}
	s.mu.Unlock()
	if s.onPeersChanged != nil {
		s.onPeersChanged()
	}
}

// addDirectClient tracks the authenticated direct session so a later
// permission change can be announced over that live link immediately rather
// than waiting for the next reconnect.
func (s *Service) addDirectClient(peerID []byte, client hubClient) {
	if len(peerID) != 16 || client == nil {
		return
	}
	s.mu.Lock()
	if s.directClients == nil {
		s.directClients = make(map[string]map[hubClient]struct{})
	}
	key := string(peerID)
	if s.directClients[key] == nil {
		s.directClients[key] = make(map[hubClient]struct{})
	}
	s.directClients[key][client] = struct{}{}
	s.mu.Unlock()
}

func (s *Service) removeDirectClient(peerID []byte, client hubClient) {
	if len(peerID) != 16 {
		return
	}
	key := string(peerID)
	s.mu.Lock()
	if set := s.directClients[key]; set != nil {
		delete(set, client)
		if len(set) == 0 {
			delete(s.directClients, key)
		}
	}
	s.mu.Unlock()
}

func (s *Service) directClientsFor(peerID []byte) []hubClient {
	if len(peerID) != 16 {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	set := s.directClients[string(peerID)]
	out := make([]hubClient, 0, len(set))
	for client := range set {
		out = append(out, client)
	}
	return out
}

// markRelayClient records that a direct-looking session actually traversed
// the server relay. Local-pair traffic is only allowed on LAN sessions, so
// callers must not treat these clients as LAN paths.
func (s *Service) markRelayClient(client hubClient) {
	if client == nil {
		return
	}
	s.mu.Lock()
	if s.relayClients == nil {
		s.relayClients = make(map[hubClient]struct{})
	}
	s.relayClients[client] = struct{}{}
	s.mu.Unlock()
}

func (s *Service) unmarkRelayClient(client hubClient) {
	if client == nil {
		return
	}
	s.mu.Lock()
	delete(s.relayClients, client)
	s.mu.Unlock()
}

func (s *Service) isRelayClient(client hubClient) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.relayClients[client]
	return ok
}

func (s *Service) isHubClient(client hubClient) bool {
	if client == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.client != nil && s.client == client
}

// directClientsForLAN returns only sessions that were authenticated over a
// real LAN link. Relay sessions remain available to shared-group traffic via
// directClientsFor, but never to local-pair copies.
func (s *Service) directClientsForLAN(peerID []byte) []hubClient {
	clients := s.directClientsFor(peerID)
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]hubClient, 0, len(clients))
	for _, client := range clients {
		if _, relayed := s.relayClients[client]; relayed {
			continue
		}
		out = append(out, client)
	}
	return out
}

// announcePolicyToDirectPeers pushes the current local snapshot over every
// live authenticated direct session with the given peer.
func (s *Service) announcePolicyToDirectPeers(ctx context.Context, peerID []byte) {
	s.mu.Lock()
	clients := make([]hubClient, 0, len(s.directClients[string(peerID)]))
	for client := range s.directClients[string(peerID)] {
		clients = append(clients, client)
	}
	s.mu.Unlock()
	for _, client := range clients {
		if err := s.sendPolicyToClient(ctx, client, peerID); err != nil {
			s.logger.Debug("direct peer policy announcement failed", "error", err)
		}
	}
}

// DirectOnlineDevices returns peers with a currently authenticated direct
// session (LAN or server relay). It is intentionally separate from
// OnlineDevices, which is the hub's presence list.
func (s *Service) DirectOnlineDevices() map[string]bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]bool, len(s.directOnlinePeers))
	for id := range s.directOnlinePeers {
		out[id] = true
	}
	return out
}

func sleepContext(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// DialRelayPeer opens an end-to-end authenticated peer session through the
// NAS relay. The returned client has the same API as a direct LAN peer.
func (s *Service) DialRelayPeer(ctx context.Context, peerID []byte) (*quictransport.Client, error) {
	if s.hub.QUICURL == "" {
		return nil, errors.New("service: hub QUIC endpoint is required for relay")
	}
	peer, err := s.store.GetPeer(ctx, peerID)
	if err != nil {
		return nil, err
	}
	if peer.State != localstore.PeerActive {
		return nil, errors.New("service: relay peer is not active")
	}
	capabilities := s.relayCapabilities()
	if capabilities == 0 {
		capabilities = ^uint64(0) >> 1
	}
	return quictransport.DialRelay(ctx, s.hub.QUICURL, quictransport.RelayDialConfig{
		Identity: s.identity, ServerDeviceID: append([]byte(nil), s.hub.DeviceID...),
		ServerPublicKey: append(ed25519.PublicKey(nil), s.hub.Ed25519Public...),
		TargetDeviceID:  peer.DeviceID, TargetPublicKey: ed25519.PublicKey(peer.IDPub),
		Capabilities: capabilities, Rand: s.random, HandshakeTimeout: 5 * time.Second, Now: s.now,
	})
}

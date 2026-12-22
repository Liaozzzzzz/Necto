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
			KnotID: append([]byte(nil), s.hub.KnotID...), KeyEpoch: s.currentEpoch(),
			Rand: s.random, HandshakeTimeout: 5 * time.Second, Now: s.now,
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
		go s.serveDirectPeer(ctx, client)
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

// serveDirectPeer is shared by LAN listeners and the relay listener: both
// produce an end-to-end direct session that bypasses the hub's queue.
func (s *Service) serveDirectPeer(ctx context.Context, client *quictransport.Client) {
	defer func() { _ = client.Close() }()
	peerCtx := withDirectPeerReply(ctx, client)
	client.SetChunkHandler(func(payload []byte) error {
		return s.handleChunkFrame(peerCtx, payload)
	})
	for {
		m, err := client.ReadMessage()
		if err != nil {
			if ctx.Err() == nil {
				s.logger.Debug("direct peer session ended", "error", err)
			}
			return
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

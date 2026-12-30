package service

import (
	"context"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

// ServeLANPairing drives the inviter side of pairing for one inbound LAN
// session whose handshake was accepted with NeedsPairing. The connection is
// restricted to Pair* controls by the session layer. PairHello is matched
// against this device's live invitations by the same code that handles the
// hub relay path; a successful PairConfirm persists the peer and queues its
// MemberAdmit for the next hub connection.
func (s *Service) ServeLANPairing(ctx context.Context, client *quictransport.Client) {
	defer func() { _ = client.Close() }()
	_ = client.SetReadDeadline(s.now().Add(time.Minute))
	for {
		m, err := client.ReadMessage()
		if err != nil {
			return
		}
		if m.Kind != frame.SealedControl {
			return
		}
		c, err := frame.DecodeControl(m.Payload)
		if err != nil {
			return
		}
		switch c.Type {
		case protocol.MsgPairRequest:
			// Discovery click pairing: the clicking device only knows this
			// device's id/address. The request is untrusted until the local
			// user explicitly allows it: an invitation carries the current
			// group key, so answering requests automatically would let any
			// LAN host join without the user ever seeing a prompt.
			name, _ := codec.GetText(c.Msg, 1)
			if !s.approveLANPairRequest(ctx, client.Result().PeerDeviceID, name) {
				_ = client.SendControl(protocol.MsgPairReject, map[uint8]any{})
				return
			}
			// A LAN discovery request always creates a new local pair. Shared
			// group membership is only granted by an explicitly generated
			// server invitation; scanning must never silently join that group.
			group, err := s.CreateLocalGroup(ctx)
			if err != nil {
				s.logger.Debug("LAN PairRequest could not create local group", "error", err)
				return
			}
			view, err := s.CreateLocalInvitation(ctx, group.GroupID, InvitationOptions{TTL: 5 * time.Minute})
			if err != nil {
				s.logger.Debug("LAN PairRequest could not create local invitation", "error", err)
				return
			}
			if err := client.SendControl(protocol.MsgPairOffer, map[uint8]any{1: view.URI}); err != nil {
				s.logger.Debug("LAN PairOffer send failed", "error", err)
				return
			}
		case protocol.MsgPairHello:
			if err := s.handlePairHello(ctx, client, c); err != nil {
				s.logger.Debug("LAN PairHello rejected", "error", err)
				return
			}
		case protocol.MsgPairConfirm:
			if err := s.handleLANPairConfirm(ctx, c); err != nil {
				s.logger.Debug("LAN PairConfirm rejected", "error", err)
				return
			}
			return
		case protocol.MsgPairReject:
			_ = s.handlePairReject(c)
			return
		default:
			return
		}
		_ = client.SetReadDeadline(s.lanPairingReadDeadline(client.Result().PeerDeviceID))
	}
}

// lanPairingReadDeadline keeps the connection open while this candidate's
// SAS prompt is still valid. The old fixed one-minute deadline closed the
// invitee's transport before the five-minute invitation expired, so a delayed
// PairConfirm could be accepted locally by the candidate even though the
// inviter had already dropped the connection.
func (s *Service) lanPairingReadDeadline(peerID []byte) time.Time {
	deadline := s.now().Add(time.Minute)
	s.pair.mu.Lock()
	srv := s.pair.servers[string(peerID)]
	s.pair.mu.Unlock()
	if srv == nil {
		return deadline
	}
	if expires := time.UnixMilli(srv.InvitationExpiresAtMs()).Add(time.Second); expires.After(deadline) {
		return expires
	}
	return deadline
}

// handleLANPairConfirm is the LAN twin of handlePairConfirm. The important
// difference is admission: the confirmed peer's MemberAdmit is only queued,
// never sent back to the candidate (which is not the hub).
func (s *Service) handleLANPairConfirm(ctx context.Context, c frame.Control) error {
	var result *pairing.Result
	var confirmedKey string
	var confirmedServer *pairing.Server
	s.pair.mu.Lock()
	nowMs := s.now().UnixMilli()
	for key, srv := range s.pair.servers {
		if srv.InvitationExpiresAtMs() <= nowMs {
			delete(s.pair.servers, key)
			continue
		}
		res, err := srv.HandleConfirmControl(c)
		if err != nil {
			continue
		}
		confirmedKey = key
		confirmedServer = srv
		result = res
		break
	}
	s.pair.mu.Unlock()
	if result == nil {
		s.logger.Debug("LAN PairConfirm matched no pending invitation")
		return nil
	}
	err := s.persistPairedPeer(ctx, result)
	result.Wipe()
	s.pair.mu.Lock()
	if s.pair.servers[confirmedKey] == confirmedServer {
		delete(s.pair.servers, confirmedKey)
	}
	s.pair.mu.Unlock()
	if err == nil {
		s.notifyPeersChanged()
	}
	return err
}

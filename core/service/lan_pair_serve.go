package service

import (
	"context"
	"time"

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
		_ = client.SetReadDeadline(s.now().Add(time.Minute))
	}
}

// handleLANPairConfirm is the LAN twin of handlePairConfirm. The important
// difference is admission: the confirmed peer's MemberAdmit is only queued,
// never sent back to the candidate (which is not the hub).
func (s *Service) handleLANPairConfirm(ctx context.Context, c frame.Control) error {
	var result *pairing.Result
	var confirmedKey string
	var confirmedServer *pairing.Server
	s.pair.mu.Lock()
	for key, srv := range s.pair.servers {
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
	return err
}

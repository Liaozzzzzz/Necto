package service

import (
	"context"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func validDeviceDisplayName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return "", errors.New("service: device name is empty")
	}
	if utf8.RuneCountInString(name) > 120 {
		return "", errors.New("service: device name is too long")
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return "", errors.New("service: device name contains control characters")
		}
	}
	return name, nil
}

func (s *Service) directPeerIDForClient(client hubClient) []byte {
	if client == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for peerID, clients := range s.directClients {
		if _, ok := clients[client]; ok && len(peerID) == 16 {
			return []byte(peerID)
		}
	}
	return nil
}

// handleDirectMemberProfile lets a directly connected LAN/relay peer rename
// itself without a hub round trip. The hub path (wss.Server) remains
// authoritative for server groups and still broadcasts a DevList.
func (s *Service) handleDirectMemberProfile(ctx context.Context, c frame.Control) error {
	client := directPeerReply(ctx)
	if client == nil {
		return nil
	}
	peerID := s.directPeerIDForClient(client)
	if len(peerID) != 16 {
		return nil
	}
	rawName, err := codec.GetText(c.Msg, 1)
	if err != nil {
		return nil
	}
	name, err := validDeviceDisplayName(rawName)
	if err != nil {
		return nil
	}
	platform, err := codec.GetUint8(c.Msg, 2)
	if err != nil {
		return nil
	}
	capabilities, err := codec.GetUint(c.Msg, 3)
	if err != nil {
		return nil
	}
	if err := s.store.UpdateMemberProfile(ctx, peerID, name, platform, capabilities); err != nil {
		s.logger.Debug("direct member profile update failed", "error", err)
		return nil
	}
	if s.onPeersChanged != nil {
		s.onPeersChanged()
	}
	return nil
}

func (s *Service) sendDeviceProfile(client hubClient) {
	s.mu.Lock()
	name, platform, capabilities := s.deviceName, s.platform, s.capabilities
	s.mu.Unlock()
	if name == "" || client == nil {
		return
	}
	_ = client.SendControl(protocol.MsgMemberProfile, map[uint8]any{
		1: name, 2: platform, 3: capabilities,
	})
}

func (s *Service) announceProfileToDirectClients() {
	s.mu.Lock()
	clients := make([]hubClient, 0)
	for _, set := range s.directClients {
		for client := range set {
			clients = append(clients, client)
		}
	}
	s.mu.Unlock()
	for _, client := range clients {
		s.sendDeviceProfile(client)
	}
}

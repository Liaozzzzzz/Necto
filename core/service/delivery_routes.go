package service

import (
	"encoding/hex"
	"strings"

	"github.com/google/uuid"
)

// markDeliveryRoute remembers the route that most recently produced a valid
// ClipAck for one sender-side delivery. This is a session hint: it is not
// durable and is only used to explain the most recent successful delivery.
func (s *Service) markDeliveryRoute(eventID, peerID []byte, route string) {
	if route != "lan" && route != "server" {
		return
	}
	key := hex.EncodeToString(eventID) + ":" + hex.EncodeToString(peerID)
	s.deliveryRoutesMu.Lock()
	if s.deliveryRoutes == nil {
		s.deliveryRoutes = make(map[string]string)
	}
	if len(s.deliveryRoutes) >= 4096 {
		// A session-only hint does not need unbounded history. Dropping the
		// oldest bookkeeping wholesale keeps this map small; the UI falls back
		// to the current route when no ack hint is available.
		s.deliveryRoutes = make(map[string]string)
	}
	s.deliveryRoutes[key] = route
	s.deliveryRoutesMu.Unlock()
}

// DeliveryRoutes returns the latest successful route per peer for an event.
// Missing entries are normal (for example after a restart or before an ack).
func (s *Service) DeliveryRoutes(eventID string) map[string]string {
	raw, err := uuid.Parse(eventID)
	if err != nil {
		return map[string]string{}
	}
	prefix := hex.EncodeToString(raw[:]) + ":"
	out := make(map[string]string)
	s.deliveryRoutesMu.Lock()
	for key, route := range s.deliveryRoutes {
		if strings.HasPrefix(key, prefix) {
			out[strings.TrimPrefix(key, prefix)] = route
		}
	}
	s.deliveryRoutesMu.Unlock()
	return out
}

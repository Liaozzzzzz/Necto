package service

import (
	"encoding/hex"
	"testing"

	"github.com/google/uuid"
)

func TestDeliveryRoutesTracksLatestAckRoutePerPeer(t *testing.T) {
	svc := &Service{}
	eventID := uuid.New()
	peer := make([]byte, 16)
	peer[0] = 0x42
	svc.markDeliveryRoute(eventID[:], peer, "lan")

	routes := svc.DeliveryRoutes(eventID.String())
	if routes[hex.EncodeToString(peer)] != "lan" {
		t.Fatalf("delivery route = %+v", routes)
	}
	svc.markDeliveryRoute(eventID[:], peer, "server")
	if got := svc.DeliveryRoutes(eventID.String())[hex.EncodeToString(peer)]; got != "server" {
		t.Fatalf("updated delivery route = %q", got)
	}
}

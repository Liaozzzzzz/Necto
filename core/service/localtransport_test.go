package service

import (
	"bytes"
	"testing"
)

func TestLocalPairSessionsExcludeRelayedClients(t *testing.T) {
	peerID := bytes.Repeat([]byte{0x61}, 16)
	lan := &countingHubClient{}
	relay := &countingHubClient{}
	svc := &Service{}
	svc.addDirectClient(peerID, lan)
	svc.addDirectClient(peerID, relay)
	svc.markRelayClient(relay)
	defer svc.unmarkRelayClient(relay)

	all := svc.directClientsFor(peerID)
	if len(all) != 2 {
		t.Fatalf("all direct clients = %d, want 2", len(all))
	}
	local := svc.directClientsForLAN(peerID)
	if len(local) != 1 || local[0] != lan {
		t.Fatalf("LAN clients = %#v, want only the non-relayed client", local)
	}
	if !svc.isRelayClient(relay) || svc.isRelayClient(lan) {
		t.Fatal("relay client classification is wrong")
	}
}

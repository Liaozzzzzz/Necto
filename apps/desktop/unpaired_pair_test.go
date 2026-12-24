//go:build windows || darwin

package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"net"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

func TestDialUnpairedLANRetriesWithFreshAddress(t *testing.T) {
	caller, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	target, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	targetHex := hex.EncodeToString(target.DeviceID)

	server, freshAddress, err := quictransport.ListenPeer(quictransport.PeerServerConfig{
		ListenAddr: "127.0.0.1:0", Identity: target,
		Capabilities: 0x1b, GroupID: make([]byte, 16), KeyEpoch: 0,
		AllowPairing: true, PeerLookup: func([]byte) (ed25519.PublicKey, error) {
			return nil, handshake.ErrUnknownPeer
		},
		HandshakeTimeout: 2 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()

	// A silent UDP socket makes the first (stale-address) dial time out while
	// the freshly resolved listener can still complete the handshake.
	blackhole, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer blackhole.Close()
	staleAddress := blackhole.LocalAddr().String()

	oldResolve := lanResolve
	defer func() { lanResolve = oldResolve }()
	resolveCalls := 0
	lanResolve = func(_ context.Context, deviceID string, _ time.Duration) (discovery.Entry, error) {
		resolveCalls++
		return discovery.Entry{DeviceID: deviceID, Address: freshAddress}, nil
	}
	acceptCtx, cancelAccept := context.WithCancel(context.Background())
	defer cancelAccept()
	accepted := make(chan *quictransport.Client, 1)
	go func() {
		client, acceptErr := server.Accept(acceptCtx)
		if acceptErr == nil {
			accepted <- client
		}
	}()

	app := &DesktopApp{lanAddresses: map[string]string{targetHex: staleAddress}}
	client, err := app.dialUnpairedLAN(targetHex, target.DeviceID, caller)
	if err != nil {
		t.Fatalf("dialUnpairedLAN with stale cache: %v", err)
	}
	defer client.Close()
	if !client.Result().NeedsPairing {
		t.Fatal("fresh listener did not mark the new device as needing pairing")
	}
	if resolveCalls == 0 {
		t.Fatal("stale address was not refreshed through mDNS")
	}
	if got := app.lanAddress(targetHex); got != freshAddress {
		t.Fatalf("refreshed LAN address = %q, want %q", got, freshAddress)
	}
	select {
	case acceptedClient := <-accepted:
		_ = acceptedClient.Close()
	case <-time.After(2 * time.Second):
		t.Fatal("fresh listener did not accept the retried connection")
	}
}

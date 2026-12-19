//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestLanDiscoveryFeedsDeviceListCandidate(t *testing.T) {
	env := newAppTestEnv(t)
	peer, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := env.app.store.UpsertPeer(ctx, localstore.Peer{
		DeviceID: peer.DeviceID, KnotID: bytes.Repeat([]byte{0x55}, 16), Name: "Phone",
		Platform: 3, IDPub: peer.Ed25519Public, XPub: peer.X25519Public,
		Capabilities: 0x1b, JoinedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	peerHex := hex.EncodeToString(peer.DeviceID)

	oldBrowse, oldWindow, oldInterval := lanBrowse, lanScanWindow, lanScanInterval
	defer func() { lanBrowse, lanScanWindow, lanScanInterval = oldBrowse, oldWindow, oldInterval }()
	lanScanWindow = 10 * time.Millisecond
	lanScanInterval = 10 * time.Millisecond
	lanBrowse = func(_ context.Context, callback func(discovery.Entry)) error {
		go callback(discovery.Entry{
			Instance: "necto-phone", Address: "192.0.2.44:4433", Port: 4433,
			DeviceID: peerHex, Version: "1",
		})
		return nil
	}
	discoveryCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	env.app.startLanDiscovery(discoveryCtx)
	defer env.app.stopLanDiscovery()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && env.app.lanAddress(peerHex) == "" {
		time.Sleep(5 * time.Millisecond)
	}
	if got := env.app.lanAddress(peerHex); got != "192.0.2.44:4433" {
		t.Fatalf("LAN candidate = %q, want 192.0.2.44:4433", got)
	}
	devices, err := env.app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, device := range devices {
		if device.DeviceID == peerHex {
			found = true
			if device.LanAddress != "192.0.2.44:4433" {
				t.Fatalf("device LAN address = %q, want mDNS candidate", device.LanAddress)
			}
		}
	}
	if !found {
		t.Fatalf("peer %s missing from devices: %+v", peerHex, devices)
	}
	// Clearing the candidate must remove it from GetDevices as well.
	env.app.setLanAddresses(map[string]string{})
	if got := env.app.lanAddress(peerHex); got != "" {
		t.Fatalf("cleared LAN candidate = %q", got)
	}
}

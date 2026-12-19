//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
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

func TestProbeLanPeerUsesCandidateAndPinnedIdentity(t *testing.T) {
	env := newAppTestEnv(t)
	peer, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	local, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := env.app.store.UpsertPeer(ctx, localstore.Peer{
		DeviceID: peer.DeviceID, KnotID: bytes.Repeat([]byte{0x66}, 16), Name: "Phone",
		Platform: 3, IDPub: peer.Ed25519Public, XPub: peer.X25519Public,
		Capabilities: 0x1b, JoinedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	peerHex := hex.EncodeToString(peer.DeviceID)
	env.app.syncRT = &desktopSync{identity: local}
	env.app.setLanAddresses(map[string]string{peerHex: "192.0.2.77:4433"})

	oldDial := lanProbeDial
	defer func() { lanProbeDial = oldDial }()
	called := false
	lanProbeDial = func(gotCtx context.Context, gotIdentity *identity.Identity, gotPeer localstore.Peer, address string) error {
		called = true
		if gotIdentity != local || !bytes.Equal(gotPeer.DeviceID, peer.DeviceID) || address != "192.0.2.77:4433" {
			t.Fatalf("probe dial args = identity=%p peer=%x address=%q", gotIdentity, gotPeer.DeviceID, address)
		}
		if _, ok := gotCtx.Deadline(); !ok {
			t.Fatal("probe context has no deadline")
		}
		return nil
	}
	ok, err := env.app.ProbeLanPeer(peerHex)
	if err != nil || !ok || !called {
		t.Fatalf("ProbeLanPeer = %v, %v, called=%v", ok, err, called)
	}

	lanProbeDial = func(context.Context, *identity.Identity, localstore.Peer, string) error {
		return errors.New("unreachable")
	}
	if ok, err := env.app.ProbeLanPeer(peerHex); ok || err == nil {
		t.Fatalf("failed probe = %v, %v", ok, err)
	}
	env.app.setLanAddresses(map[string]string{})
	if ok, err := env.app.ProbeLanPeer(peerHex); ok || err == nil {
		t.Fatalf("probe without LAN candidate = %v, %v", ok, err)
	}
	if ok, err := env.app.ProbeLanPeer("not-hex"); ok || err == nil {
		t.Fatalf("probe with invalid id = %v, %v", ok, err)
	}
}

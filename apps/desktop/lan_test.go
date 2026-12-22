//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/service"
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
	// Populate the cached candidate with a paired-device peer table.
	env.app.syncRT = &desktopSync{}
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
	env.app.markLanSuccess(peerHex, 1_766_000_000_000)
	devices, err = env.app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	for _, device := range devices {
		if device.DeviceID == peerHex && device.LanLastSuccessMs != 1_766_000_000_000 {
			t.Fatalf("device LAN last success = %d", device.LanLastSuccessMs)
		}
	}
	// Clearing the candidate must remove it (and its last-success hint) from
	// GetDevices as well.
	env.app.stopLanDiscovery()
	env.app.setLanAddresses(map[string]string{})
	if got := env.app.lanAddress(peerHex); got != "" || env.app.lanLastSuccessAt(peerHex) != 0 {
		t.Fatalf("cleared LAN candidate state = %q / %d", got, env.app.lanLastSuccessAt(peerHex))
	}
}

func TestStatusExposesSortedLanCandidateIDs(t *testing.T) {
	env := newAppTestEnv(t)
	first := strings.Repeat("a1", 16)
	second := strings.Repeat("b2", 16)
	env.app.setLanAddresses(map[string]string{
		second:  "192.0.2.22:4433",
		first:   "192.0.2.11:4433",
		"short": "192.0.2.33:4433",
	})
	status, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if len(status.LanCandidates) != 2 ||
		status.LanCandidates[0] != first || status.LanCandidates[1] != second {
		t.Fatalf("LAN candidates = %v, want sorted [%s %s]", status.LanCandidates, first, second)
	}
	if len(status.LanDevices) != 2 ||
		status.LanDevices[0] != (LanCandidate{DeviceID: first, Address: "192.0.2.11:4433"}) ||
		status.LanDevices[1] != (LanCandidate{DeviceID: second, Address: "192.0.2.22:4433"}) {
		t.Fatalf("LAN device entries = %+v", status.LanDevices)
	}

	env.app.setLanAddresses(map[string]string{})
	status, err = env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if len(status.LanCandidates) != 0 {
		t.Fatalf("LAN candidates after clearing = %v", status.LanCandidates)
	}
	if len(status.LanDevices) != 0 {
		t.Fatalf("LAN devices after clearing = %v", status.LanDevices)
	}
}

func TestLanDiscoveryPublishesFirstCandidateBeforeScanWindow(t *testing.T) {
	env := newAppTestEnv(t)
	peer, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	peerHex := hex.EncodeToString(peer.DeviceID)

	oldBrowse, oldWindow, oldInterval := lanBrowse, lanScanWindow, lanScanInterval
	t.Cleanup(func() {
		lanBrowse, lanScanWindow, lanScanInterval = oldBrowse, oldWindow, oldInterval
	})
	lanScanWindow = 5 * time.Second
	lanScanInterval = 5 * time.Second
	lanBrowse = func(_ context.Context, callback func(discovery.Entry)) error {
		callback(discovery.Entry{
			Instance: "necto-phone", Address: "192.0.2.55:4433", Port: 4433,
			DeviceID: peerHex, Version: "1",
		})
		return nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	env.app.startLanDiscovery(ctx)
	defer env.app.stopLanDiscovery()

	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		status, err := env.app.GetStatus()
		if err != nil {
			t.Fatal(err)
		}
		if len(status.LanCandidates) == 1 && status.LanCandidates[0] == peerHex {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	status, _ := env.app.GetStatus()
	t.Fatalf("LAN candidate was not published before the 5s scan window: %v", status.LanCandidates)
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

func TestLANFallbackUsesPendingOutboxEnvelope(t *testing.T) {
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
		DeviceID: peer.DeviceID, KnotID: bytes.Repeat([]byte{0x67}, 16), Name: "Phone",
		Platform: 3, IDPub: peer.Ed25519Public, XPub: peer.X25519Public,
		Capabilities: 0x1b, JoinedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	peerHex := hex.EncodeToString(peer.DeviceID)
	env.app.syncRT = &desktopSync{identity: local} // no hub service => offline
	env.app.setLanAddresses(map[string]string{peerHex: "192.0.2.81:4433"})
	ev, err := env.app.store.InsertText(ctx, "lan fallback text", 1000)
	if err != nil {
		t.Fatal(err)
	}
	eventUUID, err := uuid.Parse(ev.ID)
	if err != nil {
		t.Fatal(err)
	}
	msgID := bytes.Repeat([]byte{0x77}, 16)
	payload := []byte{0xa1, 0x01, 0x02}
	nowMs := time.Now().UnixMilli()
	if err := env.app.store.EnqueueOutboxWithDeliveries(ctx, localstore.OutboxEntry{
		MsgID: msgID, Kind: "clip", Payload: payload, CreatedAtMs: 1000,
	}, eventUUID[:], [][]byte{peer.DeviceID}, nowMs, nowMs+int64(time.Hour/time.Millisecond)); err != nil {
		t.Fatal(err)
	}

	oldSend := lanSendEnvelope
	defer func() { lanSendEnvelope = oldSend }()
	called := make(chan struct{}, 1)
	lanSendEnvelope = func(gotCtx context.Context, id *identity.Identity, gotPeer localstore.Peer, address string, gotMsgID, gotPayload []byte, svc *service.Service) error {
		if id != local || !bytes.Equal(gotPeer.DeviceID, peer.DeviceID) || address != "192.0.2.81:4433" ||
			!bytes.Equal(gotMsgID, msgID) || !bytes.Equal(gotPayload, payload) {
			t.Fatalf("LAN fallback args = id=%p peer=%x addr=%q msg=%x payload=%x", id, gotPeer.DeviceID, address, gotMsgID, gotPayload)
		}
		if _, ok := gotCtx.Deadline(); !ok {
			t.Fatal("LAN fallback context has no deadline")
		}
		called <- struct{}{}
		return nil
	}
	workerCtx, cancelWorker := context.WithCancel(context.Background())
	defer cancelWorker()
	env.app.startLanFallbackWorker(workerCtx)
	defer env.app.stopLanFallbackWorker()
	select {
	case <-called:
	case <-time.After(3 * time.Second):
		t.Fatal("LAN fallback did not send the pending outbox envelope")
	}
	// LAN delivery is a copy: the hub outbox remains pending for the real hub.
	out, err := env.app.store.GetOutbox(ctx, msgID)
	if err != nil || out.State != localstore.OutboxPending {
		t.Fatalf("hub outbox after LAN fallback = %+v, %v", out, err)
	}
}

func TestLANFallbackRetriesUntilDiscoveryFindsAddress(t *testing.T) {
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
		DeviceID: peer.DeviceID, KnotID: bytes.Repeat([]byte{0x68}, 16), Name: "Phone",
		Platform: 3, IDPub: peer.Ed25519Public, XPub: peer.X25519Public,
		Capabilities: 0x1b, JoinedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	peerHex := hex.EncodeToString(peer.DeviceID)
	env.app.syncRT = &desktopSync{identity: local}
	ev, err := env.app.store.InsertText(ctx, "late LAN candidate", 1000)
	if err != nil {
		t.Fatal(err)
	}
	eventUUID, err := uuid.Parse(ev.ID)
	if err != nil {
		t.Fatal(err)
	}
	msgID := bytes.Repeat([]byte{0x78}, 16)
	payload := []byte{0xa1, 0x01, 0x03}
	nowMs := time.Now().UnixMilli()
	if err := env.app.store.EnqueueOutboxWithDeliveries(ctx, localstore.OutboxEntry{
		MsgID: msgID, Kind: "clip", Payload: payload, CreatedAtMs: 1000,
	}, eventUUID[:], [][]byte{peer.DeviceID}, nowMs, nowMs+int64(time.Hour/time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	// The hub accepted the envelope before the phone went away. Its outbox row
	// is no longer pending, but the recipient delivery is still unresolved.
	if err := env.app.store.AckOutbox(ctx, msgID); err != nil {
		t.Fatal(err)
	}

	oldSend, oldTick := lanSendEnvelope, lanFallbackTick
	defer func() { lanSendEnvelope, lanFallbackTick = oldSend, oldTick }()
	lanFallbackTick = 20 * time.Millisecond
	sent := make(chan string, 2)
	lanSendEnvelope = func(_ context.Context, _ *identity.Identity, gotPeer localstore.Peer, address string, gotMsgID, gotPayload []byte, _ *service.Service) error {
		if !bytes.Equal(gotMsgID, msgID) || !bytes.Equal(gotPayload, payload) || !bytes.Equal(gotPeer.DeviceID, peer.DeviceID) {
			t.Fatalf("LAN fallback args = peer=%x addr=%q msg=%x payload=%x", gotPeer.DeviceID, address, gotMsgID, gotPayload)
		}
		sent <- address
		return nil
	}

	workerCtx, cancelWorker := context.WithCancel(context.Background())
	defer cancelWorker()
	env.app.startLanFallbackWorker(workerCtx)
	defer env.app.stopLanFallbackWorker()
	select {
	case address := <-sent:
		t.Fatalf("LAN fallback sent before discovery had an address: %s", address)
	case <-time.After(80 * time.Millisecond):
	}

	env.app.setLanAddresses(map[string]string{peerHex: "192.0.2.82:4433"})
	select {
	case address := <-sent:
		if address != "192.0.2.82:4433" {
			t.Fatalf("LAN fallback address = %q", address)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("LAN fallback did not retry after discovery found the phone")
	}
	// The resolved delivery is remembered for this process; the worker must not
	// keep re-sending the same clipboard event on every tick.
	select {
	case address := <-sent:
		t.Fatalf("LAN fallback sent a duplicate after success: %s", address)
	case <-time.After(100 * time.Millisecond):
	}
}

func TestSendFilesViaLANNeedsCandidate(t *testing.T) {
	env := newAppTestEnv(t)
	if _, err := env.app.sendFilesViaLAN(&desktopSync{}, []string{"/tmp/example.bin"}); err == nil {
		t.Fatal("LAN file fallback without candidates succeeded")
	}
}

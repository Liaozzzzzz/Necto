//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync/atomic"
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
		DeviceID: peer.DeviceID, GroupID: bytes.Repeat([]byte{0x55}, 16), Name: "Phone",
		Platform: 3, IDPub: peer.Ed25519Public, XPub: peer.X25519Public,
		Capabilities: 0x1b, JoinedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	peerHex := hex.EncodeToString(peer.DeviceID)

	oldBrowse, oldWindow, oldInterval := lanBrowse, lanScanWindow, lanScanInterval
	oldAllowed := lanDiscoveredAddressAllowed
	defer func() {
		lanBrowse, lanScanWindow, lanScanInterval = oldBrowse, oldWindow, oldInterval
		lanDiscoveredAddressAllowed = oldAllowed
	}()
	lanDiscoveredAddressAllowed = func(*DesktopApp, string) bool { return true }
	lanScanWindow = 10 * time.Millisecond
	lanScanInterval = 10 * time.Millisecond
	lanBrowse = func(_ context.Context, callback func(discovery.Entry), _ discovery.BrowseOptions) error {
		go callback(discovery.Entry{
			Instance: "necto-phone", Address: "192.0.2.44:4433", Port: 4433,
			DeviceID: peerHex, Version: "1", Name: "书房手机",
		})
		return nil
	}
	discoveryCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// Populate the cached candidate with a paired-device peer table.
	env.app.syncRT.Store(&desktopSync{})
	env.app.startLanDiscovery(discoveryCtx)
	defer env.app.stopLanDiscovery()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && env.app.lanAddress(peerHex) == "" {
		time.Sleep(5 * time.Millisecond)
	}
	if got := env.app.lanAddress(peerHex); got != "192.0.2.44:4433" {
		t.Fatalf("LAN candidate = %q, want 192.0.2.44:4433", got)
	}
	candidates := env.app.lanCandidates()
	if len(candidates) != 1 || candidates[0].Name != "书房手机" {
		t.Fatalf("LAN candidate name = %+v, want 书房手机", candidates)
	}
	devices, err := env.app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, device := range devices {
		if device.DeviceID == peerHex {
			found = true
			if device.Online || !device.LanDiscovered {
				t.Fatalf("LAN-discovered paired device presence = online:%v lan_discovered:%v", device.Online, device.LanDiscovered)
			}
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

func TestLanDiscoveryPublishesAdvertisedDisplayName(t *testing.T) {
	env := newAppTestEnv(t)
	id := strings.Repeat("c3", 16)
	env.app.setLanDiscovery(
		map[string]string{id: "192.0.2.44:4433"},
		map[string]string{id: " 书房手机\x00 "},
	)
	status, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if len(status.LanDevices) != 1 || status.LanDevices[0].Name != "书房手机" {
		t.Fatalf("LAN devices = %+v, want mDNS name 书房手机", status.LanDevices)
	}

	// The name is cached beside the address, so an address-only refresh keeps
	// the human-readable hint for the devices page.
	env.app.setLanAddresses(map[string]string{id: "192.0.2.45:4433"})
	if got := env.app.lanCandidates(); len(got) != 1 || got[0].Name != "书房手机" {
		t.Fatalf("LAN candidates after address refresh = %+v", got)
	}

	env.app.setLanAddresses(map[string]string{})
	if got := env.app.lanCandidates(); len(got) != 0 {
		t.Fatalf("LAN candidates after clearing = %+v", got)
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
	oldAllowed := lanDiscoveredAddressAllowed
	t.Cleanup(func() {
		lanBrowse, lanScanWindow, lanScanInterval = oldBrowse, oldWindow, oldInterval
		lanDiscoveredAddressAllowed = oldAllowed
	})
	lanDiscoveredAddressAllowed = func(*DesktopApp, string) bool { return true }
	lanScanWindow = 5 * time.Second
	lanScanInterval = 5 * time.Second
	lanBrowse = func(_ context.Context, callback func(discovery.Entry), _ discovery.BrowseOptions) error {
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
		DeviceID: peer.DeviceID, GroupID: bytes.Repeat([]byte{0x66}, 16), Name: "Phone",
		Platform: 3, IDPub: peer.Ed25519Public, XPub: peer.X25519Public,
		Capabilities: 0x1b, JoinedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	peerHex := hex.EncodeToString(peer.DeviceID)
	env.app.syncRT.Store(&desktopSync{identity: local})
	env.app.setLanAddresses(map[string]string{peerHex: "192.0.2.77:4433"})

	oldAcquire := lanAcquireSession
	defer func() { lanAcquireSession = oldAcquire }()
	called := false
	lanAcquireSession = func(gotApp *DesktopApp, gotCtx context.Context, gotRT *desktopSync,
		gotPeer localstore.Peer, address string, force bool) (*lanPeerSession, error) {
		called = true
		if gotApp != env.app || gotRT == nil || gotRT.identity != local ||
			!bytes.Equal(gotPeer.DeviceID, peer.DeviceID) || address != "192.0.2.77:4433" || !force {
			t.Fatalf("probe acquire args = app=%p rt=%v peer=%x address=%q force=%v",
				gotApp, gotRT, gotPeer.DeviceID, address, force)
		}
		if _, ok := gotCtx.Deadline(); !ok {
			t.Fatal("probe context has no deadline")
		}
		return nil, nil
	}
	ok, err := env.app.ProbeLanPeer(peerHex)
	if err != nil || !ok || !called {
		t.Fatalf("ProbeLanPeer = %v, %v, called=%v", ok, err, called)
	}

	lanAcquireSession = func(*DesktopApp, context.Context, *desktopSync, localstore.Peer, string, bool) (*lanPeerSession, error) {
		return nil, errors.New("unreachable")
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
		DeviceID: peer.DeviceID, GroupID: bytes.Repeat([]byte{0x67}, 16), Name: "Phone",
		Platform: 3, IDPub: peer.Ed25519Public, XPub: peer.X25519Public,
		Capabilities: 0x1b, JoinedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	peerHex := hex.EncodeToString(peer.DeviceID)
	env.app.syncRT.Store(&desktopSync{identity: local}) // no hub service => offline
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
		GroupID: bytes.Repeat([]byte{0x67}, 16),
	}, eventUUID[:], [][]byte{peer.DeviceID}, nowMs, nowMs+int64(time.Hour/time.Millisecond)); err != nil {
		t.Fatal(err)
	}

	oldSend := lanSendEnvelope
	defer func() { lanSendEnvelope = oldSend }()
	called := make(chan struct{}, 1)
	lanSendEnvelope = func(gotCtx context.Context, _ *DesktopApp, id *identity.Identity, gotPeer localstore.Peer, address string, gotMsgID, gotPayload []byte, svc *service.Service) error {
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
		DeviceID: peer.DeviceID, GroupID: bytes.Repeat([]byte{0x68}, 16), Name: "Phone",
		Platform: 3, IDPub: peer.Ed25519Public, XPub: peer.X25519Public,
		Capabilities: 0x1b, JoinedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	peerHex := hex.EncodeToString(peer.DeviceID)
	env.app.syncRT.Store(&desktopSync{identity: local})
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
		GroupID: bytes.Repeat([]byte{0x68}, 16),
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
	lanSendEnvelope = func(_ context.Context, _ *DesktopApp, _ *identity.Identity, gotPeer localstore.Peer, address string, gotMsgID, gotPayload []byte, _ *service.Service) error {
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

// TestLANFallbackStopsRetryingEnvelopeDiscardedByPeer covers a direct peer
// that answers with DeliveredAck instead of EnvelopeAck: the envelope is
// unusable on that peer, the ledger row is settled as failed and the fallback
// worker must not re-dial it on every later tick.
func TestLANFallbackStopsRetryingEnvelopeDiscardedByPeer(t *testing.T) {
	env := newAppTestEnv(t)
	ctx := context.Background()
	// The app's own identity is already bound to its store, so the real
	// service can share that store and FailDirectDelivery settles the same
	// ledger rows the fallback worker scans.
	ks, local, err := env.app.loadDesktopIdentityForPairing(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer ks.Close()
	defer local.Wipe()
	hub, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	svc, err := service.New(ctx, service.Options{
		Store: env.app.store, Identity: local, Keys: service.MapKeyRing{1: bytes.Repeat([]byte{0x5c}, 32)},
		Hub: service.HubConfig{
			URL: "ws://127.0.0.1:1/ws/v1", DeviceID: hub.DeviceID, Ed25519Public: hub.Ed25519Public,
			GroupID: bytes.Repeat([]byte{0x5c}, 16), Epoch: 1,
		},
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = svc.Close() })
	env.app.syncRT.Store(&desktopSync{identity: local, service: svc, binding: localstore.HubBinding{GroupID: bytes.Repeat([]byte{0x5c}, 16)}})

	peer, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.app.store.UpsertPeer(ctx, localstore.Peer{
		DeviceID: peer.DeviceID, GroupID: bytes.Repeat([]byte{0x69}, 16), Name: "Phone",
		Platform: 3, IDPub: peer.Ed25519Public, XPub: peer.X25519Public,
		Capabilities: 0x1b, JoinedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	peerHex := hex.EncodeToString(peer.DeviceID)
	env.app.setLanAddresses(map[string]string{peerHex: "192.0.2.83:4433"})
	ev, err := env.app.store.InsertText(ctx, "discarded by peer", 1000)
	if err != nil {
		t.Fatal(err)
	}
	eventUUID, err := uuid.Parse(ev.ID)
	if err != nil {
		t.Fatal(err)
	}
	msgID := bytes.Repeat([]byte{0x79}, 16)
	payload := []byte{0xa1, 0x01, 0x04}
	nowMs := time.Now().UnixMilli()
	if err := env.app.store.EnqueueOutboxWithDeliveries(ctx, localstore.OutboxEntry{
		MsgID: msgID, Kind: "clip", Payload: payload, CreatedAtMs: 1000,
		GroupID: bytes.Repeat([]byte{0x69}, 16),
	}, eventUUID[:], [][]byte{peer.DeviceID}, nowMs, nowMs+int64(time.Hour/time.Millisecond)); err != nil {
		t.Fatal(err)
	}

	oldSend := lanSendEnvelope
	defer func() { lanSendEnvelope = oldSend }()
	calls := 0
	lanSendEnvelope = func(_ context.Context, _ *DesktopApp, _ *identity.Identity, _ localstore.Peer, _ string, gotMsgID, _ []byte, gotSvc *service.Service) error {
		calls++
		if gotSvc == nil || !bytes.Equal(gotMsgID, msgID) {
			t.Fatalf("LAN fallback args = svc=%v msg=%x", gotSvc, gotMsgID)
		}
		// This is what sendLanEnvelope does after a DeliveredAck.
		if err := gotSvc.FailDirectDelivery(ctx, gotMsgID, "对方无法处理这条消息（已拒绝）"); err != nil {
			t.Fatal(err)
		}
		return errLanPeerDiscarded
	}
	delivered := make(map[string]map[string]bool)
	failures := make(map[string]lanFallbackFailure)
	env.app.drainLanFallback(ctx, delivered, failures)
	if calls != 1 {
		t.Fatalf("first drain: LAN fallback calls = %d, want 1", calls)
	}
	rows, err := env.app.store.DeliveriesForMessage(ctx, msgID)
	if err != nil || len(rows) != 1 || rows[0].State != localstore.DeliveryFailed {
		t.Fatalf("delivery rows after discard = %+v, %v", rows, err)
	}
	env.app.drainLanFallback(ctx, delivered, failures)
	env.app.drainLanFallback(ctx, delivered, failures)
	if calls != 1 {
		t.Fatalf("discarded envelope was retried: LAN fallback calls = %d, want 1", calls)
	}
}

func TestDeliveredAckContainsMsgID(t *testing.T) {
	msgID := bytes.Repeat([]byte{0x7a}, 16)
	other := bytes.Repeat([]byte{0x7b}, 16)
	ack := map[uint8]any{1: bytes.Repeat([]byte{0x01}, 16), 2: []any{other, msgID}}
	if !deliveredAckContains(ack, msgID) {
		t.Fatal("DeliveredAck naming msgID was not recognised")
	}
	if deliveredAckContains(ack, bytes.Repeat([]byte{0x7c}, 16)) {
		t.Fatal("DeliveredAck without msgID was recognised")
	}
	if deliveredAckContains(map[uint8]any{1: other}, msgID) {
		t.Fatal("DeliveredAck without an id array was recognised")
	}
}

func TestLanDiscoveryClearsStaleAddressesWhenBrowseKeepsFailing(t *testing.T) {
	env := newAppTestEnv(t)
	peerHex := strings.Repeat("a5", 16)
	env.app.setLanAddresses(map[string]string{peerHex: "192.0.2.90:4433"})

	oldBrowse, oldWindow, oldInterval, oldGrace := lanBrowse, lanScanWindow, lanScanInterval, lanAddressGrace
	t.Cleanup(func() {
		lanBrowse, lanScanWindow, lanScanInterval, lanAddressGrace = oldBrowse, oldWindow, oldInterval, oldGrace
	})
	lanScanWindow = 5 * time.Millisecond
	lanScanInterval = 5 * time.Millisecond
	lanAddressGrace = 40 * time.Millisecond
	lanBrowse = func(context.Context, func(discovery.Entry), discovery.BrowseOptions) error {
		return errors.New("multicast unavailable")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	env.app.startLanDiscovery(ctx)
	defer env.app.stopLanDiscovery()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && env.app.lanAddress(peerHex) != "" {
		time.Sleep(5 * time.Millisecond)
	}
	if got := env.app.lanAddress(peerHex); got != "" {
		t.Fatalf("LAN address kept after browse failed past the grace window: %q", got)
	}
}

func TestScanLanDevicesRefreshesBeforeScheduledInterval(t *testing.T) {
	env := newAppTestEnv(t)
	peerHex := strings.Repeat("d4", 16)

	oldBrowse, oldWindow, oldInterval := lanBrowse, lanScanWindow, lanScanInterval
	oldAllowed := lanDiscoveredAddressAllowed
	t.Cleanup(func() {
		lanBrowse, lanScanWindow, lanScanInterval = oldBrowse, oldWindow, oldInterval
		lanDiscoveredAddressAllowed = oldAllowed
	})
	lanDiscoveredAddressAllowed = func(*DesktopApp, string) bool { return true }
	lanScanWindow = 50 * time.Millisecond
	lanScanInterval = time.Hour

	firstCallback := make(chan func(discovery.Entry), 1)
	var calls atomic.Int32
	lanBrowse = func(_ context.Context, callback func(discovery.Entry), _ discovery.BrowseOptions) error {
		if calls.Add(1) == 1 {
			firstCallback <- callback
			return nil
		}
		go callback(discovery.Entry{
			Instance: "necto-phone", Address: "192.0.2.144:4433", Port: 4433,
			DeviceID: peerHex, Version: "1", Name: "书房手机",
		})
		return nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	env.app.startLanDiscovery(ctx)
	defer env.app.stopLanDiscovery()
	select {
	case <-firstCallback:
	case <-time.After(time.Second):
		t.Fatal("resident LAN browse was not started")
	}

	scanDone := make(chan error, 1)
	go func() { scanDone <- env.app.ScanLanDevices() }()
	select {
	case err := <-scanDone:
		if err != nil {
			t.Fatalf("manual LAN scan failed: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("manual LAN scan did not finish")
	}
	if calls.Load() < 2 {
		t.Fatalf("browse calls = %d, want an immediate refresh", calls.Load())
	}
	if got := env.app.lanAddress(peerHex); got != "192.0.2.144:4433" {
		t.Fatalf("manual LAN scan address = %q", got)
	}
	if got := env.app.lanCandidates(); len(got) != 1 || got[0].Name != "书房手机" {
		t.Fatalf("manual LAN scan candidates = %+v", got)
	}
}

func TestLanDiscoveryKeepsResidentListenerAcrossRefreshes(t *testing.T) {
	env := newAppTestEnv(t)
	peerHex := strings.Repeat("b6", 16)

	oldBrowse, oldWindow, oldInterval, oldGrace, oldPrune := lanBrowse, lanScanWindow, lanScanInterval, lanAddressGrace, lanScanPruneInterval
	oldAllowed := lanDiscoveredAddressAllowed
	t.Cleanup(func() {
		lanBrowse, lanScanWindow, lanScanInterval, lanAddressGrace, lanScanPruneInterval = oldBrowse, oldWindow, oldInterval, oldGrace, oldPrune
		lanDiscoveredAddressAllowed = oldAllowed
	})
	lanDiscoveredAddressAllowed = func(*DesktopApp, string) bool { return true }
	lanScanWindow = 5 * time.Millisecond
	lanScanInterval = 20 * time.Millisecond
	lanAddressGrace = 200 * time.Millisecond
	lanScanPruneInterval = 20 * time.Millisecond

	type browseCall struct {
		ctx      context.Context
		callback func(discovery.Entry)
	}
	first := make(chan browseCall, 1)
	var calls atomic.Int32
	lanBrowse = func(ctx context.Context, callback func(discovery.Entry), _ discovery.BrowseOptions) error {
		calls.Add(1)
		select {
		case first <- browseCall{ctx: ctx, callback: callback}:
		default:
		}
		return nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	env.app.startLanDiscovery(ctx)
	defer env.app.stopLanDiscovery()

	var resident browseCall
	select {
	case resident = <-first:
	case <-time.After(time.Second):
		t.Fatal("resident LAN browse was not started")
	}
	deadline := time.Now().Add(time.Second)
	for calls.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(2 * time.Millisecond)
	}
	if calls.Load() < 2 {
		t.Fatalf("browse calls = %d, want a separate scheduled refresh", calls.Load())
	}
	if err := resident.ctx.Err(); err != nil {
		t.Fatalf("resident browse context ended when the refresh started: %v", err)
	}

	// A message arriving after refresh scans have started must still reach the
	// device list through the original long-lived listener.
	resident.callback(discovery.Entry{
		Instance: "necto-phone", Address: "192.0.2.130:4433", Port: 4433,
		DeviceID: peerHex, Version: "1",
	})
	deadline = time.Now().Add(time.Second)
	for time.Now().Before(deadline) && env.app.lanAddress(peerHex) == "" {
		time.Sleep(2 * time.Millisecond)
	}
	if got := env.app.lanAddress(peerHex); got != "192.0.2.130:4433" {
		t.Fatalf("post-refresh resident announcement address = %q", got)
	}

	env.app.stopLanDiscovery()
	select {
	case <-resident.ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("resident LAN browse context was not cancelled on stop")
	}
}

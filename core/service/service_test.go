package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"io"
	"log/slog"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/hub"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/liaozzzzzz/necto/core/wss"
)

type testHub struct {
	http     *httptest.Server
	wsURL    string
	quicAddr string
	st       *store.Store
	rt       *hub.Runtime
	chunks   *cas.Store
}

func newTestHub(t *testing.T) *testHub {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()
	st, err := store.Open(ctx, filepath.Join(root, "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	ks, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	rt, err := hub.Open(ctx, hub.Options{Store: st, KeyStore: ks})
	if err != nil {
		t.Fatal(err)
	}
	chunks, err := cas.Open(filepath.Join(root, "chunks"))
	if err != nil {
		t.Fatal(err)
	}
	wsHandler, err := wss.New(wss.Config{
		Runtime: rt, Chunks: chunks, AllowPairing: true,
		DevListThrottle: 25 * time.Millisecond,
		Logger:          slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	quicServer, quicAddr, err := quictransport.Listen(quictransport.ServerConfig{
		ListenAddr: "127.0.0.1:0", Handler: wsHandler,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	runCtx, cancelQUIC := context.WithCancel(context.Background())
	quicDone := make(chan error, 1)
	go func() { quicDone <- quicServer.Serve(runCtx) }()
	s := httptest.NewServer(wsHandler)
	t.Cleanup(func() {
		cancelQUIC()
		_ = quicServer.Close()
		select {
		case <-quicDone:
		case <-time.After(2 * time.Second):
		}
		s.Close()
		_ = rt.Close()
		_ = st.Close()
	})
	return &testHub{
		http: s, wsURL: "ws" + strings.TrimPrefix(s.URL, "http") + "/ws/v1", quicAddr: quicAddr,
		st: st, rt: rt, chunks: chunks,
	}
}

func newIdentity(t *testing.T) *identity.Identity {
	t.Helper()
	id, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func addHubMember(t *testing.T, h *testHub, id *identity.Identity, name string) {
	t.Helper()
	err := h.st.CreateMember(context.Background(), store.Member{
		DeviceID: id.DeviceID, GroupID: h.rt.GroupID(), Name: name, Platform: 2,
		IDPub: id.Ed25519Public, XPub: id.X25519Public,
		Capabilities: wss.DefaultCapabilities, JoinedAtMs: 1000,
	})
	if err != nil {
		t.Fatal(err)
	}
}

type device struct {
	id        *identity.Identity
	ls        *localstore.Store
	svc       *Service
	keys      MapKeyRing
	applied   chan string
	chunks    *cas.Store
	downloads string
	keyStore  *keystore.Store
}

func newDevice(t *testing.T, h *testHub, id *identity.Identity, peers []*identity.Identity, groupKey []byte, tweaks ...func(*Options)) *device {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()
	ls, err := localstore.Open(ctx, filepath.Join(root, "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	chunks, err := cas.Open(filepath.Join(root, "chunks"))
	if err != nil {
		t.Fatal(err)
	}
	downloads := filepath.Join(root, "downloads")
	if err := os.MkdirAll(downloads, 0o700); err != nil {
		t.Fatal(err)
	}
	keyStore, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	for i, peer := range peers {
		err := ls.UpsertPeer(ctx, localstore.Peer{
			DeviceID: peer.DeviceID, GroupID: h.rt.GroupID(), Name: "peer",
			Platform: 2, IDPub: peer.Ed25519Public, XPub: peer.X25519Public,
			Capabilities: wss.DefaultCapabilities, JoinedAtMs: int64(1000 + i),
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	applied := make(chan string, 16)
	keys := MapKeyRing{h.rt.Epoch(): groupKey}
	opts := Options{
		Store: ls, Identity: id, Keys: keys, KeyStore: keyStore,
		ChunkStore: chunks, DownloadDir: downloads, AutoAcceptFiles: true,
		FileRetryCount: 5,
		Hub: HubConfig{
			URL: h.wsURL, QUICURL: "quic://" + h.quicAddr,
			DeviceID: h.rt.DeviceID(), Ed25519Public: h.rt.Identity().Ed25519Public,
			GroupID: h.rt.GroupID(), Epoch: h.rt.Epoch(),
		},
		ApplyText: func(ctx context.Context, text string) error {
			applied <- text
			return nil
		},
		Logger:   slog.New(slog.NewTextHandler(io.Discard, nil)),
		RetryMin: 10 * time.Millisecond, RetryMax: 50 * time.Millisecond,
	}
	for _, tweak := range tweaks {
		if tweak != nil {
			tweak(&opts)
		}
	}
	svc, err := New(ctx, opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = svc.Close()
		_ = keyStore.Close()
		_ = ls.Close()
	})
	return &device{id: id, ls: ls, svc: svc, keys: keys, applied: applied, chunks: chunks, downloads: downloads, keyStore: keyStore}
}

func startService(t *testing.T, svc *Service) func() {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- svc.Run(ctx) }()
	var once sync.Once
	return func() {
		once.Do(func() {
			cancel()
			select {
			case err := <-done:
				if err != nil {
					t.Errorf("Run returned error after cancellation: %v", err)
				}
			case <-time.After(5 * time.Second):
				t.Error("Run did not stop after cancellation")
			}
		})
	}
}

func waitConnected(t *testing.T, svc *Service) {
	t.Helper()
	waitFor(t, func() bool { return svc.Status().Connected }, "service to connect")
}

func waitApplied(t *testing.T, ch <-chan string, want string) {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case got := <-ch:
			if got == want {
				return
			}
		case <-deadline:
			t.Fatalf("timed out waiting for applied text %q", want)
		}
	}
}

func waitFor(t *testing.T, cond func() bool, what string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestServiceSyncsTextBothDirections(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x5a}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	ev, err := a.svc.PublishText(context.Background(), "hello from A")
	if err != nil {
		t.Fatal(err)
	}
	waitApplied(t, b.applied, "hello from A")
	list, err := b.ls.List(context.Background(), localstore.HistoryQuery{})
	if err != nil || len(list) != 1 || list[0].Origin != hex.EncodeToString(aID.DeviceID) {
		t.Fatalf("B history after remote text = %+v, %v", list, err)
	}
	_ = ev
	waitFor(t, func() bool {
		items, err := a.ls.PendingOutbox(context.Background(), time.Now().UnixMilli(), 10)
		return err == nil && len(items) == 0
	}, "A outbox to be acknowledged")

	if _, err := b.svc.PublishText(context.Background(), "hello from B"); err != nil {
		t.Fatal(err)
	}
	waitApplied(t, a.applied, "hello from B")
}

func TestServiceQueuesWhileRecipientOffline(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x33}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	if _, err := a.svc.PublishText(context.Background(), "while B was offline"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		items, err := a.ls.PendingOutbox(context.Background(), time.Now().UnixMilli(), 10)
		return err == nil && len(items) == 0
	}, "offline envelope to be accepted by hub")
	if list, _ := b.ls.List(context.Background(), localstore.HistoryQuery{}); len(list) != 0 {
		t.Fatalf("offline B already has events: %+v", list)
	}
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitApplied(t, b.applied, "while B was offline")
}

func TestServiceFlushesOutboxQueuedBeforeConnect(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x44}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)

	// A is not connected yet. PublishText must still persist the local event
	// and outbox row without needing the network.
	if _, err := a.svc.PublishText(context.Background(), "queued before connect"); err != nil {
		t.Fatal(err)
	}
	items, err := a.ls.PendingOutbox(context.Background(), time.Now().UnixMilli(), 10)
	if err != nil || len(items) != 1 {
		t.Fatalf("outbox before connect = %d, %v", len(items), err)
	}
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	waitApplied(t, b.applied, "queued before connect")
	waitFor(t, func() bool {
		items, err := a.ls.PendingOutbox(context.Background(), time.Now().UnixMilli(), 10)
		return err == nil && len(items) == 0
	}, "outbox flush to complete after connect")
}

func TestDevListPopulatesNewPeerRows(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x71}, 32)
	// A starts with no local peer rows. The initial DevList must teach it B's
	// public keys so it can verify future envelopes from B.
	a := newDevice(t, h, aID, nil, key)
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		p, err := a.ls.GetPeer(context.Background(), bID.DeviceID)
		return err == nil && p.State == localstore.PeerActive &&
			bytes.Equal(p.IDPub, bID.Ed25519Public) && bytes.Equal(p.XPub, bID.X25519Public)
	}, "DevList to populate the new member peer")
}

func TestServiceAnnouncesDeviceProfileOnConnectAndRename(t *testing.T) {
	h := newTestHub(t)
	aID := newIdentity(t)
	addHubMember(t, h, aID, "Paired device")
	key := bytes.Repeat([]byte{0x72}, 32)
	a := newDevice(t, h, aID, nil, key, func(opts *Options) {
		opts.DeviceName = "书房电脑"
		opts.Platform = uint8(protocol.PlatformMacOS)
		opts.Capabilities = 0x1b
	})
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		m, err := h.st.GetMember(context.Background(), aID.DeviceID)
		return err == nil && m.Name == "书房电脑" &&
			m.Platform == uint8(protocol.PlatformMacOS) && m.Capabilities == 0x1b
	}, "hub member to receive the announced device profile")

	if err := a.svc.SetDeviceName("新的书房电脑"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		m, err := h.st.GetMember(context.Background(), aID.DeviceID)
		return err == nil && m.Name == "新的书房电脑"
	}, "hub member to receive the renamed device profile")

	if err := a.svc.SetDeviceName("  "); err == nil {
		t.Fatal("SetDeviceName accepted an empty name")
	}
}

func TestDevListTracksPeerOnlineAndOffline(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x73}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)
	bKey := string(bID.DeviceID)
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		online, ok := a.svc.OnlineDevices()[bKey]
		return ok && !online
	}, "initial DevList to mark the disconnected peer offline")

	stopB := startService(t, b.svc)
	waitConnected(t, b.svc)
	waitFor(t, func() bool { return a.svc.OnlineDevices()[bKey] }, "A to see B come online")
	stopB()
	waitFor(t, func() bool {
		online, ok := a.svc.OnlineDevices()[bKey]
		return ok && !online
	}, "A to see B go offline")
}

func TestServiceUsesQUICAndFallsBackToWSS(t *testing.T) {
	h := newTestHub(t)
	aID := newIdentity(t)
	addHubMember(t, h, aID, "QUIC device")
	key := bytes.Repeat([]byte{0x31}, 32)
	a := newDevice(t, h, aID, nil, key)
	stopA := startService(t, a.svc)
	waitConnected(t, a.svc)
	if st := a.svc.Status(); st.Transport != "quic" {
		t.Fatalf("transport = %q, want quic", st.Transport)
	}
	stopA()

	// Use an unreachable QUIC endpoint but the valid WSS URL. The service must
	// fall back and report the actual transport rather than claiming QUIC.
	b := newDevice(t, h, aID, nil, key)
	b.svc.hub.QUICURL = "quic://127.0.0.1:1"
	stopB := startService(t, b.svc)
	defer stopB()
	waitFor(t, func() bool {
		st := b.svc.Status()
		return st.Connected && st.Transport == "wss"
	}, "service to fall back to WSS")
}

func TestServiceReportsConnectionEvents(t *testing.T) {
	h := newTestHub(t)
	aID := newIdentity(t)
	addHubMember(t, h, aID, "diagnostic device")
	key := bytes.Repeat([]byte{0x32}, 32)
	events := make(chan ConnectionEvent, 16)
	a := newDevice(t, h, aID, nil, key, func(o *Options) {
		o.OnConnectionChanged = func(ev ConnectionEvent) { events <- ev }
	})
	stopA := startService(t, a.svc)
	defer stopA()

	select {
	case ev := <-events:
		if !ev.Connected || ev.Transport != "quic" || ev.Error != "" {
			t.Fatalf("initial connection event = %+v, want connected over quic", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for connected event")
	}

	// A second device with no reachable endpoint must report the raw dial
	// failure so the desktop can persist it for diagnostics.
	b := newDevice(t, h, aID, nil, key, func(o *Options) {
		o.OnConnectionChanged = func(ev ConnectionEvent) { events <- ev }
		o.RetryMin = 10 * time.Millisecond
		o.RetryMax = 20 * time.Millisecond
	})
	b.svc.hub.QUICURL = "quic://127.0.0.1:1"
	b.svc.hub.URL = "ws://127.0.0.1:1/ws/v1"
	stopB := startService(t, b.svc)
	defer stopB()
	select {
	case ev := <-events:
		if ev.Connected || ev.Error == "" {
			t.Fatalf("failed connection event = %+v, want a non-empty error", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for connection failure event")
	}
}

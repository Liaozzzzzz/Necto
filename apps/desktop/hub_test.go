//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/hub"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
	"github.com/liaozzzzzz/necto/core/service"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/liaozzzzzz/necto/core/wss"
)

type desktopPairFixture struct {
	root      string
	wsURL     string
	rt        *hub.Runtime
	st        *store.Store
	trusted   *service.Service
	trustedID *identity.Identity
	trustedDB *localstore.Store
	http      *httptest.Server
	inviteURI string
	cleanup   func()
}

func waitDesktopMemberName(t *testing.T, st *store.Store, deviceID []byte, want string, platform uint8) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		member, err := st.GetMember(context.Background(), deviceID)
		if err == nil && member.Name == want && member.Platform == platform {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	member, err := st.GetMember(context.Background(), deviceID)
	t.Fatalf("hub member = %+v, %v; want name %q platform %d", member, err, want, platform)
}

func newDesktopPairFixture(t *testing.T) *desktopPairFixture {
	t.Helper()
	ctx := context.Background()
	f := &desktopPairFixture{root: t.TempDir()}
	var err error
	f.st, err = store.Open(ctx, filepath.Join(f.root, "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	ks, err := keystore.Open(ctx, filepath.Join(f.root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(f.root, "master.key")})
	if err != nil {
		_ = f.st.Close()
		t.Fatal(err)
	}
	f.rt, err = hub.Open(ctx, hub.Options{Store: f.st, KeyStore: ks})
	if err != nil {
		_ = ks.Close()
		_ = f.st.Close()
		t.Fatal(err)
	}
	handler, err := wss.New(wss.Config{
		Runtime: f.rt, AllowPairing: true,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		_ = f.rt.Close()
		_ = ks.Close()
		_ = f.st.Close()
		t.Fatal(err)
	}
	httpServer := httptest.NewServer(handler)
	f.wsURL = "ws" + strings.TrimPrefix(httpServer.URL, "http") + "/ws/v1"

	trustedID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	groupKey := bytes.Repeat([]byte{0x5c}, 32)
	if err := f.st.CreateMember(ctx, store.Member{
		DeviceID: trustedID.DeviceID, GroupID: f.rt.GroupID(), Name: "Trusted laptop",
		Platform: 1, IDPub: trustedID.Ed25519Public, XPub: trustedID.X25519Public,
		Capabilities: wss.DefaultCapabilities, JoinedAtMs: time.Now().UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	trustedStore, err := localstore.Open(ctx, filepath.Join(t.TempDir(), "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	trusted, err := service.New(ctx, service.Options{
		Store: trustedStore, Identity: trustedID, Keys: service.MapKeyRing{1: groupKey},
		Hub: service.HubConfig{
			URL: f.wsURL, DeviceID: f.rt.DeviceID(), Ed25519Public: f.rt.Identity().Ed25519Public,
			GroupID: f.rt.GroupID(), Epoch: 1,
		},
		Logger:   slog.New(slog.NewTextHandler(io.Discard, nil)),
		RetryMin: 10 * time.Millisecond, RetryMax: 20 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	runCtx, cancel := context.WithCancel(ctx)
	runDone := make(chan error, 1)
	go func() { runDone <- trusted.Run(runCtx) }()
	deadline := time.Now().Add(5 * time.Second)
	for !trusted.Status().Connected && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !trusted.Status().Connected {
		cancel()
		<-runDone
		t.Fatalf("trusted service did not connect: %+v", trusted.Status())
	}
	view, err := trusted.CreateInvitation(ctx, service.InvitationOptions{TTL: 2 * time.Minute})
	if err != nil {
		cancel()
		<-runDone
		t.Fatal(err)
	}
	f.trusted = trusted
	f.trustedID = trustedID
	f.trustedDB = trustedStore
	f.http = httpServer
	f.inviteURI = view.URI
	f.cleanup = func() {
		cancel()
		select {
		case <-runDone:
		case <-time.After(2 * time.Second):
		}
		_ = trusted.Close()
		_ = trustedStore.Close()
		httpServer.Close()
		_ = f.rt.Close()
		_ = f.st.Close()
	}
	t.Cleanup(f.cleanup)
	return f
}

func TestDesktopJoinsHubOverLANWhileServerIsOffline(t *testing.T) {
	f := newDesktopPairFixture(t)
	// The invited server is unreachable; only the inviter's LAN advertisement
	// (and the address already cached by background discovery) is available.
	f.http.Close()
	peerLookup := func(deviceID []byte) (ed25519.PublicKey, error) {
		if bytes.Equal(deviceID, f.trustedID.DeviceID) {
			return ed25519.PublicKey(append([]byte(nil), f.trustedID.Ed25519Public...)), nil
		}
		peer, err := f.trustedDB.GetPeer(context.Background(), deviceID)
		if err != nil || peer.State != localstore.PeerActive {
			return nil, handshake.ErrUnknownPeer
		}
		return ed25519.PublicKey(append([]byte(nil), peer.IDPub...)), nil
	}
	server, addr, err := quictransport.ListenPeer(quictransport.PeerServerConfig{
		ListenAddr: "127.0.0.1:0", Identity: f.trustedID,
		Capabilities: f.trusted.Capabilities(), GroupID: f.rt.GroupID(), KeyEpoch: 1,
		AllowPairing: true, PeerLookup: peerLookup, HandshakeTimeout: 2 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
	acceptCtx, cancelAccept := context.WithCancel(context.Background())
	t.Cleanup(func() {
		cancelAccept()
		_ = server.Close()
	})
	go func() {
		for {
			client, err := server.Accept(acceptCtx)
			if err != nil {
				return
			}
			if client.Result().NeedsPairing {
				go f.trusted.ServeLANPairing(acceptCtx, client)
			} else {
				go f.trusted.ServeLANPeer(acceptCtx, client)
			}
		}
	}()

	env := newAppTestEnv(t)
	env.app.setLanAddresses(map[string]string{hexID(f.trustedID.DeviceID): addr})
	view, err := env.app.JoinHub(f.inviteURI)
	if err != nil {
		t.Fatalf("LAN JoinHub while server offline: %v", err)
	}
	if view.DeviceID == "" || len(view.SAS) != 6 {
		t.Fatalf("LAN JoinHub view = %+v", view)
	}
	status, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if !status.Paired || status.Online {
		t.Fatalf("LAN-paired desktop status = %+v", status)
	}

	// A capture must still reach the paired peer over LAN and stay queued for
	// the server, which is how the new device bridges until the server returns.
	env.clip.copyText("synced over LAN while the server is offline")
	result, err := env.app.CaptureCurrentClipboard()
	if err != nil || !result.Captured {
		t.Fatalf("local capture after LAN pairing = %+v, %v", result, err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		events, err := f.trustedDB.List(context.Background(), localstore.HistoryQuery{Limit: 10})
		if err == nil {
			for _, event := range events {
				if strings.Contains(event.Preview, "synced over LAN") {
					return
				}
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("LAN peer did not receive the clipboard event while the server was offline")
}

func TestDesktopJoinsHubAndStartSyncWithoutRestart(t *testing.T) {
	f := newDesktopPairFixture(t)
	env := newAppTestEnv(t)
	localStatus, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if !localStatus.LocalReady || localStatus.ServerAccessState != "none" {
		t.Fatalf("fresh desktop local/server readiness = %+v", localStatus)
	}
	view, err := env.app.JoinHub(f.inviteURI)
	if err != nil {
		t.Fatalf("JoinHub: %v", err)
	}
	if view.DeviceID == "" || view.HubURL != f.wsURL || len(view.SAS) != 6 {
		t.Fatalf("JoinHub view = %+v", view)
	}
	deadline := time.Now().Add(6 * time.Second)
	for time.Now().Before(deadline) {
		status, err := env.app.GetStatus()
		if err == nil && status.Paired && status.Online {
			devices, err := env.app.GetDevices()
			if err != nil {
				t.Fatal(err)
			}
			foundOnline := false
			sawServerAccess, sawConnectedServerRoute := false, false
			for _, d := range devices {
				if !d.Local && d.Online {
					foundOnline = true
					for _, access := range d.Accesses {
						if access.Kind == "server" && access.State == "active" {
							sawServerAccess = true
						}
					}
					for _, route := range d.Routes {
						if route.Transport == "server" && route.State == "connected" {
							sawConnectedServerRoute = true
						}
					}
				}
			}
			// Connected flips before the first DevList is applied. Wait for
			// the authenticated peer presence instead of racing that update.
			if foundOnline {
				if status.LocalReady != true || status.ServerAccessState != "online" {
					t.Fatalf("connected server access status = %+v", status)
				}
				if !sawServerAccess || !sawConnectedServerRoute {
					t.Fatalf("device read model did not expose server access and route: %+v", devices)
				}
				rawID, err := hex.DecodeString(view.DeviceID)
				if err != nil {
					t.Fatal(err)
				}
				// The joining desktop must announce its configured name and OS,
				// not stay at MemberAdmit's placeholder row.
				waitDesktopMemberName(t, f.st, rawID, status.DeviceName, localPlatform())
				settings, err := env.app.GetSettings()
				if err != nil {
					t.Fatal(err)
				}
				if _, err := env.app.UpdateSettings(SettingsUpdate{
					DeviceName: "新的书房电脑", ClipboardEnabled: settings.ClipboardEnabled,
					PollIntervalMs: settings.PollIntervalMs, AutostartEnabled: settings.AutostartEnabled,
				}); err != nil {
					t.Fatalf("UpdateSettings: %v", err)
				}
				waitDesktopMemberName(t, f.st, rawID, "新的书房电脑", localPlatform())
				return
			}
		}
		time.Sleep(25 * time.Millisecond)
	}
	status, _ := env.app.GetStatus()
	t.Fatalf("desktop did not become paired+online after JoinHub: %+v", status)
}

func TestFreshDesktopUsesDerivedDeviceID(t *testing.T) {
	env := newAppTestEnv(t)
	status, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	ks, err := keystore.Open(context.Background(), filepath.Join(env.root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(env.root, "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	id, err := ks.LoadIdentity(context.Background())
	if err != nil {
		_ = ks.Close()
		t.Fatal(err)
	}
	got := status.DeviceID
	_ = ks.Close()
	want := fmt.Sprintf("%x", id.DeviceID)
	id.Wipe()
	if got != want {
		t.Fatalf("fresh desktop device_id = %s, want derived %s", got, want)
	}
	devices, err := env.app.GetDevices()
	if err != nil || len(devices) != 1 || !devices[0].Local || devices[0].DeviceID != want {
		t.Fatalf("fresh desktop devices = %+v, %v", devices, err)
	}
	if _, err := env.app.SendFiles([]string{"anything"}); err == nil {
		t.Fatal("SendFiles accepted an unpaired desktop")
	}
}

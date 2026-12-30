//go:build windows || darwin

package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"crypto/ed25519"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/platform"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

func TestCreateLocalGroupCreatesUsableLANInvitation(t *testing.T) {
	root := t.TempDir()
	t.Setenv("NECTO_ROOT", root)
	t.Setenv("NECTO_CONFIG", "")
	oldClipboard, oldEnabled, oldSet, oldSupported := clipboardBackendFn, autostartEnabledFn, setAutostartFn, autostartSupportedFn
	clipboardBackendFn = func() platform.ClipboardBackend { return &fakeClipboard{} }
	autostartEnabledFn = func() (bool, error) { return false, nil }
	setAutostartFn = func(bool) error { return nil }
	autostartSupportedFn = func() bool { return true }
	t.Cleanup(func() {
		clipboardBackendFn, autostartEnabledFn, setAutostartFn, autostartSupportedFn = oldClipboard, oldEnabled, oldSet, oldSupported
	})
	app, err := NewDesktopApp(filepath.Join(root, "necto.toml"), false)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = app.close() }()
	status, err := app.CreateLocalGroup()
	if err != nil {
		t.Fatal(err)
	}
	// Merely creating an invitation target is not a pairing. The status must
	// stay unpaired and must not start sync until the second device confirms
	// PairConfirm. Local clipboard capture is part of the local application and
	// is independent of whether any access group exists.
	if status.Paired || status.Online || status.SyncAvailable {
		t.Fatalf("pending local group made the device look paired: %+v", status)
	}
	if !status.ClipboardWatching {
		t.Fatalf("local clipboard capture stopped for a pending local group: %+v", status)
	}
	if status.LocalOnly {
		t.Fatalf("pending local group reported local-only mode: %+v", status)
	}
	if _, err := app.CreatePairingInvitation(); err == nil {
		t.Fatal("a local-only device must not generate a copyable shared-group pairing code")
	}
	inv, err := app.createLocalPairingInvitation(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	// A local-group invitation is delivered internally over the LAN pairing
	// session; pasting it into the shared-group pairing-code entry is rejected.
	if _, err := app.JoinHub(inv.URI); err == nil || !strings.Contains(err.Error(), "局域网配对请使用“附近设备”") {
		t.Fatalf("JoinHub accepted a local-group invitation: %v", err)
	}
	parsed, err := pairing.ParseURI(inv.URI)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.HubURL != "" || len(parsed.HubDeviceID) != 0 || len(parsed.HubEd25519Public) != 0 {
		t.Fatalf("local invitation must not carry server coordinates: %+v", parsed)
	}
	g, err := app.store.GetGroup(context.Background(), parsed.GroupID)
	if err != nil || g.Kind != localstore.GroupLocalPair || g.State != localstore.GroupPending {
		t.Fatalf("local group = %+v, err=%v", g, err)
	}

	// Even a routing row in an invitation-only group must not enter the
	// device list before the group becomes effective.
	peer, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := app.store.UpsertMember(context.Background(), localstore.Peer{
		DeviceID: peer.DeviceID, GroupID: parsed.GroupID, Name: "Pending peer", Platform: 2,
		IDPub: peer.Ed25519Public, XPub: peer.X25519Public, JoinedAtMs: 2,
	}); err != nil {
		t.Fatal(err)
	}
	devices, err := app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	for _, device := range devices {
		if device.DeviceID == hex.EncodeToString(peer.DeviceID) {
			t.Fatalf("pending local group peer leaked into device list: %+v", device)
		}
	}
	if err := app.store.SetGroupState(context.Background(), parsed.GroupID, localstore.GroupActive); err != nil {
		t.Fatal(err)
	}
	devices, err = app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, device := range devices {
		if device.DeviceID == hex.EncodeToString(peer.DeviceID) {
			found = true
		}
	}
	if !found {
		t.Fatalf("active local group peer missing from device list: %+v", devices)
	}
	// Promotion is what makes the device paired and restores clipboard work.
	status, err = app.GetStatus()
	if err != nil || !status.Paired || !status.SyncAvailable {
		t.Fatalf("promoted local group status = %+v, %v", status, err)
	}
	app.startActiveGroupRuntime(context.Background())
	status, err = app.GetStatus()
	if err != nil || !status.ClipboardWatching {
		t.Fatalf("promoted local group did not start capture: %+v, %v", status, err)
	}
}

func TestCreateLocalPairingInvitationWorksWithoutServer(t *testing.T) {
	env := newAppTestEnv(t)
	invitation, err := env.app.CreateLocalPairingInvitation()
	if err != nil {
		t.Fatalf("CreateLocalPairingInvitation: %v", err)
	}
	parsed, err := pairing.ParseURI(invitation.URI)
	if err != nil {
		t.Fatalf("parse local invitation: %v", err)
	}
	if !parsed.IsLocalGroupInvite() || parsed.HubURL != "" ||
		len(parsed.HubDeviceID) != 0 || len(parsed.HubEd25519Public) != 0 {
		t.Fatalf("local invitation exposed server coordinates: %+v", parsed)
	}
	if !strings.HasPrefix(invitation.QRDataURL, "data:image/png;base64,") {
		t.Fatalf("local invitation did not include a QR image: %q", invitation.QRDataURL)
	}
	if invitation.ExpiresAtMs <= time.Now().UnixMilli() {
		t.Fatalf("local invitation expiry = %d, want in the future", invitation.ExpiresAtMs)
	}
}

func TestRevokeFromLocalGroupRemovesDeviceFromLocalStore(t *testing.T) {
	env := newAppTestEnv(t)
	if _, err := env.app.CreateLocalGroup(); err != nil {
		t.Fatal(err)
	}
	peer, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	groups, err := env.app.store.ListGroups(context.Background(), true)
	if err != nil || len(groups) != 1 {
		t.Fatalf("local groups = %+v, err=%v", groups, err)
	}
	if err := env.app.store.UpsertMember(context.Background(), localstore.Peer{
		DeviceID: peer.DeviceID, GroupID: groups[0].GroupID, Name: "Phone", Platform: 3,
		IDPub: peer.Ed25519Public, XPub: peer.X25519Public, Capabilities: 1, JoinedAtMs: 1,
	}); err != nil {
		t.Fatal(err)
	}
	if err := env.app.store.SetGroupState(context.Background(), groups[0].GroupID, localstore.GroupActive); err != nil {
		t.Fatal(err)
	}
	if rt := env.app.syncRT.Load(); rt != nil && rt.service != nil {
		if err := rt.service.RefreshGroups(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := env.app.RevokeDevice(hex.EncodeToString(peer.DeviceID)); err != nil {
		t.Fatalf("RevokeDevice: %v", err)
	}
	devices, err := env.app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	for _, device := range devices {
		if device.DeviceID == hex.EncodeToString(peer.DeviceID) {
			t.Fatalf("revoked device still in GetDevices: %+v", device)
		}
	}
}

func TestLocalGroupPresenceProbeMarksPeerOnline(t *testing.T) {
	env := newAppTestEnv(t)
	ctx := context.Background()
	if _, err := env.app.CreateLocalGroup(); err != nil {
		t.Fatal(err)
	}
	groups, err := env.app.store.ListGroups(ctx, true)
	if err != nil || len(groups) != 1 {
		t.Fatalf("local groups = %+v, %v", groups, err)
	}
	peer, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.app.store.UpsertMember(ctx, localstore.Peer{
		DeviceID: peer.DeviceID, GroupID: groups[0].GroupID, Name: "Phone", Platform: 3,
		IDPub: peer.Ed25519Public, XPub: peer.X25519Public, JoinedAtMs: 2,
	}); err != nil {
		t.Fatal(err)
	}
	if err := env.app.store.SetGroupState(ctx, groups[0].GroupID, localstore.GroupActive); err != nil {
		t.Fatal(err)
	}
	if rt := env.app.syncRT.Load(); rt != nil && rt.service != nil {
		if err := rt.service.RefreshGroups(ctx); err != nil {
			t.Fatal(err)
		}
	}
	peerHex := hex.EncodeToString(peer.DeviceID)
	env.app.setLanAddresses(map[string]string{peerHex: "192.0.2.55:4433"})
	oldDial := lanAcquireSession
	defer func() { lanAcquireSession = oldDial }()
	probed := 0
	lanAcquireSession = func(_ *DesktopApp, gotCtx context.Context, gotRT *desktopSync,
		gotPeer localstore.Peer, address string, _ bool) (*lanPeerSession, error) {
		if _, ok := gotCtx.Deadline(); !ok {
			t.Fatal("presence probe has no deadline")
		}
		if gotPeer.DeviceID == nil || len(gotPeer.DeviceID) != 16 || address != "192.0.2.55:4433" {
			t.Fatalf("presence probe args = peer=%x address=%q", gotPeer.DeviceID, address)
		}
		probed++
		return nil, nil
	}

	env.app.ensureLocalGroupSessions(ctx)
	if probed != 1 {
		t.Fatalf("presence probe called %d times, want 1", probed)
	}
	if !env.app.lanPresenceFresh(peerHex, env.app.now().UnixMilli()) {
		t.Fatal("successful presence probe did not refresh the peer")
	}
	devices, err := env.app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, device := range devices {
		if device.DeviceID == peerHex {
			found = true
			if !device.Online {
				t.Fatalf("recent LAN presence probe did not mark peer online: %+v", device)
			}
			if len(device.Accesses) != 1 || device.Accesses[0].Kind != "local" || device.Accesses[0].State != "active" {
				t.Fatalf("local access read model = %+v", device.Accesses)
			}
			if len(device.Routes) != 1 || device.Routes[0].Transport != "lan" || device.Routes[0].State != "connected" {
				t.Fatalf("local route read model = %+v", device.Routes)
			}
		}
	}
	if !found {
		t.Fatalf("peer missing from devices: %+v", devices)
	}
	if err := env.app.UnpairLocalDevice(peerHex); err != nil {
		t.Fatalf("unpair last local access: %v", err)
	}
	if env.app.syncRT.Load() != nil {
		t.Fatal("last local access left an empty sync runtime behind")
	}
	status, err := env.app.GetStatus()
	if err != nil || status.Paired || !status.ClipboardWatching {
		t.Fatalf("after unpairing the last local access status = %+v, %v", status, err)
	}
}

// The peer removed this pairing and its encrypted leave notice was lost. Its
// listener now answers the pinned probe handshake in needs-pairing mode, which
// is durable evidence: the desktop must drop its own local group too instead
// of showing a pairing that only exists on this side.
func TestLocalGroupPresenceProbeDissolvesGroupAfterPeerRemoval(t *testing.T) {
	env := newAppTestEnv(t)
	ctx := context.Background()
	if _, err := env.app.CreateLocalGroup(); err != nil {
		t.Fatal(err)
	}
	groups, err := env.app.store.ListGroups(ctx, true)
	if err != nil || len(groups) != 1 {
		t.Fatalf("local groups = %+v, %v", groups, err)
	}
	peer, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.app.store.UpsertMember(ctx, localstore.Peer{
		DeviceID: peer.DeviceID, GroupID: groups[0].GroupID, Name: "Phone", Platform: 3,
		IDPub: peer.Ed25519Public, XPub: peer.X25519Public, JoinedAtMs: 2,
	}); err != nil {
		t.Fatal(err)
	}
	if err := env.app.store.SetGroupState(ctx, groups[0].GroupID, localstore.GroupActive); err != nil {
		t.Fatal(err)
	}
	if rt := env.app.syncRT.Load(); rt != nil && rt.service != nil {
		if err := rt.service.RefreshGroups(ctx); err != nil {
			t.Fatal(err)
		}
	}
	peerHex := hex.EncodeToString(peer.DeviceID)
	env.app.setLanAddresses(map[string]string{peerHex: "192.0.2.66:4433"})
	oldDial := lanAcquireSession
	defer func() { lanAcquireSession = oldDial }()
	lanAcquireSession = func(*DesktopApp, context.Context, *desktopSync, localstore.Peer, string, bool) (*lanPeerSession, error) {
		return nil, errLanPeerDissolved
	}

	env.app.ensureLocalGroupSessions(ctx)

	if _, err := env.app.store.GetGroup(ctx, groups[0].GroupID); err == nil {
		t.Fatal("local group survived a dissolved-pair probe")
	}
	devices, err := env.app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	for _, device := range devices {
		if device.DeviceID == peerHex {
			t.Fatalf("dissolved peer still listed: %+v", device)
		}
	}
}

// A reconnecting session advertises the identity key, so a listener that
// dropped this device answers needs_pairing instead of killing the handshake;
// the manager reports that as errLanPeerDissolved.
func TestLanSessionReportsDissolvedPairing(t *testing.T) {
	env := newAppTestEnv(t)
	serverID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	clientID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	server, addr, err := quictransport.ListenPeer(quictransport.PeerServerConfig{
		ListenAddr: "127.0.0.1:0", Identity: serverID,
		Capabilities: 0x1b, GroupID: nil, KeyEpoch: 0,
		AllowPairing: true, HandshakeTimeout: 2 * time.Second,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			return nil, handshake.ErrUnknownPeer
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	acceptCtx, cancelAccept := context.WithCancel(context.Background())
	defer cancelAccept()
	go func() {
		for {
			client, err := server.Accept(acceptCtx)
			if err != nil {
				return
			}
			_ = client.Close()
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	rt := &desktopSync{identity: clientID}
	env.app.syncRT.Store(rt)
	_, err = env.app.lanSessionMgr().acquire(ctx, rt, localstore.Peer{
		DeviceID: serverID.DeviceID, IDPub: serverID.Ed25519Public,
	}, addr, true)
	if !errors.Is(err, errLanPeerDissolved) {
		t.Fatalf("LAN session error = %v, want errLanPeerDissolved", err)
	}
}

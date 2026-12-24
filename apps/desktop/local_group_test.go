//go:build windows || darwin

package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"path/filepath"
	"strings"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/platform"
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
	if !status.Paired || status.Online || !status.SyncAvailable {
		t.Fatalf("local group status = %+v", status)
	}
	if !strings.HasPrefix(status.SyncNote, "这是仅局域网设备组") {
		t.Fatalf("local group note = %q", status.SyncNote)
	}
	inv, err := app.CreatePairingInvitation()
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := pairing.ParseURI(inv.URI)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.HubURL == "" || len(parsed.HubDeviceID) != 16 || len(parsed.HubEd25519Public) != 32 {
		t.Fatalf("local invitation is missing the LAN hub binding hints: %+v", parsed)
	}
	binding, ok, err := app.store.GetHubBinding(context.Background())
	if err != nil || !ok || !isLocalGroupBinding(binding) {
		t.Fatalf("local group binding = %+v, ok=%v, err=%v", binding, ok, err)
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
	binding, ok, err := env.app.store.GetHubBinding(context.Background())
	if err != nil || !ok {
		t.Fatalf("local binding = %+v, ok=%v, err=%v", binding, ok, err)
	}
	if err := env.app.store.UpsertPeer(context.Background(), localstore.Peer{
		DeviceID: peer.DeviceID, GroupID: binding.GroupID, Name: "Phone", Platform: 3,
		IDPub: peer.Ed25519Public, XPub: peer.X25519Public, Capabilities: 1, JoinedAtMs: 1,
	}); err != nil {
		t.Fatal(err)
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

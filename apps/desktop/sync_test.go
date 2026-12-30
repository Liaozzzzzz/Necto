//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/platform"
)

func TestDesktopUsesBoundIdentityAndEnqueuesCapturedText(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	t.Setenv("NECTO_ROOT", root)
	t.Setenv("NECTO_CONFIG", "")

	ks, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	deviceID, created, err := ks.LoadOrCreateIdentity(ctx, rand.Reader)
	if err != nil || !created {
		t.Fatalf("create device identity: created=%v err=%v", created, err)
	}
	groupID := bytes.Repeat([]byte{0x21}, 16)
	groupKey := bytes.Repeat([]byte{0x42}, 32)
	if err := ks.StoreGroupKeys(ctx, groupID, []keygrant.KeyEntry{{Epoch: 1, Key: groupKey}}); err != nil {
		t.Fatal(err)
	}
	hubID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	binding := localstore.HubBinding{
		URL: "ws://127.0.0.1:1/ws/v1", DeviceID: hubID.DeviceID,
		IDPub: hubID.Ed25519Public, GroupID: groupID,
	}
	if err := ks.Close(); err != nil {
		t.Fatal(err)
	}
	ls, err := localstore.Open(ctx, filepath.Join(root, "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := ls.SaveSharedGroup(ctx, binding.AsGroup()); err != nil {
		t.Fatal(err)
	}
	if err := ls.Close(); err != nil {
		t.Fatal(err)
	}

	clip := &fakeClipboard{text: "baseline", revision: 1}
	oldClipboard, oldEnabled, oldSet, oldSupported := clipboardBackendFn, autostartEnabledFn, setAutostartFn, autostartSupportedFn
	clipboardBackendFn = func() platform.ClipboardBackend { return clip }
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
	rt := app.syncRT.Load()
	if rt == nil || rt.service == nil {
		t.Fatal("hub binding did not initialize the sync engine")
	}
	svc := rt.service
	status, err := app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if !status.Paired || !status.SyncAvailable || status.Online ||
		status.DeviceID != hex.EncodeToString(deviceID.DeviceID) ||
		status.HubURL != binding.URL || status.SyncNote == "" {
		t.Fatalf("bound desktop status = %+v", status)
	}
	app.startSync()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && svc.Status().LastError == "" {
		time.Sleep(10 * time.Millisecond)
	}
	if svc.Status().LastError == "" {
		t.Fatal("sync service did not report the refused connection")
	}
	failed, err := app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if failed.LastError != "" {
		t.Fatalf("sync transport error became a clipboard error: %q", failed.LastError)
	}
	if strings.Contains(failed.SyncNote, "wss:") || strings.Contains(failed.SyncNote, "127.0.0.1:1") ||
		strings.Contains(failed.SyncNote, "connection refused") {
		t.Fatalf("sync note exposed raw transport details: %q", failed.SyncNote)
	}
	if !strings.Contains(failed.SyncNote, "同一局域网") || !strings.Contains(failed.SyncNote, "自动重试") {
		t.Fatalf("sync note does not explain the fallback: %q", failed.SyncNote)
	}

	clip.copyText("captured while hub is offline")
	res, err := app.CaptureCurrentClipboard()
	if err != nil || !res.Captured || res.Event == nil {
		t.Fatalf("capture with sync service = %+v, %v", res, err)
	}
	// A group with no other active member has no recipients, so fan-out skips
	// it (design §8 step 2): the capture stays in local history only.
	pending, err := app.store.PendingOutbox(ctx, app.now().UnixMilli()+1, 10)
	if err != nil || len(pending) != 0 {
		t.Fatalf("capture with no recipients queued an envelope: pending=%+v err=%v", pending, err)
	}
	// Applying a remote text must advance the watcher baseline so the next poll
	// does not turn our own write into a local capture.
	if err := app.applyRemoteText(ctx, "remote text"); err != nil {
		t.Fatal(err)
	}
	before, _ := app.GetHistory(HistoryQuery{})
	if got, err := app.pollClipboard(false); err != nil || got.Captured {
		t.Fatalf("remote write looped back into capture: %+v, %v", got, err)
	}
	after, _ := app.GetHistory(HistoryQuery{})
	if len(after) != len(before) {
		t.Fatalf("history count changed after remote write: %d -> %d", len(before), len(after))
	}
}

func TestFriendlySyncConnectionErrorCoversTransportFailures(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{
			raw:  "wss: dial ws://192.168.31.65:8080/ws/v1: dial tcp 192.168.31.65:8080: connect: connection refused",
			want: "暂时无法连接服务器。请确认服务器已开机并正在运行 Necto 服务。",
		},
		{raw: "quic: timeout waiting for HelloAck", want: "连接服务器超时。"},
		{raw: "dial tcp: lookup necto.lan: no such host", want: "无法访问服务器。"},
		{raw: "handshake: unknown server", want: "无法验证服务器身份。"},
		{raw: "quic: stream reset", want: "暂时无法连接服务器。"},
	}
	for _, tc := range cases {
		got := friendlySyncConnectionError(tc.raw)
		if !strings.HasPrefix(got, tc.want) {
			t.Errorf("friendlySyncConnectionError(%q) = %q, want prefix %q", tc.raw, got, tc.want)
		}
		if strings.Contains(got, "wss:") || strings.Contains(got, "dial") || strings.Contains(got, "192.168") {
			t.Errorf("friendlySyncConnectionError(%q) leaked transport detail: %q", tc.raw, got)
		}
	}
}

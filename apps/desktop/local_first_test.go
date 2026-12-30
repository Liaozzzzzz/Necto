//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestLocalRuntimeCapturesWithoutAnyAccessGroup(t *testing.T) {
	env := newAppTestEnv(t)
	env.app.onStartup(nil)
	waitDesktopCondition(t, "local clipboard watcher to start", func() bool {
		return env.app.watchStop != nil
	})
	waitDesktopCondition(t, "clipboard baseline", func() bool {
		return env.clip.snapshotCount() > 0
	})
	if env.app.syncRT.Load() != nil {
		t.Fatal("a local-only desktop unexpectedly created a sync runtime")
	}

	env.clip.copyText("saved locally without access")
	waitDesktopCondition(t, "local text capture", func() bool {
		events, err := env.app.GetHistory(HistoryQuery{})
		return err == nil && len(events) == 1
	})
	textEvents, err := env.app.GetHistory(HistoryQuery{})
	if err != nil || len(textEvents) != 1 {
		t.Fatalf("local text capture history = %+v, %v", textEvents, err)
	}
	if textEvents[0].Preview != "saved locally without access" || textEvents[0].Local != true {
		t.Fatalf("local text event = %+v", textEvents[0])
	}

	// A payload larger than the inline protocol threshold used to require a
	// group key. It must still become local HTML history when no access exists.
	html := []byte("<p>" + strings.Repeat("local-first-", int(protocol.InlineThreshold)/12+32) + "</p>")
	env.clip.copyRich(protocol.KindHTML, html, "large local rich text")
	waitDesktopCondition(t, "large local rich capture", func() bool {
		events, err := env.app.GetHistory(HistoryQuery{})
		return err == nil && len(events) == 2
	})
	events, err := env.app.GetHistory(HistoryQuery{})
	if err != nil || len(events) != 2 {
		t.Fatalf("large local rich history = %+v, %v", events, err)
	}
	detail, err := env.app.GetEvent(events[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Kind != int(protocol.KindHTML) {
		t.Fatalf("large local rich kind = %d, want HTML", detail.Kind)
	}
	decoded, err := base64.StdEncoding.DecodeString(detail.ContentBase64)
	if err != nil || !bytes.Equal(decoded, html) {
		t.Fatalf("stored large local HTML mismatch: err=%v bytes=%d want=%d", err, len(decoded), len(html))
	}

	status, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if status.Paired || status.SyncAvailable || !status.ClipboardWatching {
		t.Fatalf("local-only status = %+v", status)
	}
}

func TestLocalFileListCaptureAndApplyWithoutAccessGroup(t *testing.T) {
	env := newAppTestEnv(t)
	env.app.onStartup(nil)
	dir := t.TempDir()
	first := filepath.Join(dir, "本地笔记.txt")
	second := filepath.Join(dir, "image.png")
	if err := os.WriteFile(first, []byte("local file-list content"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(second, []byte{0x89, 0x50, 0x4e, 0x47, 0x00, 0x01}, 0o600); err != nil {
		t.Fatal(err)
	}

	env.clip.copyFiles([]string{first, second})
	waitDesktopCondition(t, "local file-list capture", func() bool {
		events, err := env.app.GetHistory(HistoryQuery{})
		return err == nil && len(events) == 1
	})
	events, err := env.app.GetHistory(HistoryQuery{})
	if err != nil || len(events) != 1 {
		t.Fatalf("local file-list history = %+v, %v", events, err)
	}
	if events[0].Kind != int(protocol.KindFileList) {
		t.Fatalf("local file-list event kind = %d", events[0].Kind)
	}
	detail, err := env.app.GetEvent(events[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Files) != 2 || !detail.Files[0].Available || !detail.Files[1].Available {
		t.Fatalf("local file-list detail = %+v", detail.Files)
	}
	if detail.Files[0].Name != "本地笔记.txt" {
		t.Fatalf("local file-list first name = %q", detail.Files[0].Name)
	}

	if _, err := env.app.ApplyEvent(events[0].ID); err != nil {
		t.Fatalf("apply local file list: %v", err)
	}
	env.clip.mu.Lock()
	gotFiles := append([]string(nil), env.clip.files...)
	env.clip.mu.Unlock()
	if len(gotFiles) != 2 || gotFiles[0] != first || gotFiles[1] != second {
		t.Fatalf("clipboard file list after apply = %v", gotFiles)
	}

	// Local-only file lists must not create fake outgoing transfer rows.
	transfers, err := env.app.store.ListTransfers(context.Background(), false, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(transfers) != 0 {
		t.Fatalf("local-only file list created %d transfer rows", len(transfers))
	}
}

func TestGetDevicesMergesLocalAndServerAccessAndKeepsLANRoute(t *testing.T) {
	env := newAppTestEnv(t)
	ctx := context.Background()
	peer, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	nowMs := env.app.now().UnixMilli()
	sharedID := bytes.Repeat([]byte{0x71}, 16)
	localID := bytes.Repeat([]byte{0x72}, 16)
	for _, group := range []struct {
		id   []byte
		kind localstore.GroupKind
	}{
		{sharedID, localstore.GroupShared},
		{localID, localstore.GroupLocalPair},
	} {
		if err := env.app.store.UpsertGroup(ctx, localstore.Group{
			GroupID: group.id, Kind: group.kind, State: localstore.GroupActive, CreatedAtMs: 1,
		}); err != nil {
			t.Fatal(err)
		}
		if err := env.app.store.UpsertMember(ctx, localstore.Peer{
			DeviceID: peer.DeviceID, GroupID: group.id, Name: "双接入设备", Platform: 3,
			IDPub: peer.Ed25519Public, XPub: peer.X25519Public, JoinedAtMs: 2,
		}); err != nil {
			t.Fatal(err)
		}
	}
	peerHex := hex.EncodeToString(peer.DeviceID)
	env.app.setLanAddresses(map[string]string{peerHex: "192.0.2.55:4433"})
	env.app.markLanSuccess(peerHex, nowMs)

	devices, err := env.app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	var found *desktopDevice
	for i := range devices {
		if devices[i].DeviceID == peerHex {
			found = &devices[i]
			break
		}
	}
	if found == nil {
		t.Fatalf("dual-access peer missing: %+v", devices)
	}
	if !found.Online {
		t.Fatalf("authenticated/probed LAN route did not make the peer reachable: %+v", found)
	}
	kinds := map[string]int{}
	for _, access := range found.Accesses {
		kinds[access.Kind]++
	}
	if kinds["local"] != 1 || kinds["server"] != 1 {
		t.Fatalf("merged accesses = %+v", found.Accesses)
	}
	connectedLAN := 0
	for _, route := range found.Routes {
		if route.Transport == "lan" && route.State == "connected" {
			connectedLAN++
		}
	}
	if connectedLAN != 2 {
		t.Fatalf("each access should keep its own connected LAN route: %+v", found.Routes)
	}
}

func TestMalformedServerAccessDoesNotBlockLocalStartup(t *testing.T) {
	env := newAppTestEnv(t)
	if err := env.app.close(); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	st, err := localstore.Open(ctx, filepath.Join(env.root, "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertGroup(ctx, localstore.Group{
		GroupID: bytes.Repeat([]byte{0x73}, 16), Kind: localstore.GroupShared,
		State: localstore.GroupActive, CreatedAtMs: 1,
	}); err != nil {
		_ = st.Close()
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	app, err := NewDesktopApp(env.configPath, false)
	if err != nil {
		t.Fatalf("malformed server access blocked local startup: %v", err)
	}
	t.Cleanup(func() { _ = app.close() })
	app.onStartup(nil)
	status, err := app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if !status.LocalReady || status.Paired || status.ServerAccessState != "offline" || !status.ClipboardWatching {
		t.Fatalf("local-first status with malformed server access = %+v", status)
	}
	if !strings.Contains(status.SyncNote, "本机使用不受影响") {
		t.Fatalf("server access error was not scoped: %q", status.SyncNote)
	}
}

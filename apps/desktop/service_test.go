//go:build windows || darwin

package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/platform"
	"github.com/liaozzzzzz/necto/core/protocol"
)

type fakeClipboard struct {
	mu         sync.Mutex
	text       string
	html       []byte
	rtf        []byte
	png        []byte
	files      []string
	revision   uint64
	sensitive  bool
	err        error
	writes     int
	richWrites int
	snapshots  int
}

func (f *fakeClipboard) Snapshot() (*platform.RawClip, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.snapshots++
	if f.err != nil {
		return nil, f.err
	}
	if f.text == "" && len(f.html) == 0 && len(f.rtf) == 0 && len(f.png) == 0 && len(f.files) == 0 {
		return nil, nil
	}
	return &platform.RawClip{
		Text: f.text, HTML: append([]byte(nil), f.html...), RTF: append([]byte(nil), f.rtf...),
		PNG: append([]byte(nil), f.png...), Files: append([]string(nil), f.files...), Sensitive: f.sensitive,
	}, nil
}

func (f *fakeClipboard) WriteText(text string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	f.text = text
	f.html, f.rtf, f.png = nil, nil, nil
	f.files = nil
	f.sensitive = false
	f.revision++
	f.writes++
	return nil
}

func (f *fakeClipboard) WriteClip(content platform.ClipContent) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	f.text, f.html, f.rtf, f.png = "", nil, nil, nil
	f.files = nil
	switch content.Kind {
	case protocol.KindHTML:
		f.html = append([]byte(nil), content.Payload...)
	case protocol.KindRTF:
		f.rtf = append([]byte(nil), content.Payload...)
	case protocol.KindImagePNG:
		f.png = append([]byte(nil), content.Payload...)
	case protocol.KindFileList:
		f.files = append([]string(nil), content.Files...)
	default:
		return errors.New("unsupported rich clip in fake clipboard")
	}
	f.sensitive = false
	f.revision++
	f.writes++
	f.richWrites++
	return nil
}

func (f *fakeClipboard) copyRich(kind protocol.ClipKind, payload []byte, text string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.text = text
	f.html, f.rtf, f.png = nil, nil, nil
	f.files = nil
	switch kind {
	case protocol.KindHTML:
		f.html = append([]byte(nil), payload...)
	case protocol.KindRTF:
		f.rtf = append([]byte(nil), payload...)
	case protocol.KindImagePNG:
		f.png = append([]byte(nil), payload...)
	}
	f.sensitive = false
	f.revision++
}

func (f *fakeClipboard) Revision() uint64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.revision
}

func (f *fakeClipboard) copyText(text string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.text = text
	f.files = nil
	f.sensitive = false
	f.revision++
}

func (f *fakeClipboard) copySensitive(text string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.text = text
	f.sensitive = true
	f.revision++
}

func (f *fakeClipboard) copyFiles(paths []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.text, f.html, f.rtf, f.png = "", nil, nil, nil
	f.files = append([]string(nil), paths...)
	f.sensitive = false
	f.revision++
}

type appTestEnv struct {
	app        *DesktopApp
	clip       *fakeClipboard
	configPath string
	root       string
	autostart  bool
}

// addPairedTestGroup gives stand-in sync runtimes a real active group row.
// Paired state is derived from active groups, never from a pending invitation
// target or from the mere presence of a test runtime.
func addPairedTestGroup(t *testing.T, app *DesktopApp) {
	t.Helper()
	groupID := make([]byte, 16)
	groupID[0] = 0x51
	if err := app.store.UpsertGroup(context.Background(), localstore.Group{
		GroupID: groupID, Kind: localstore.GroupLocalPair, State: localstore.GroupActive,
		CreatedAtMs: 1,
	}); err != nil {
		t.Fatal(err)
	}
}

func newAppTestEnv(t *testing.T) *appTestEnv {
	t.Helper()
	root := t.TempDir()
	t.Setenv("NECTO_ROOT", root)
	t.Setenv("NECTO_CONFIG", "")
	clip := &fakeClipboard{text: "baseline", revision: 1}
	env := &appTestEnv{clip: clip, root: root, configPath: filepath.Join(root, "necto.toml")}

	oldClipboard, oldEnabled, oldSet, oldSupported := clipboardBackendFn, autostartEnabledFn, setAutostartFn, autostartSupportedFn
	clipboardBackendFn = func() platform.ClipboardBackend { return clip }
	autostartEnabledFn = func() (bool, error) { return env.autostart, nil }
	setAutostartFn = func(enabled bool) error { env.autostart = enabled; return nil }
	autostartSupportedFn = func() bool { return true }
	t.Cleanup(func() {
		clipboardBackendFn, autostartEnabledFn, setAutostartFn, autostartSupportedFn = oldClipboard, oldEnabled, oldSet, oldSupported
	})

	app, err := NewDesktopApp(env.configPath, false)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.close() })
	env.app = app
	selectTestLANNetworks(t, app)
	return env
}

func mustCapture(t *testing.T, app *DesktopApp, text string) HistoryEvent {
	t.Helper()
	res, err := app.CaptureCurrentClipboard()
	if err != nil {
		t.Fatal(err)
	}
	if !res.Captured || res.Event == nil {
		t.Fatalf("capture %q failed: %+v", text, res)
	}
	return *res.Event
}

func TestBaselineRepeatedCopyAndSensitiveSkip(t *testing.T) {
	env := newAppTestEnv(t)
	a, clip := env.app, env.clip

	res, err := a.pollClipboard(false)
	if err != nil {
		t.Fatal(err)
	}
	if res.Captured {
		t.Fatal("startup clipboard was captured instead of used as baseline")
	}
	if events, _ := a.GetHistory(HistoryQuery{}); len(events) != 0 {
		t.Fatalf("baseline entered history: %+v", events)
	}

	clip.copyText("hello")
	res, _ = a.pollClipboard(false)
	if !res.Captured {
		t.Fatalf("first copy was not captured: %+v", res)
	}
	res, _ = a.pollClipboard(false)
	if res.Captured || res.Reason != "unchanged" {
		t.Fatalf("unchanged clipboard was captured: %+v", res)
	}
	clip.copyText("hello")
	res, _ = a.pollClipboard(false)
	if !res.Captured {
		t.Fatalf("copying identical text again should create a new event: %+v", res)
	}
	events, err := a.GetHistory(HistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 {
		t.Fatalf("history length = %d, want 2", len(events))
	}
	detail, err := a.GetEvent(events[0].ID)
	if err != nil || detail.Text != "hello" {
		t.Fatalf("full text = %q, err=%v", detail.Text, err)
	}

	clip.copySensitive("a password")
	res, _ = a.pollClipboard(false)
	if res.Captured || res.Reason != "sensitive" {
		t.Fatalf("sensitive clipboard result = %+v", res)
	}
	status, err := a.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if status.HistoryCount != 2 || status.TodayCount != 2 || status.TodayTextCount != 2 || status.SensitiveSkipped != 1 {
		t.Fatalf("status after sensitive skip = %+v", status)
	}
	if len(status.DailyCounts) != 7 || status.DailyCounts[6].Count != status.TodayCount {
		t.Fatalf("daily counts = %+v, today = %d", status.DailyCounts, status.TodayCount)
	}
	if status.Paired || status.Online || status.SyncAvailable {
		t.Fatalf("status invented sync state: %+v", status)
	}
}

func TestPauseTracksChangesWithoutReplayingAfterResume(t *testing.T) {
	env := newAppTestEnv(t)
	a, clip := env.app, env.clip
	_, _ = a.pollClipboard(false) // baseline
	if _, err := a.SetPaused(true); err != nil {
		t.Fatal(err)
	}
	clip.copyText("while paused")
	before := clip.snapshots
	res, _ := a.pollClipboard(false)
	if res.Captured || res.Reason != "paused" {
		t.Fatalf("paused poll = %+v", res)
	}
	if clip.snapshots != before {
		t.Fatalf("paused poll read clipboard content (%d -> %d snapshots)", before, clip.snapshots)
	}
	if events, _ := a.GetHistory(HistoryQuery{}); len(events) != 0 {
		t.Fatalf("paused copy entered history: %+v", events)
	}
	if _, err := a.SetPaused(false); err != nil {
		t.Fatal(err)
	}
	res, _ = a.pollClipboard(false)
	if res.Captured {
		t.Fatalf("old clipboard was replayed after resume: %+v", res)
	}
	clip.copyText("after resume")
	res, _ = a.pollClipboard(false)
	if !res.Captured {
		t.Fatalf("new copy after resume was not captured: %+v", res)
	}
}

func TestTimedPauseExpiresAndPersists(t *testing.T) {
	env := newAppTestEnv(t)
	a := env.app
	now := time.UnixMilli(1_700_000_000_000)
	a.now = func() time.Time { return now }
	if _, err := a.PauseFor(60); err != nil {
		t.Fatal(err)
	}
	status, _ := a.GetStatus()
	if !status.Paused || status.PausedUntilMs != now.Add(time.Hour).UnixMilli() {
		t.Fatalf("timed pause status = %+v", status)
	}
	now = now.Add(61 * time.Minute)
	status, _ = a.GetStatus()
	if status.Paused {
		t.Fatalf("timed pause did not expire: %+v", status)
	}
	paused, _, _ := a.store.GetMeta(context.Background(), "paused")
	if paused != "0" {
		t.Fatalf("expired pause was not persisted: %q", paused)
	}
	if _, err := a.PauseFor(0); err == nil {
		t.Fatal("zero pause duration was accepted")
	}
}

func TestApplyEventWritesClipboardWithoutCaptureLoop(t *testing.T) {
	env := newAppTestEnv(t)
	a, clip := env.app, env.clip
	_, _ = a.pollClipboard(false)
	clip.copyText("first")
	res, _ := a.pollClipboard(false)
	if !res.Captured {
		t.Fatal("setup copy was not captured")
	}
	first := *res.Event
	clip.copyText("second")
	if res, _ = a.pollClipboard(false); !res.Captured {
		t.Fatal("second copy was not captured")
	}
	before, _ := a.GetHistory(HistoryQuery{})

	applied, err := a.ApplyEvent(first.ID)
	if err != nil {
		t.Fatal(err)
	}
	if applied.AppliedAtMs == 0 || applied.ApplyState != 1 {
		t.Fatalf("apply state was not recorded: %+v", applied)
	}
	if clip.text != "first" || clip.writes != 1 {
		t.Fatalf("clipboard write did not happen: text=%q writes=%d", clip.text, clip.writes)
	}
	if res, _ := a.pollClipboard(false); res.Captured {
		t.Fatalf("own clipboard write looped back into history: %+v", res)
	}
	after, _ := a.GetHistory(HistoryQuery{})
	if len(after) != len(before) {
		t.Fatalf("history count changed after apply: %d -> %d", len(before), len(after))
	}
}

func TestManualCapturePinDeleteSearchAndClear(t *testing.T) {
	env := newAppTestEnv(t)
	a := env.app
	// Manual capture is a paired-mode action; an unpaired client is only a
	// connection entry. A stand-in sync runtime plus an active group keeps the
	// local-only assertions below focused on history behaviour.
	addPairedTestGroup(t, a)
	a.syncRT.Store(&desktopSync{})
	_, _ = a.pollClipboard(false)
	env.clip.copyText("  preserve spaces  ")
	ev := mustCapture(t, a, env.clip.text)
	env.clip.copyText("another Note")
	second := mustCapture(t, a, "another Note")
	if ev.Preview != "preserve spaces" && !strings.Contains(ev.Preview, "preserve spaces") {
		t.Fatalf("preview = %q", ev.Preview)
	}
	found, _ := a.GetHistory(HistoryQuery{Query: "NOTE"})
	if len(found) != 1 || found[0].ID != second.ID {
		t.Fatalf("search = %+v", found)
	}
	pinned, err := a.SetPinned(ev.ID, true)
	if err != nil || !pinned.Pinned {
		t.Fatalf("pin = %+v, %v", pinned, err)
	}
	detail, _ := a.GetEvent(ev.ID)
	if detail.Text != "  preserve spaces  " {
		t.Fatalf("content was altered: %q", detail.Text)
	}
	cleared, err := a.ClearHistory()
	if err != nil || cleared.Removed != 1 {
		t.Fatalf("clear = %+v, %v", cleared, err)
	}
	left, _ := a.GetHistory(HistoryQuery{})
	if len(left) != 1 || left[0].ID != ev.ID {
		t.Fatalf("clear removed pinned event: %+v", left)
	}
	if _, err := a.DeleteEvent(ev.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := a.GetEvent(ev.ID); !errors.Is(err, localstore.ErrNotFound) {
		t.Fatalf("deleted event error = %v", err)
	}
}

func TestSettingsUpdatePersistsConfigAndAutostart(t *testing.T) {
	env := newAppTestEnv(t)
	a := env.app
	// Create an existing config with a comment and an unrelated section.
	original := "# user comment\n[hub]\nurl = \"quic://nas.example:4433\"\n\n[future]\nkeep = true\n"
	if err := os.WriteFile(env.configPath, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	uploadPolicy := "lazy"
	autoAccept := false
	retainDays := 14
	retainItems := 2000
	settings, err := a.UpdateSettings(SettingsUpdate{
		DeviceName:             "书桌电脑",
		ClipboardEnabled:       true,
		PollIntervalMs:         500,
		AutostartEnabled:       true,
		AutoApplyMaxAgeMinutes: 25,
		MaxConcurrentIncoming:  5,
		UploadPolicy:           &uploadPolicy,
		AutoAccept:             &autoAccept,
		RetainDays:             &retainDays,
		RetainItems:            &retainItems,
	})
	if err != nil {
		t.Fatal(err)
	}
	if settings.DeviceName != "书桌电脑" || settings.PollIntervalMs != 500 || !settings.AutostartEnabled ||
		settings.AutoApplyMaxAgeMinutes != 25 || settings.MaxConcurrentIncoming != 5 ||
		settings.UploadPolicy != "lazy" || settings.AutoAccept || settings.RetainDays != 14 ||
		settings.RetainItems != 2000 {
		t.Fatalf("settings = %+v", settings)
	}
	if !env.autostart {
		t.Fatal("autostart was not enabled")
	}
	raw, _ := os.ReadFile(env.configPath)
	text := string(raw)
	for _, want := range []string{"# user comment", "[hub]", "nas.example", "[future]", "keep = true", "poll_interval_ms = 500"} {
		if !strings.Contains(text, want) {
			t.Errorf("config lost %q:\n%s", want, text)
		}
	}
	cfg, _, err := config.Load(env.configPath, true)
	if err != nil || cfg.Device.Name != "书桌电脑" || cfg.Clipboard.PollIntervalMs != 500 ||
		cfg.Clipboard.AutoApplyMaxAgeMinutes != 25 || cfg.File.MaxConcurrentIncoming != 5 ||
		cfg.File.UploadPolicy != "lazy" || cfg.File.AutoAccept || cfg.Retention.ClipMaxAgeDays != 14 ||
		cfg.Retention.ClipMaxItems != 2000 {
		t.Fatalf("reloaded config = %+v, %v", cfg, err)
	}
	status, _ := a.GetStatus()
	if status.DeviceName != "书桌电脑" || status.ClipboardPollMs != 500 {
		t.Fatalf("live status was not updated: %+v", status)
	}
}

func TestSettingsValidation(t *testing.T) {
	env := newAppTestEnv(t)
	a := env.app
	good := SettingsUpdate{DeviceName: "Desk", ClipboardEnabled: true, PollIntervalMs: 750}
	for _, test := range []struct {
		name   string
		mutate func(*SettingsUpdate)
	}{
		{"empty name", func(s *SettingsUpdate) { s.DeviceName = "  " }},
		{"control char", func(s *SettingsUpdate) { s.DeviceName = "a\nb" }},
		{"poll too low", func(s *SettingsUpdate) { s.PollIntervalMs = 299 }},
		{"poll too high", func(s *SettingsUpdate) { s.PollIntervalMs = 2001 }},
		{"negative clip auto apply age", func(s *SettingsUpdate) { s.AutoApplyMaxAgeMinutes = -1 }},
		{"too many concurrent files", func(s *SettingsUpdate) { s.MaxConcurrentIncoming = 33 }},
		{"invalid upload policy", func(s *SettingsUpdate) {
			bad := "always"
			s.UploadPolicy = &bad
		}},
		{"negative retention days", func(s *SettingsUpdate) {
			bad := -1
			s.RetainDays = &bad
		}},
		{"too many retention days", func(s *SettingsUpdate) {
			bad := 3651
			s.RetainDays = &bad
		}},
		{"negative retention items", func(s *SettingsUpdate) {
			bad := -1
			s.RetainItems = &bad
		}},
		{"too many retention items", func(s *SettingsUpdate) {
			bad := 50001
			s.RetainItems = &bad
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			update := good
			test.mutate(&update)
			if _, err := a.UpdateSettings(update); err == nil {
				t.Fatal("invalid settings were accepted")
			}
		})
	}
}

func TestGlobalContentPermissionsPersistAndAppearInStatus(t *testing.T) {
	env := newAppTestEnv(t)
	got, err := env.app.SetSyncPermissions(0x05, 0x03)
	if err != nil {
		t.Fatal(err)
	}
	if got.SendMask != 0x05 || got.ReceiveMask != 0x03 {
		t.Fatalf("SetSyncPermissions returned %+v", got)
	}
	status, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if status.SyncPermissions.SendMask != 0x05 || status.SyncPermissions.ReceiveMask != 0x03 {
		t.Fatalf("status permissions = %+v", status.SyncPermissions)
	}
	if _, err := env.app.SetSyncPermissions(0x80, 0); err == nil {
		t.Fatal("unknown permission bit was accepted")
	}
}

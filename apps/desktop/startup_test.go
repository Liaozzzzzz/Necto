//go:build windows || darwin

package main

import (
	"context"
	"crypto/rand"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/service"
)

func (f *fakeClipboard) snapshotCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snapshots
}

func TestUnpairedStartupRunsLocalRuntimeAndDiscoversLAN(t *testing.T) {
	env := newAppTestEnv(t)
	oldBrowse := lanBrowse
	t.Cleanup(func() { lanBrowse = oldBrowse })
	lanSeen := make(chan struct{}, 1)
	lanBrowse = func(ctx context.Context, _ func(discovery.Entry), _ discovery.BrowseOptions) error {
		select {
		case lanSeen <- struct{}{}:
		default:
		}
		<-ctx.Done()
		return ctx.Err()
	}

	// A nil Wails context keeps emit() a no-op in unit tests; onStartup still
	// starts the local runtime as it does in the real shell.
	env.app.onStartup(nil)
	t.Cleanup(func() { _ = env.app.close() })
	// A real Wails startup context also starts LAN browsing for an unpaired
	// device; call it directly here because the test deliberately has no
	// Wails runtime context.
	env.app.startLanDiscovery(context.Background())
	select {
	case <-lanSeen:
	case <-time.After(time.Second):
		t.Fatal("unpaired startup did not start LAN discovery")
	}

	if env.app.watchStop == nil {
		t.Fatal("local-first startup did not start the clipboard watcher")
	}
	if got := env.clip.snapshotCount(); got == 0 {
		t.Fatal("local-first startup did not establish a clipboard baseline")
	}
	env.app.lanMu.Lock()
	lanRunning := env.app.lanCancel != nil
	env.app.lanMu.Unlock()
	if !lanRunning {
		t.Fatal("unpaired LAN discovery did not stay registered")
	}
	env.clip.copyText("local-first clipboard")
	if res, err := env.app.CaptureCurrentClipboard(); err != nil || !res.Captured {
		t.Fatalf("local-first explicit capture = %+v, %v", res, err)
	}
	history, err := env.app.GetHistory(HistoryQuery{})
	if err != nil || len(history) != 1 || history[0].Preview != "local-first clipboard" {
		t.Fatalf("local-first history = %+v, %v", history, err)
	}

	// Saving settings keeps the watcher up without any access group.
	if _, err := env.app.UpdateSettings(SettingsUpdate{
		DeviceName: "Desk", ClipboardEnabled: true, PollIntervalMs: 500,
		AutostartEnabled: env.autostart,
	}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	status, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if status.Paired || !status.ClipboardWatching {
		t.Fatalf("unpaired status = %+v", status)
	}
}

func TestPairedStartupStartsWatcherAndLANDiscovery(t *testing.T) {
	env := newAppTestEnv(t)
	oldBrowse := lanBrowse
	t.Cleanup(func() { lanBrowse = oldBrowse })
	lanSeen := make(chan struct{}, 1)
	lanBrowse = func(ctx context.Context, _ func(discovery.Entry), _ discovery.BrowseOptions) error {
		select {
		case lanSeen <- struct{}{}:
		default:
		}
		<-ctx.Done()
		return ctx.Err()
	}

	addPairedTestGroup(t, env.app)
	env.app.syncRT.Store(&desktopSync{})
	env.app.onStartup(nil)
	t.Cleanup(func() { _ = env.app.close() })

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && env.clip.snapshotCount() == 0 {
		time.Sleep(5 * time.Millisecond)
	}
	if env.clip.snapshotCount() == 0 {
		t.Fatal("paired startup did not establish a clipboard baseline")
	}
	env.app.startLanDiscovery(context.Background())
	select {
	case <-lanSeen:
	case <-time.After(time.Second):
		t.Fatal("paired startup did not start LAN discovery")
	}
	status, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if !status.Paired || !status.ClipboardWatching {
		t.Fatalf("paired status = %+v", status)
	}
}

type fakeLanAdvertisement struct {
	stopped chan struct{}
}

func (a *fakeLanAdvertisement) Shutdown() { close(a.stopped) }

func TestPairedRuntimeStartsAndStopsLANPeerListener(t *testing.T) {
	env := newAppTestEnv(t)
	id, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	env.app.syncRT.Store(&desktopSync{
		identity: id,
		service:  &service.Service{},
		binding:  localstore.HubBinding{GroupID: make([]byte, 16)},
	})
	oldAdvertise := lanAdvertise
	t.Cleanup(func() { lanAdvertise = oldAdvertise })
	advertisement := &fakeLanAdvertisement{stopped: make(chan struct{})}
	advertised := make(chan discovery.AdvertiseOptions, 1)
	lanAdvertise = func(options discovery.AdvertiseOptions) (lanAdvertisement, error) {
		advertised <- options
		return advertisement, nil
	}

	env.app.startLanPeerServer(context.Background())
	select {
	case options := <-advertised:
		if options.Port <= 0 || len(options.DeviceID) != 16 || len(options.Fingerprint) != 8 ||
			options.Name != env.app.cfg.Device.Name {
			t.Fatalf("LAN advertisement = %+v", options)
		}
	case <-time.After(time.Second):
		t.Fatal("paired runtime did not advertise its LAN peer listener")
	}
	env.app.lanMu.RLock()
	running := env.app.lanPeerCancel != nil && env.app.lanPeerDone != nil
	env.app.lanMu.RUnlock()
	if !running {
		t.Fatal("paired runtime did not keep the LAN peer listener running")
	}
	env.app.stopLanPeerServer()
	select {
	case <-advertisement.stopped:
	case <-time.After(time.Second):
		t.Fatal("stopping the LAN peer listener did not withdraw its advertisement")
	}
	env.app.lanMu.RLock()
	running = env.app.lanPeerCancel != nil || env.app.lanPeerDone != nil
	env.app.lanMu.RUnlock()
	if running {
		t.Fatal("LAN peer listener remained registered after stop")
	}
}

func TestRuntimeReconciliationReplacesThePairedLANListenerWhenUnpaired(t *testing.T) {
	env := newAppTestEnv(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	oldBrowse := lanBrowse
	t.Cleanup(func() { lanBrowse = oldBrowse })
	lanBrowse = func(ctx context.Context, _ func(discovery.Entry), _ discovery.BrowseOptions) error {
		<-ctx.Done()
		return ctx.Err()
	}
	oldAdvertise := lanAdvertise
	t.Cleanup(func() { lanAdvertise = oldAdvertise })
	advertisements := make(chan *fakeLanAdvertisement, 2)
	lanAdvertise = func(discovery.AdvertiseOptions) (lanAdvertisement, error) {
		advertisement := &fakeLanAdvertisement{stopped: make(chan struct{})}
		advertisements <- advertisement
		return advertisement, nil
	}

	id, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	env.app.syncRT.Store(&desktopSync{identity: id, service: &service.Service{}})
	env.app.startPairedRuntime(ctx)
	waitDesktopCondition(t, "paired LAN peer listener to start", func() bool {
		env.app.lanMu.RLock()
		defer env.app.lanMu.RUnlock()
		return env.app.lanPeerCancel != nil
	})
	peerAdvertisement := <-advertisements

	// This mirrors the registry state left after the last local pair is
	// removed by its peer (or any other runtime rebuild). Reconciling the
	// runtime must withdraw the old paired advertisement before starting the
	// needs-pairing listener that makes this device discoverable again.
	env.app.syncRT.Store(nil)
	env.app.startPairedRuntime(ctx)
	waitDesktopCondition(t, "unpaired LAN pairing listener to start", func() bool {
		env.app.unpairedMu.Lock()
		defer env.app.unpairedMu.Unlock()
		return env.app.unpairedCancel != nil
	})
	select {
	case <-peerAdvertisement.stopped:
	case <-time.After(time.Second):
		t.Fatal("old paired LAN advertisement was not withdrawn")
	}
	env.app.lanMu.RLock()
	peerStillRunning := env.app.lanPeerCancel != nil
	env.app.lanMu.RUnlock()
	if peerStillRunning {
		t.Fatal("paired LAN peer listener survived the transition to unpaired")
	}
	select {
	case <-advertisements:
	case <-time.After(time.Second):
		t.Fatal("transition to unpaired did not publish a new LAN advertisement")
	}
}

//go:build windows || darwin

package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/filelist"
	"github.com/liaozzzzzz/necto/core/instance"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/platform"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/version"
	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

const (
	eventStatusChanged  = "status:changed"
	eventHistoryChanged = "history:changed"
	metaHubRevoked      = "hub.revoked"
	metaReconnectPaused = "reconnect.paused_until_ms"
	metaSyncCatchUp     = "sync.catch_up"
	metaFileRetryCount  = "file.retry_count"
)

// Keep OS integration behind package vars so unit tests never touch the real
// registry / autostart files.
var (
	autostartEnabledFn   = platform.AutostartEnabled
	setAutostartFn       = platform.SetAutostart
	autostartSupportedFn = platform.AutostartSupported
	clipboardBackendFn   = platform.Clipboard
)

type appHooks struct {
	show        func()
	quit        func()
	refreshTray func()
}

// desktopPairingView is the safe joining result exposed to the WebView. It
// deliberately contains no private key material.
type desktopPairingView struct {
	DeviceID string `json:"device_id"`
	HubURL   string `json:"hub_url"`
	SAS      string `json:"sas"`
	Epoch    uint32 `json:"epoch"`
}

// desktopDevice is one row in the device list. The local device is always
// included; remote rows come from the local peer table maintained by DevList.
type desktopDevice struct {
	DeviceID         string `json:"device_id"`
	Name             string `json:"name"`
	Platform         uint8  `json:"platform"`
	Online           bool   `json:"online"`
	Local            bool   `json:"local"`
	JoinedAtMs       int64  `json:"joined_at_ms"`
	LastSeenMs       int64  `json:"last_seen_ms"`
	LanAddress       string `json:"lan_address,omitempty"`
	LanLastSuccessMs int64  `json:"lan_last_success_ms,omitempty"`
	// Online is true when an authenticated path is live or the device is
	// visible in the current LAN scan. The path fields let the UI explain
	// which signal produced that state.
	ServerOnline bool `json:"server_online"`
	DirectOnline bool `json:"direct_online"`
	// LanDiscovered means the most recent mDNS scan still sees this paired
	// device on the local network. It counts as online even without a live
	// server/direct session.
	LanDiscovered  bool `json:"lan_discovered,omitempty"`
	SendMask       int  `json:"send_mask"`
	ReceiveMask    int  `json:"receive_mask"`
	SendEnabled    bool `json:"send_enabled"`
	ReceiveEnabled bool `json:"receive_enabled"`
	RemoteSendMask int  `json:"remote_send_mask"`
	RemoteRecvMask int  `json:"remote_recv_mask"`
	// Connection kinds merged from group memberships. The UI shows only the
	// device and these badges, never group names or ids.
	ViaServer bool `json:"via_server"`
	ViaLAN    bool `json:"via_lan"`
	// Access rows and route rows are the local read model. ViaServer/ViaLAN
	// remain for older clients; new UI uses these rows and their provenance.
	Accesses []desktopDeviceAccess `json:"accesses"`
	Routes   []desktopDeviceRoute  `json:"routes"`
}

// desktopDeviceAccess is one durable membership of a peer: local-pair or a
// server-managed shared group. It is derived from local group/member rows.
type desktopDeviceAccess struct {
	GroupID string `json:"group_id"`
	Kind    string `json:"kind"` // local|server
	State   string `json:"state"`
}

// desktopDeviceRoute is one live transport opportunity for a peer in an
// access. It is runtime-derived and never persisted as durable truth.
type desktopDeviceRoute struct {
	GroupID   string `json:"group_id"`
	Transport string `json:"transport"` // lan|server
	State     string `json:"state"`     // connected|discovered|unavailable|unknown
	Source    string `json:"source,omitempty"`
	LastOKMs  int64  `json:"last_ok_ms,omitempty"`
}

type desktopTransferResult struct {
	Path       string `json:"path"`
	Name       string `json:"name"`
	TransferID string `json:"transfer_id"`
}

// desktopInvitation is the one-time URI shown by the desktop UI. The token in
// the URI is intentionally only returned once and is never logged.
type desktopInvitation struct {
	URI         string `json:"uri"`
	QRDataURL   string `json:"qr_data_url"`
	ExpiresAtMs int64  `json:"expires_at_ms"`
}

type desktopPairingPending struct {
	DeviceID string `json:"device_id"`
	SAS      string `json:"sas"`
}

// desktopPairRequest is a LAN click-pairing request awaiting the local user's
// decision. Name is self-declared and only a display hint; DeviceID is the
// authenticated handshake identity the decision is bound to.
type desktopPairRequest struct {
	DeviceID      string `json:"device_id"`
	Name          string `json:"name"`
	RequestedAtMs int64  `json:"requested_at_ms"`
}

type desktopPendingPairRequest struct {
	request desktopPairRequest
	answer  chan bool
}

// DesktopApp is the Wails-bound facade over the local desktop runtime. An
// unpaired instance exposes its identity/status and JoinHub entry and may
// browse the LAN for an inviter; clipboard capture and sync start only after
// pairing succeeds.
type DesktopApp struct {
	configPath string
	store      *localstore.Store
	// instanceLock is the single-instance guard on the data root. Without it
	// a second instance races past the Wails SingleInstanceLock (which only
	// engages inside wails.Run) and fails with an opaque SQLite
	// "unable to open database file (14)" while opening the live databases.
	instanceLock *instance.Lock
	clipboard    platform.ClipboardBackend
	now          func() time.Time

	mu                sync.RWMutex
	cfg               config.Config
	paused            bool
	pausedUntilMs     int64
	pauseTimer        *time.Timer
	watching          bool
	lastRevision      uint64
	lastFingerprint   string
	clipboardBaseline bool
	captures          int64
	sensitiveSkipped  int64
	lastError         string
	syncInitError     string
	revoked           bool
	trayAvailable     bool
	wailsCtx          context.Context
	hooks             appHooks

	watchMu   sync.Mutex
	watchStop chan struct{}
	watchDone chan struct{}

	// clipMu serializes system-clipboard access. Without it, a local write and
	// the watcher poll can interleave and capture our own application output.
	clipMu sync.Mutex

	// An in-app confirmation of the six-digit pairing code. JoinHub blocks on
	// this channel while the renderer shows its own modal; no native OS dialog
	// is involved (the Windows one cannot use custom button labels).
	pairConfirmMu sync.Mutex
	pairConfirmCh chan bool

	// syncRT is nil unless the local store has a hub binding and sync is
	// enabled. It is replaced by JoinHub / CreateLocalGroup / server binding
	// while background goroutines keep reading it, so access goes through an
	// atomic pointer instead of a.mu.
	syncRT atomic.Pointer[desktopSync]

	// joinMu serializes the public entry points that replace syncRT (JoinHub,
	// CreateLocalGroup and ConnectLocalGroupToServer) so two concurrent joins
	// cannot both pass the "already paired" check and overwrite each other.
	joinMu sync.Mutex

	// LAN discovery cache: device_id (lowercase hex) -> mDNS QUIC address.
	lanMu          sync.RWMutex
	lanAddresses   map[string]string
	lanNames       map[string]string
	lanLastSuccess map[string]int64
	// One in-flight on-demand mDNS resolve per peer when a file send needs a
	// LAN address the resident discovery cache has already pruned.
	lanResolveMu   sync.Mutex
	lanResolving   map[string]bool
	lanCancel      context.CancelFunc
	lanDone        chan struct{}
	lanPeerCancel  context.CancelFunc
	lanPeerDone    chan struct{}
	lanListenPort  int
	unpairedMu     sync.Mutex
	unpairedCancel context.CancelFunc
	unpairedDone   chan struct{}
	// A click-pairing request received while this desktop is still unpaired.
	// It is surfaced through PendingPairRequests and only answered by the
	// local user; the network requester can never answer it itself.
	unpairedPairReqMu sync.Mutex
	unpairedPairReq   *desktopPendingPairRequest
	lanNetWatchOnce   sync.Once
	lanFallbackCancel context.CancelFunc
	lanFallbackDone   chan struct{}
	lanFallbackKick   chan struct{}
	lanPresenceKick   chan struct{}
	lanScanRequests   chan chan struct{}
	lanSessionsOnce   sync.Once
	lanSessions       *lanSessionManager

	// pendingNotifications holds mirrored phone notifications in memory only
	// until the WebView drains them through GetPendingNotifications.
	notificationsMu      sync.Mutex
	pendingNotifications []desktopNotification

	// transferNotifyMu coalesces the sync service's per-chunk progress
	// callbacks into UI-sized updates. Without this, a large file emits
	// thousands of transfer/status events and WebView history reloads, which
	// can leave the displayed state behind while the receiver is already done.
	transferNotifyMu    sync.Mutex
	transferNotifyTimer *time.Timer
	// deliveryNotifyMu coalesces ClipAck-driven UI refreshes so a burst of
	// receipts is rendered as one reload instead of many WebView events.
	deliveryNotifyMu    sync.Mutex
	deliveryNotifyTimer *time.Timer

	closeOnce sync.Once
	closeErr  error
}

// NewDesktopApp loads the desktop config, opens necto.db and restores local
// pause state. mustExist makes an explicit --config typo fail loudly.
func NewDesktopApp(configPath string, mustExist bool) (*DesktopApp, error) {
	cfg, warnings, err := config.LoadDesktop(configPath, mustExist)
	if err != nil {
		return nil, err
	}
	for _, warning := range warnings {
		log.Printf("necto: config warning: %s", warning)
	}
	if err := os.MkdirAll(cfg.Storage.Root, 0o700); err != nil {
		return nil, fmt.Errorf("create desktop data directory: %w", err)
	}
	_ = os.Chmod(cfg.Storage.Root, 0o700)
	// Claim the data root before touching necto.db: the OS drops this lock
	// if the holder dies, so stale files never block a restart. When the
	// lock file itself cannot be created (security software blocking new
	// files in the data directory, EFS issues, read-only profiles) warn and
	// run without it — the Wails SingleInstanceLock still guards the UI.
	instLock, err := instance.Acquire(filepath.Join(cfg.Storage.Root, "desktop.lock"))
	if err != nil {
		var locked *instance.LockedError
		if errors.As(err, &locked) {
			return nil, fmt.Errorf("another Necto desktop instance is already running (pid %d); quit it from the tray and try again", locked.PID)
		}
		log.Printf("necto: desktop instance lock unavailable (%v); continuing without it", err)
		instLock = nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	st, err := localstore.Open(ctx, filepath.Join(cfg.Storage.Root, "necto.db"))
	if err != nil {
		_ = instLock.Release()
		return nil, err
	}
	a := &DesktopApp{
		configPath:      configPath,
		store:           st,
		instanceLock:    instLock,
		clipboard:       clipboardBackendFn(),
		now:             time.Now,
		cfg:             cfg,
		lanPresenceKick: make(chan struct{}, 1),
		lanScanRequests: make(chan chan struct{}),
	}
	// abortRelease tears down a half-built app: stop sync, close necto.db,
	// free the instance lock.
	abortRelease := func() {
		a.stopSync()
		_ = a.store.Close()
		if a.instanceLock != nil {
			_ = a.instanceLock.Release()
			a.instanceLock = nil
		}
	}
	a.loadLanLastSuccess(ctx)
	// The protocol DeviceId must be the one derived from the Ed25519 identity.
	// Generating a random local id here would make a later pairing command
	// fail with ErrDeviceIDMismatch. Load/create the identity first and bind
	// that derived id before the sync service or pairing code runs.
	if err := a.ensureLocalIdentity(ctx); err != nil {
		abortRelease()
		return nil, err
	}
	if err := a.loadRevocationState(ctx); err != nil {
		abortRelease()
		return nil, err
	}
	if err := a.initSync(ctx); err != nil {
		// Access runtime failures (for example a malformed server binding) are
		// scoped to the optional access layer. They must not prevent the local
		// application, history and clipboard watcher from opening.
		log.Printf("necto: access runtime unavailable; continuing with local core: %v", err)
		a.mu.Lock()
		a.syncInitError = err.Error()
		a.mu.Unlock()
	}
	if err := a.loadReconnectPauseState(ctx); err != nil {
		abortRelease()
		return nil, err
	}
	if err := a.loadPauseState(ctx); err != nil {
		abortRelease()
		return nil, err
	}
	if a.isPaused() {
		// A persisted pause must not leave the sync service or clipboard
		// watcher from the initial runtime construction running.
		a.suspendRuntimeForPause()
	}
	// Startup is a mandatory spool-maintenance trigger. A cleanup failure is
	// diagnostic only and must never prevent the local app from opening.
	if _, err := a.CleanupStorage(); err != nil {
		log.Printf("necto: initial spool cleanup failed: %v", err)
	}
	// Terminal transfer rows are useful for a short audit window only. Active
	// rows are never pruned, so crash recovery is unaffected.
	if _, err := st.PruneTransfers(ctx, a.now().AddDate(0, 0, -30).UnixMilli()); err != nil {
		log.Printf("necto: prune old transfers failed: %v", err)
	}
	return a, nil
}

func (a *DesktopApp) loadReconnectPauseState(ctx context.Context) error {
	raw, ok, err := a.store.GetMeta(ctx, metaReconnectPaused)
	if err != nil {
		return err
	}
	if !ok || raw == "" {
		return nil
	}
	until, parseErr := strconv.ParseInt(raw, 10, 64)
	if parseErr != nil || until <= 0 {
		return nil
	}
	if until <= a.now().UnixMilli() {
		_ = a.store.SetMeta(ctx, metaReconnectPaused, "0")
		return nil
	}
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		rt.service.PauseReconnectUntil(until)
	}
	return nil
}

func (a *DesktopApp) loadRevocationState(ctx context.Context) error {
	value, ok, err := a.store.GetMeta(ctx, metaHubRevoked)
	if err != nil {
		return err
	}
	if ok && value == "1" {
		a.mu.Lock()
		a.revoked = true
		a.mu.Unlock()
		// The normal revocation handler removes the binding before persisting
		// this flag. Clear a leftover binding defensively so a restart cannot
		// reconnect to the old group.
		if err := a.store.DeleteSharedGroups(ctx); err != nil {
			log.Printf("necto: clear stale revoked hub binding: %v", err)
		}
	}
	return nil
}

func (a *DesktopApp) loadPauseState(ctx context.Context) error {
	pausedValue, _, err := a.store.GetMeta(ctx, "paused")
	if err != nil {
		return err
	}
	untilValue, _, err := a.store.GetMeta(ctx, "paused_until_ms")
	if err != nil {
		return err
	}
	until, _ := strconv.ParseInt(untilValue, 10, 64)
	paused := pausedValue == "1"
	if paused && until > 0 && a.now().UnixMilli() >= until {
		paused, until = false, 0
		if err := a.store.SetMeta(ctx, "paused", "0"); err != nil {
			return err
		}
		if err := a.store.SetMeta(ctx, "paused_until_ms", "0"); err != nil {
			return err
		}
	}
	if !paused {
		until = 0
	}
	a.mu.Lock()
	a.paused = paused
	a.pausedUntilMs = until
	a.mu.Unlock()
	return nil
}

// setHooks installs the main-thread window callbacks used by the tray and
// lifecycle layer. It is called from main before wails.Run.
func (a *DesktopApp) setHooks(h appHooks) {
	a.mu.Lock()
	a.hooks = h
	a.mu.Unlock()
}

func (a *DesktopApp) setTrayAvailable(available bool) {
	a.mu.Lock()
	a.trayAvailable = available
	a.mu.Unlock()
}

// onStartup is the Wails startup callback. Without a hub binding the desktop
// is a connection entry: it browses the LAN for a possible inviter but does
// not read the clipboard or start the sync engine before joining a device group.
func (a *DesktopApp) onStartup(ctx context.Context) {
	a.mu.Lock()
	a.wailsCtx = ctx
	a.mu.Unlock()
	a.startPairedRuntime(ctx)
	a.startLanNetworkWatcher(ctx)
}

// startPairedRuntime starts the local background work for this device. Local
// capture is part of the application and does not wait for a group; the
// optional sync runtime and LAN peer listener are added only when the device
// has access groups.
func (a *DesktopApp) startPairedRuntime(ctx context.Context) {
	if a.isPaused() {
		return
	}
	// This function is also the reconciliation point after the group registry
	// changes. Listener workers are tied to the runtime that created them, so
	// always stop the old ones before deciding which listener should run now.
	// Otherwise a device that returns to the unpaired state can keep an old
	// paired advertisement (or a listener bound to a closed service) alive and
	// stop being discoverable for a fresh LAN pairing.
	a.stopLanPeerServer()
	a.stopLanFallbackWorker()
	a.stopLanDiscovery()
	a.startWatcher()
	if a.syncRT.Load() != nil {
		a.stopUnpairedPairServer()
		// A pending local group still needs the LAN peer server below to
		// receive PairHello/PairConfirm, but it must not start clipboard
		// capture, sync or delivery work until the second device confirms.
		a.startActiveGroupRuntime(ctx)
	}
	if ctx != nil {
		a.startLanDiscovery(ctx)
		if a.syncRT.Load() != nil {
			a.startLanPeerServer(ctx)
		} else {
			a.startUnpairedPairServer(ctx)
		}
	}
}

// onShutdown is the Wails shutdown callback.
func (a *DesktopApp) onShutdown(context.Context) {
	_ = a.close()
}

// close stops the watcher and closes necto.db once.
func (a *DesktopApp) close() error {
	a.closeOnce.Do(func() {
		a.mu.Lock()
		if a.pauseTimer != nil {
			a.pauseTimer.Stop()
			a.pauseTimer = nil
		}
		a.mu.Unlock()
		a.stopUnpairedPairServer()
		a.stopLanDiscovery()
		a.stopLanPeerServer()
		a.stopLanFallbackWorker()
		a.stopWatcher()
		a.stopSync()
		a.closeErr = a.store.Close()
		if a.instanceLock != nil {
			_ = a.instanceLock.Release()
			a.instanceLock = nil
		}
	})
	return a.closeErr
}

func (a *DesktopApp) emit(name string, payload any) {
	a.mu.RLock()
	ctx := a.wailsCtx
	a.mu.RUnlock()
	if ctx != nil {
		wailsruntime.EventsEmit(ctx, name, payload)
	}
}

func (a *DesktopApp) refreshTray() {
	a.mu.RLock()
	refresh := a.hooks.refreshTray
	a.mu.RUnlock()
	if refresh != nil {
		refresh()
	}
}

func (a *DesktopApp) notifyStatus() {
	a.emit(eventStatusChanged, nil)
	a.refreshTray()
}

// notifyTransferChanged is the coalescing callback installed on the sync
// service. Chunk progress can arrive much faster than a UI refresh is useful;
// publish at most one transfer/status update per interval, always including
// the latest state by the time the timer fires.
func (a *DesktopApp) notifyTransferChanged() {
	a.transferNotifyMu.Lock()
	if a.transferNotifyTimer != nil {
		a.transferNotifyMu.Unlock()
		return
	}
	a.transferNotifyTimer = time.AfterFunc(200*time.Millisecond, func() {
		a.transferNotifyMu.Lock()
		a.transferNotifyTimer = nil
		a.transferNotifyMu.Unlock()
		a.emit(eventTransferChanged, nil)
		a.notifyStatus()
	})
	a.transferNotifyMu.Unlock()
}

func (a *DesktopApp) notifyHistory() {
	a.emit(eventHistoryChanged, nil)
	a.notifyStatus()
}

func (a *DesktopApp) notifyDeliveryChanged() {
	a.deliveryNotifyMu.Lock()
	if a.deliveryNotifyTimer != nil {
		a.deliveryNotifyMu.Unlock()
		return
	}
	a.deliveryNotifyTimer = time.AfterFunc(100*time.Millisecond, func() {
		a.deliveryNotifyMu.Lock()
		a.deliveryNotifyTimer = nil
		a.deliveryNotifyMu.Unlock()
		a.notifyHistory()
	})
	a.deliveryNotifyMu.Unlock()
}

func (a *DesktopApp) setLastError(err error) {
	message := ""
	if err != nil {
		message = err.Error()
	}
	a.mu.Lock()
	changed := a.lastError != message
	a.lastError = message
	a.mu.Unlock()
	if changed {
		a.emit(eventStatusChanged, nil)
	}
}

func (a *DesktopApp) getLastError() string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.lastError
}

// refreshPauseExpiry clears an elapsed timed pause. It returns true if local
// state changed and was persisted.
func (a *DesktopApp) refreshPauseExpiry() bool {
	now := a.now().UnixMilli()
	a.mu.Lock()
	if !a.paused || a.pausedUntilMs == 0 || now < a.pausedUntilMs {
		a.mu.Unlock()
		return false
	}
	a.paused = false
	a.pausedUntilMs = 0
	if a.pauseTimer != nil {
		a.pauseTimer.Stop()
		a.pauseTimer = nil
	}
	// Treat the first poll after an automatic resume as a fresh baseline, so
	// content copied while paused is never replayed as a new capture.
	a.clipboardBaseline = false
	a.mu.Unlock()
	// Persisting is best effort: the effective state is already resumed, and
	// the next successful write fixes the stored flag.
	_ = a.persistPause(false, 0)
	a.resumeRuntimeAfterPause()
	a.notifyStatus()
	return true
}

// isPaused reports the clipboard-and-network pause flag. While paused the
// watcher, sync service, LAN listeners and discovery are all stopped, matching
// the Android app's full pause semantics.
func (a *DesktopApp) isPaused() bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.paused
}

// schedulePauseExpiry arms the single auto-resume timer. A zero/past deadline
// leaves no timer behind.
func (a *DesktopApp) schedulePauseExpiry(untilMs int64) {
	a.mu.Lock()
	if a.pauseTimer != nil {
		a.pauseTimer.Stop()
		a.pauseTimer = nil
	}
	if untilMs <= 0 {
		a.mu.Unlock()
		return
	}
	delay := time.UnixMilli(untilMs).Sub(a.now())
	if delay < 0 {
		delay = 0
	}
	a.pauseTimer = time.AfterFunc(delay, func() {
		a.refreshPauseExpiry()
	})
	a.mu.Unlock()
}

// suspendRuntimeForPause tears down every background worker associated with
// clipboard capture, the sync engine, LAN peers and discovery. Durable group
// data stays in necto.db and is rebuilt by resumeRuntimeAfterPause.
func (a *DesktopApp) suspendRuntimeForPause() {
	a.stopWatcher()
	a.stopLanFallbackWorker()
	a.stopLanPeerServer()
	a.stopLanDiscovery()
	a.stopUnpairedPairServer()
	a.stopSync()
	a.syncRT.Store(nil)
}

// resumeRuntimeAfterPause rebuilds the sync runtime and starts the same
// workers that startPairedRuntime would have started before the pause.
func (a *DesktopApp) resumeRuntimeAfterPause() {
	a.mu.RLock()
	ctx := a.wailsCtx
	a.mu.RUnlock()
	if ctx == nil {
		// The first startup path (onStartup) owns the initial runtime build.
		return
	}
	a.syncRT.Store(nil)
	if err := a.initSync(context.Background()); err != nil {
		a.mu.Lock()
		a.syncInitError = err.Error()
		a.mu.Unlock()
		log.Printf("necto: access runtime unavailable after resume: %v", err)
	}
	a.startPairedRuntime(ctx)
	a.notifyStatus()
}

func (a *DesktopApp) persistPause(paused bool, untilMs int64) error {
	ctx := context.Background()
	if paused {
		if err := a.store.SetMeta(ctx, "paused", "1"); err != nil {
			return err
		}
	} else if err := a.store.SetMeta(ctx, "paused", "0"); err != nil {
		return err
	}
	return a.store.SetMeta(ctx, "paused_until_ms", strconv.FormatInt(untilMs, 10))
}

// GetStatus returns the dashboard snapshot from the local store and the live
// sync runtime. It never synthesizes peers or a connection state.
func (a *DesktopApp) GetStatus() (DesktopStatus, error) {
	a.refreshPauseExpiry()
	a.mu.RLock()
	cfg := a.cfg
	paused := a.paused
	pausedUntil := a.pausedUntilMs
	watching := a.watching
	captures := a.captures
	sensitive := a.sensitiveSkipped
	lastError := a.lastError
	revoked := a.revoked
	trayAvailable := a.trayAvailable
	a.mu.RUnlock()
	syncInfo := a.syncStatusSnapshot()
	if revoked {
		syncInfo = syncStatus{}
	}
	serverAccessState := a.serverAccessState(syncInfo)
	a.mu.RLock()
	syncInitError := a.syncInitError
	a.mu.RUnlock()
	// Sync transport failures are described by SyncNote. Only clipboard
	// capture errors belong in LastError, which the UI labels as a
	// clipboard-listener failure.
	hubURL := cfg.Hub.URL
	if syncInfo.hubURL != "" {
		hubURL = syncInfo.hubURL
	}
	syncNote := "本机应用已就绪：剪贴板监听与历史保存在本机。要同步到其他设备，请在“设备”页配对局域网设备，或通过服务器远程接入。"
	if revoked {
		syncNote = "这台设备已从设备网络中移除。请重新获取配对码后再连接。"
	} else if syncInfo.paired {
		syncNote = syncInfo.note
	}
	if syncInitError != "" && !revoked {
		syncNote = "服务器接入暂时不可用，本机使用不受影响。"
	}

	ctx := context.Background()
	deviceID, err := a.store.EnsureDeviceID(ctx)
	if err != nil {
		return DesktopStatus{}, err
	}
	now := a.now()
	local := now.In(time.Local)
	dayStart := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, local.Location()).UnixMilli()
	counts, err := a.store.Counts(ctx, dayStart)
	if err != nil {
		return DesktopStatus{}, err
	}
	dayBoundaries := make([]int64, 8)
	for i := range dayBoundaries {
		dayBoundaries[i] = time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, local.Location()).
			AddDate(0, 0, i-6).UnixMilli()
	}
	dayTotals, err := a.store.CountsByDay(ctx, dayBoundaries)
	if err != nil {
		return DesktopStatus{}, err
	}
	dailyCounts := make([]DayCount, len(dayTotals))
	for i, total := range dayTotals {
		dailyCounts[i] = DayCount{DayStartMs: dayBoundaries[i], Count: total}
	}
	autostart, err := autostartEnabledFn()
	if err != nil && !autostartSupportedFn() {
		autostart = false
	}
	lanCandidates := a.lanCandidateIDs()
	lanDevices := a.lanCandidates()
	localOnly := syncInfo.paired && syncInfo.localOnly
	sendMask, recvMask, err := a.store.GetPermissionDefaults(ctx)
	if err != nil {
		return DesktopStatus{}, err
	}
	return DesktopStatus{
		Version:                version.Version,
		DeviceID:               deviceID,
		DeviceName:             cfg.Device.Name,
		Platform:               runtime.GOOS,
		Paired:                 syncInfo.paired,
		Revoked:                revoked,
		Online:                 syncInfo.online,
		Transport:              syncInfo.transport,
		Epoch:                  syncInfo.epoch,
		SyncAvailable:          syncInfo.available,
		Paused:                 paused,
		PausedUntilMs:          pausedUntil,
		ClipboardEnabled:       cfg.Clipboard.Enabled,
		ClipboardWatching:      watching,
		ClipboardPollMs:        cfg.Clipboard.PollIntervalMs,
		HistoryCount:           counts.Total,
		PinnedCount:            counts.Pinned,
		TodayCount:             counts.Today,
		TodayTextCount:         counts.TodayText,
		DailyCounts:            dailyCounts,
		LastCaptureMs:          counts.LastCapture,
		CapturesThisRun:        captures,
		SensitiveSkipped:       sensitive,
		AutostartEnabled:       autostart,
		AutostartSupported:     autostartSupportedFn(),
		TrayAvailable:          trayAvailable,
		ConfigPath:             a.configPath,
		DataDir:                cfg.Storage.Root,
		HubURL:                 hubURL,
		HubEnabled:             cfg.Hub.Enabled,
		LastError:              lastError,
		SyncNote:               syncNote,
		ReconnectPausedUntilMs: syncInfo.reconnectPausedUntilMs,
		LanCandidates:          lanCandidates,
		LocalOnly:              localOnly,
		LocalReady:             true,
		ServerAccessState:      serverAccessState,
		LanDevices:             lanDevices,
		SyncPermissions:        DesktopSyncPermissions{SendMask: int(sendMask), ReceiveMask: int(recvMask)},
	}, nil
}

// GetHistory returns newest-first local clipboard history without full text.
func (a *DesktopApp) GetHistory(query HistoryQuery) ([]HistoryEvent, error) {
	events, err := a.store.List(context.Background(), localstore.HistoryQuery{
		Query:      strings.TrimSpace(query.Query),
		Limit:      query.Limit,
		BeforeMs:   query.BeforeMs,
		PinnedOnly: query.PinnedOnly,
		Kind:       query.Kind, Origin: strings.TrimSpace(query.Origin),
		SinceMs: query.SinceMs, UntilMs: query.UntilMs,
		ExcludeSensitive: query.ExcludeSensitive,
	})
	if err != nil {
		return nil, err
	}
	return a.historyEventViews(context.Background(), events), nil
}

func toHistoryEvent(ev localstore.Event) HistoryEvent {
	return HistoryEvent{
		ID:            ev.ID,
		Kind:          ev.Kind,
		Preview:       ev.Preview,
		SizeBytes:     ev.SizeBytes,
		CreatedAtMs:   ev.CreatedAtMs,
		ReceivedAtMs:  ev.ReceivedAtMs,
		Pinned:        ev.Pinned,
		ApplyState:    ev.ApplyState,
		AppliedAtMs:   ev.AppliedAtMs,
		Origin:        ev.Origin,
		Seq:           ev.Seq,
		Local:         true,
		SentByUser:    ev.SentByUser,
		SentToDevice:  ev.SentToDevice,
		Sensitive:     ev.Sensitive,
		SensitiveRule: ev.SensitiveRule,
		DegradedFrom:  ev.DegradedFrom,
	}
}

// markEventSentByUser persists the explicit-send marker after a send path has
// already captured the clipboard event. A marker failure must not undo the
// send; the row simply keeps showing as local history.
func (a *DesktopApp) markEventSentByUser(ev *localstore.Event) {
	if err := a.store.MarkEventSentByUser(context.Background(), ev.ID); err != nil {
		log.Printf("necto: mark clipboard event sent by user: %v", err)
		return
	}
	ev.SentByUser = true
}

func toHistoryDetail(ev localstore.EventDetail) HistoryDetail {
	return HistoryDetail{HistoryEvent: toHistoryEvent(ev.Event), Text: ev.Text}
}

// GetEvent returns one full clipboard payload on demand.
func (a *DesktopApp) GetEvent(id string) (HistoryDetail, error) {
	ctx := context.Background()
	ev, err := a.store.GetEvent(ctx, id)
	if err != nil {
		return HistoryDetail{}, err
	}
	detail := toHistoryDetail(ev)
	if ev.Kind != int(protocol.KindText) {
		_, payload, contentErr := a.store.GetEventContent(ctx, id)
		if contentErr == nil && len(payload) > 0 {
			detail.ContentBase64 = base64.StdEncoding.EncodeToString(payload)
			if ev.Kind == int(protocol.KindFileList) {
				if list, listErr := filelist.Decode(payload); listErr == nil {
					localPaths, hasLocalPaths, _ := a.localFileListPaths(ctx, ev.ID)
					detail.Files = make([]HistoryFile, 0, len(list.Entries))
					for index, entry := range list.Entries {
						available := false
						if hasLocalPaths && index < len(localPaths) {
							if _, statErr := os.Stat(localPaths[index]); statErr == nil {
								available = true
							}
						}
						if rec, recErr := a.store.GetTransfer(ctx, entry.TransferID); recErr == nil &&
							rec.State == localstore.TransferDone && rec.LocalPath != "" {
							if _, statErr := os.Stat(rec.LocalPath); statErr == nil {
								available = true
							}
						}
						detail.Files = append(detail.Files, HistoryFile{
							Name: entry.Name, Size: entry.Size, Available: available,
						})
					}
				}
			}
		}
	}
	detail.DeliveryPeers = a.eventDeliveryPeers(id)
	return detail, nil
}

// SetPinned updates an event's pin flag.
func (a *DesktopApp) SetPinned(id string, pinned bool) (HistoryEvent, error) {
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		ev, err := rt.service.SetPinned(context.Background(), id, pinned)
		if err != nil {
			return HistoryEvent{}, err
		}
		a.notifyHistory()
		return toHistoryEvent(ev), nil
	}
	ev, err := a.store.SetPinned(context.Background(), id, pinned)
	if err != nil {
		return HistoryEvent{}, err
	}
	a.notifyHistory()
	return toHistoryEvent(ev), nil
}

// DeleteEvent removes one local clipboard event.
func (a *DesktopApp) DeleteEvent(id string) (bool, error) {
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		if err := rt.service.DeleteClipboardEvent(context.Background(), id); err != nil {
			return false, err
		}
		a.notifyHistory()
		return true, nil
	}
	if err := a.store.DeleteEvent(context.Background(), id); err != nil {
		return false, err
	}
	a.notifyHistory()
	return true, nil
}

// ShareEvent explicitly publishes a stored event, including sensitive local
// captures that were deliberately not auto-published at capture time. The
// decision applies only to this one send.
func (a *DesktopApp) ShareEvent(id string) (HistoryEvent, error) {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return HistoryEvent{}, errors.New("尚未连接同步服务，无法发送这条记录。")
	}
	detail, err := a.store.GetEvent(context.Background(), id)
	if err != nil {
		return HistoryEvent{}, err
	}
	if detail.Kind == int(protocol.KindFileList) {
		if _, localOnly, _ := a.localFileListPaths(context.Background(), id); localOnly {
			return HistoryEvent{}, errors.New("这是只保存在本机的文件列表记录，请重新复制文件后再发送。")
		}
	}
	if err := rt.service.RepublishEvent(context.Background(), id); err != nil {
		return HistoryEvent{}, err
	}
	a.markEventSentByUser(&detail.Event)
	a.notifyHistory()
	return toHistoryEvent(detail.Event), nil
}

// ClearHistory removes all unpinned local clipboard events.
func (a *DesktopApp) ClearHistory() (ClearResult, error) {
	removed, err := a.store.DeleteUnpinned(context.Background())
	if err != nil {
		return ClearResult{}, err
	}
	a.notifyHistory()
	return ClearResult{Removed: removed}, nil
}

// ApplyEvent writes a history item back to the OS clipboard. The clipboard
// operation and watcher state update are serialized so this application's own
// write never loops back into history as a new capture.
func (a *DesktopApp) ApplyEvent(id string) (HistoryEvent, error) {
	detail, err := a.store.GetEvent(context.Background(), id)
	if err != nil {
		return HistoryEvent{}, err
	}
	if detail.Kind == int(protocol.KindText) {
		a.clipMu.Lock()
		err = a.clipboard.WriteText(detail.Text)
		if err == nil {
			a.recordClipboardWriteLocked(detail.Text)
		}
		a.clipMu.Unlock()
	} else {
		rich, ok := a.clipboard.(platform.RichClipboard)
		if !ok {
			return HistoryEvent{}, fmt.Errorf("%w: history kind %d", platform.ErrClipboardUnsupported, detail.Kind)
		}
		kind, payload, contentErr := a.store.GetEventContent(context.Background(), id)
		if contentErr != nil {
			return HistoryEvent{}, contentErr
		}
		a.clipMu.Lock()
		if protocol.ClipKind(kind) == protocol.KindFileList {
			paths, listErr := a.resolveFileListPaths(context.Background(), id, payload)
			if listErr != nil {
				err = listErr
			} else {
				err = rich.WriteClip(platform.ClipContent{Kind: protocol.KindFileList, Files: paths})
				if err == nil {
					a.recordClipboardWriteLocked(strings.Join(paths, "\x00"))
				}
			}
		} else {
			err = rich.WriteClip(platform.ClipContent{Kind: protocol.ClipKind(kind), Payload: payload})
			if err == nil {
				a.recordClipboardWriteLocked(string(payload))
			}
		}
		a.clipMu.Unlock()
	}
	if err != nil {
		a.setLastError(err)
		return HistoryEvent{}, err
	}
	a.setLastError(nil)
	nowMs := a.now().UnixMilli()
	if err := a.store.MarkApplied(context.Background(), id, nowMs); err != nil {
		return HistoryEvent{}, err
	}
	a.notifyHistory()
	ev, err := a.store.GetEvent(context.Background(), id)
	if err != nil {
		return HistoryEvent{}, err
	}
	return toHistoryEvent(ev.Event), nil
}

// recordClipboardWriteLocked updates the watcher baseline to the revision this
// process just produced. clipMu must be held.
func (a *DesktopApp) recordClipboardWriteLocked(text string) {
	fp := fingerprint(text)
	a.mu.Lock()
	a.lastFingerprint = fp
	if revisioner, ok := a.clipboard.(platform.ClipboardRevisioner); ok {
		if rev := revisioner.Revision(); rev != 0 {
			a.lastRevision = rev
		}
	}
	a.clipboardBaseline = true
	a.mu.Unlock()
}

// SetPaused pauses or resumes all sync work: clipboard capture, the server
// connection, LAN peers and discovery. History and settings stay intact, and
// the app remains available in the tray.
func (a *DesktopApp) SetPaused(paused bool) (DesktopStatus, error) {
	a.clipMu.Lock()
	a.mu.Lock()
	oldPaused, oldUntil := a.paused, a.pausedUntilMs
	a.paused = paused
	a.pausedUntilMs = 0
	if a.pauseTimer != nil {
		a.pauseTimer.Stop()
		a.pauseTimer = nil
	}
	if !paused {
		a.clipboardBaseline = false
	}
	a.mu.Unlock()
	if err := a.persistPause(paused, 0); err != nil {
		a.mu.Lock()
		a.paused, a.pausedUntilMs = oldPaused, oldUntil
		a.mu.Unlock()
		a.clipMu.Unlock()
		return DesktopStatus{}, err
	}
	a.clipMu.Unlock()
	if paused && !oldPaused {
		a.suspendRuntimeForPause()
	} else if !paused && oldPaused {
		a.resumeRuntimeAfterPause()
	}
	a.notifyStatus()
	return a.GetStatus()
}

// PauseFor pauses all synchronization for minutes and auto-resumes on expiry.
func (a *DesktopApp) PauseFor(minutes int) (DesktopStatus, error) {
	if minutes <= 0 || minutes > 7*24*60 {
		return DesktopStatus{}, errors.New("暂停时长必须在 1 分钟到 7 天之间。")
	}
	until := a.now().Add(time.Duration(minutes) * time.Minute).UnixMilli()
	a.clipMu.Lock()
	a.mu.Lock()
	oldPaused, oldUntil := a.paused, a.pausedUntilMs
	a.paused = true
	a.pausedUntilMs = until
	if a.pauseTimer != nil {
		a.pauseTimer.Stop()
		a.pauseTimer = nil
	}
	a.mu.Unlock()
	if err := a.persistPause(true, until); err != nil {
		a.mu.Lock()
		a.paused, a.pausedUntilMs = oldPaused, oldUntil
		a.mu.Unlock()
		a.clipMu.Unlock()
		return DesktopStatus{}, err
	}
	a.clipMu.Unlock()
	if !oldPaused {
		a.suspendRuntimeForPause()
	}
	a.schedulePauseExpiry(until)
	a.notifyStatus()
	return a.GetStatus()
}

// PauseReconnect suppresses automatic server reconnects for the chosen
// duration. LAN sync keeps working while the server reconnect loop waits.
func (a *DesktopApp) PauseReconnect(minutes int) (DesktopStatus, error) {
	if minutes <= 0 || minutes > 7*24*60 {
		return DesktopStatus{}, errors.New("暂停自动重连时长必须在 1 分钟到 7 天之间。")
	}
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return DesktopStatus{}, errors.New("尚未连接同步服务，无法暂停自动重连。")
	}
	until := a.now().Add(time.Duration(minutes) * time.Minute).UnixMilli()
	rt.service.PauseReconnectUntil(until)
	if err := a.store.SetMeta(context.Background(), metaReconnectPaused, strconv.FormatInt(until, 10)); err != nil {
		rt.service.ResumeReconnect()
		return DesktopStatus{}, err
	}
	a.notifyStatus()
	return a.GetStatus()
}

// ResumeReconnect clears a reconnect pause and lets the sync loop retry now.
func (a *DesktopApp) ResumeReconnect() (DesktopStatus, error) {
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		rt.service.ResumeReconnect()
	}
	if err := a.store.SetMeta(context.Background(), metaReconnectPaused, "0"); err != nil {
		return DesktopStatus{}, err
	}
	a.notifyStatus()
	return a.GetStatus()
}

// GetSettings returns the editable settings and their current OS status.
func (a *DesktopApp) GetSettings() (DesktopSettings, error) {
	a.mu.RLock()
	cfg := a.cfg
	a.mu.RUnlock()
	autostart, err := autostartEnabledFn()
	if err != nil && !autostartSupportedFn() {
		autostart = false
	}
	defaultDownloadDir := config.DefaultDownloadDir()
	downloadDir := cfg.File.DownloadDir
	if strings.TrimSpace(downloadDir) == "" {
		downloadDir = defaultDownloadDir
	}
	spoolReport, _ := a.spoolReport(context.Background())
	return DesktopSettings{
		DeviceName:             cfg.Device.Name,
		ClipboardEnabled:       cfg.Clipboard.Enabled,
		PollIntervalMs:         cfg.Clipboard.PollIntervalMs,
		AutostartEnabled:       autostart,
		AutostartSupported:     autostartSupportedFn(),
		DownloadDir:            downloadDir,
		DefaultDownloadDir:     defaultDownloadDir,
		ConfigPath:             a.configPath,
		DataDir:                cfg.Storage.Root,
		HubURL:                 cfg.Hub.URL,
		HubEnabled:             cfg.Hub.Enabled,
		RetainDays:             cfg.Retention.ClipMaxAgeDays,
		RetainItems:            cfg.Retention.ClipMaxItems,
		AutoApplyMaxAgeMinutes: cfg.Clipboard.AutoApplyMaxAgeMinutes,
		MaxConcurrentIncoming:  cfg.File.MaxConcurrentIncoming,
		MaxConcurrentOutgoing:  cfg.File.MaxConcurrentOutgoing,
		MaxFileBytes:           cfg.File.MaxFileBytes,
		UploadPolicy:           cfg.File.UploadPolicy,
		AutoAccept:             cfg.File.AutoAccept,
		CatchUpEnabled:         a.catchUpEnabled(context.Background()),
		FileRetryCount:         a.fileRetryCount(context.Background()),
		SpoolMaxBytes:          cfg.File.SpoolMaxBytes,
		SpoolTTLHours:          cfg.File.SpoolTTLHours,
		SpoolUsedBytes:         spoolReport.UsedBytes,
		SpoolReclaimableBytes:  spoolReport.ReclaimableBytes,
		SpoolLastCleanupMs:     spoolReport.LastCleanupMs,
		SpoolOverLimit:         spoolReport.OverLimit,
	}, nil
}

func (a *DesktopApp) catchUpEnabled(ctx context.Context) bool {
	raw, ok, err := a.store.GetMeta(ctx, metaSyncCatchUp)
	if err != nil || !ok {
		return true
	}
	return raw != "0" && raw != "false"
}

func (a *DesktopApp) fileRetryCount(ctx context.Context) int {
	raw, ok, err := a.store.GetMeta(ctx, metaFileRetryCount)
	if err != nil || !ok {
		return 5
	}
	value, parseErr := strconv.Atoi(strings.TrimSpace(raw))
	if parseErr != nil {
		return 5
	}
	if value < 0 {
		return 0
	}
	if value > 20 {
		return 20
	}
	return value
}

// UpdateSettings validates and persists the editable subset of necto.toml,
// then applies it live. Comments and unrelated keys in necto.toml are kept.
func (a *DesktopApp) UpdateSettings(input SettingsUpdate) (DesktopSettings, error) {
	name := strings.TrimSpace(input.DeviceName)
	if name == "" {
		return DesktopSettings{}, errors.New("设备名称不能为空")
	}
	if utf8.RuneCountInString(name) > 120 {
		return DesktopSettings{}, errors.New("设备名称不能超过 120 个字符")
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return DesktopSettings{}, errors.New("设备名称不能包含控制字符")
		}
	}
	if input.PollIntervalMs < 300 || input.PollIntervalMs > 2000 {
		return DesktopSettings{}, errors.New("剪贴板检查间隔必须在 300 到 2000 毫秒之间。")
	}
	if input.AutoApplyMaxAgeMinutes < 0 || input.AutoApplyMaxAgeMinutes > 7*24*60 {
		return DesktopSettings{}, errors.New("剪贴板自动应用时长必须在 0 到 10080 分钟之间。")
	}
	if input.RetainDays != nil && (*input.RetainDays < 0 || *input.RetainDays > 3650) {
		return DesktopSettings{}, errors.New("保留天数需要在 0 到 3650 之间（0 表示不限制）。")
	}
	if input.RetainItems != nil && (*input.RetainItems < 0 || *input.RetainItems > 50000) {
		return DesktopSettings{}, errors.New("条目上限需要在 0 到 50000 之间（0 表示不限制）。")
	}
	if input.MaxConcurrentIncoming < 0 || input.MaxConcurrentIncoming > 32 {
		return DesktopSettings{}, errors.New("同时接收文件数必须在 0 到 32 之间。")
	}
	if input.MaxConcurrentOutgoing != nil && (*input.MaxConcurrentOutgoing < 0 || *input.MaxConcurrentOutgoing > 32) {
		return DesktopSettings{}, errors.New("同时发送文件数必须在 0 到 32 之间。")
	}
	if input.MaxFileBytes != nil && *input.MaxFileBytes < 0 {
		return DesktopSettings{}, errors.New("接收文件大小上限不能为负数。")
	}
	if input.UploadPolicy != nil && *input.UploadPolicy != "eager" && *input.UploadPolicy != "lazy" {
		return DesktopSettings{}, errors.New("共享组上传策略必须是 eager 或 lazy。")
	}
	downloadDir := strings.TrimSpace(input.DownloadDir)
	if downloadDir == "" {
		downloadDir = config.DefaultDownloadDir()
	}
	if downloadDir == "" || !filepath.IsAbs(downloadDir) {
		return DesktopSettings{}, errors.New("接收文件保存位置必须是绝对路径。")
	}
	downloadDir = filepath.Clean(downloadDir)
	if err := os.MkdirAll(downloadDir, 0o700); err != nil {
		return DesktopSettings{}, fmt.Errorf("无法创建接收文件保存位置：%w", err)
	}
	if info, err := os.Stat(downloadDir); err != nil {
		return DesktopSettings{}, fmt.Errorf("无法读取接收文件保存位置：%w", err)
	} else if !info.IsDir() {
		return DesktopSettings{}, errors.New("接收文件保存位置不是文件夹。")
	}

	a.mu.RLock()
	oldCfg := a.cfg
	a.mu.RUnlock()
	retainDays := oldCfg.Retention.ClipMaxAgeDays
	if input.RetainDays != nil {
		retainDays = *input.RetainDays
	}
	retainItems := oldCfg.Retention.ClipMaxItems
	if input.RetainItems != nil {
		retainItems = *input.RetainItems
	}
	maxOutgoing := oldCfg.File.MaxConcurrentOutgoing
	if input.MaxConcurrentOutgoing != nil {
		maxOutgoing = *input.MaxConcurrentOutgoing
	}
	maxFileBytes := oldCfg.File.MaxFileBytes
	if input.MaxFileBytes != nil {
		maxFileBytes = *input.MaxFileBytes
	}
	uploadPolicy := oldCfg.File.UploadPolicy
	if input.UploadPolicy != nil {
		uploadPolicy = *input.UploadPolicy
	}
	autoAccept := oldCfg.File.AutoAccept
	if input.AutoAccept != nil {
		autoAccept = *input.AutoAccept
	}
	spoolChanged := input.SpoolMaxBytes != nil || input.SpoolTTLHours != nil
	if spoolChanged {
		next := a.currentSpoolSettings()
		if input.SpoolMaxBytes != nil {
			next.MaxBytes = *input.SpoolMaxBytes
		}
		if input.SpoolTTLHours != nil {
			next.TTLHours = *input.SpoolTTLHours
		}
		normalized, err := next.Validate()
		if err != nil {
			return DesktopSettings{}, err
		}
		if err := a.persistSpoolSettings(normalized); err != nil {
			return DesktopSettings{}, err
		}
	}
	previousAutostart, _ := autostartEnabledFn()
	autostartChanged := false
	if input.AutostartEnabled != previousAutostart {
		if input.AutostartEnabled && !autostartSupportedFn() {
			return DesktopSettings{}, errors.New("当前平台暂不支持登录后自动启动设置。")
		}
		if err := setAutostartFn(input.AutostartEnabled); err != nil {
			return DesktopSettings{}, err
		}
		autostartChanged = true
	}
	revertAutostart := func() {
		if autostartChanged {
			_ = setAutostartFn(previousAutostart)
		}
	}
	err := config.UpdateFile(a.configPath,
		config.Value{Section: "device", Key: "name", Value: config.QuoteTOML(name)},
		config.Value{Section: "clipboard", Key: "enabled", Value: strconv.FormatBool(input.ClipboardEnabled)},
		config.Value{Section: "clipboard", Key: "poll_interval_ms", Value: strconv.Itoa(input.PollIntervalMs)},
		config.Value{Section: "clipboard", Key: "auto_apply_max_age_minutes", Value: strconv.Itoa(input.AutoApplyMaxAgeMinutes)},
		config.Value{Section: "file", Key: "download_dir", Value: config.QuoteTOML(downloadDir)},
		config.Value{Section: "file", Key: "max_concurrent_incoming", Value: strconv.Itoa(input.MaxConcurrentIncoming)},
		config.Value{Section: "file", Key: "max_concurrent_outgoing", Value: strconv.Itoa(maxOutgoing)},
		config.Value{Section: "file", Key: "max_file_bytes", Value: strconv.FormatInt(maxFileBytes, 10)},
		config.Value{Section: "file", Key: "upload_policy", Value: config.QuoteTOML(uploadPolicy)},
		config.Value{Section: "file", Key: "auto_accept", Value: strconv.FormatBool(autoAccept)},
		config.Value{Section: "retention", Key: "clip_max_age_days", Value: strconv.Itoa(retainDays)},
		config.Value{Section: "retention", Key: "clip_max_items", Value: strconv.Itoa(retainItems)},
	)
	if err != nil {
		revertAutostart()
		return DesktopSettings{}, err
	}
	if input.CatchUpEnabled != nil {
		value := "1"
		if !*input.CatchUpEnabled {
			value = "0"
		}
		if err := a.store.SetMeta(context.Background(), metaSyncCatchUp, value); err != nil {
			revertAutostart()
			return DesktopSettings{}, err
		}
	}
	if input.FileRetryCount != nil {
		if *input.FileRetryCount < 0 || *input.FileRetryCount > 20 {
			revertAutostart()
			return DesktopSettings{}, errors.New("文件发送重试次数必须在 0 到 20 之间。")
		}
		value := strconv.Itoa(*input.FileRetryCount)
		if err := a.store.SetMeta(context.Background(), metaFileRetryCount, value); err != nil {
			revertAutostart()
			return DesktopSettings{}, err
		}
	}
	newCfg, warnings, err := config.LoadDesktop(a.configPath, true)
	if err != nil {
		revertAutostart()
		return DesktopSettings{}, err
	}
	for _, warning := range warnings {
		log.Printf("necto: config warning: %s", warning)
	}

	a.mu.Lock()
	a.cfg = newCfg
	a.mu.Unlock()
	if oldCfg.Retention.ClipMaxAgeDays != newCfg.Retention.ClipMaxAgeDays ||
		oldCfg.Retention.ClipMaxItems != newCfg.Retention.ClipMaxItems {
		if _, err := a.store.Prune(
			context.Background(),
			a.now().UnixMilli(),
			newCfg.Retention.ClipMaxAgeDays,
			newCfg.Retention.ClipMaxItems,
		); err != nil {
			a.setLastError(err)
		} else {
			a.setLastError(nil)
			a.notifyHistory()
		}
	}
	if oldCfg.Device.Name != newCfg.Device.Name {
		if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
			if err := rt.service.SetDeviceName(newCfg.Device.Name); err != nil {
				log.Printf("necto: announce device name failed: %v", err)
			}
		}
	}
	if oldCfg.Clipboard.Enabled != newCfg.Clipboard.Enabled ||
		oldCfg.Clipboard.PollIntervalMs != newCfg.Clipboard.PollIntervalMs {
		a.restartWatcher()
	}
	if oldCfg.File.DownloadDir != newCfg.File.DownloadDir {
		if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
			rt.service.SetDownloadDir(newCfg.File.DownloadDir)
		}
	}
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		if input.CatchUpEnabled != nil {
			rt.service.SetCatchUpEnabled(*input.CatchUpEnabled)
		}
		if input.FileRetryCount != nil {
			rt.service.SetFileRetryCount(*input.FileRetryCount)
		}
		if oldCfg.Clipboard.AutoApplyMaxAgeMinutes != newCfg.Clipboard.AutoApplyMaxAgeMinutes {
			rt.service.SetAutoApplyMaxAge(time.Duration(newCfg.Clipboard.AutoApplyMaxAgeMinutes) * time.Minute)
		}
		if oldCfg.File.MaxConcurrentIncoming != newCfg.File.MaxConcurrentIncoming {
			rt.service.SetMaxConcurrentIncomingFiles(newCfg.File.MaxConcurrentIncoming)
		}
		if oldCfg.File.MaxConcurrentOutgoing != newCfg.File.MaxConcurrentOutgoing {
			rt.service.SetMaxConcurrentOutgoingFiles(newCfg.File.MaxConcurrentOutgoing)
		}
		if oldCfg.File.MaxFileBytes != newCfg.File.MaxFileBytes {
			rt.service.SetMaxFileBytes(newCfg.File.MaxFileBytes)
		}
		if oldCfg.File.UploadPolicy != newCfg.File.UploadPolicy {
			_ = rt.service.SetUploadPolicy(newCfg.File.UploadPolicy)
		}
		if oldCfg.File.AutoAccept != newCfg.File.AutoAccept {
			rt.service.SetAutoAcceptFiles(newCfg.File.AutoAccept)
		}
	}
	if spoolChanged {
		if _, err := a.CleanupStorage(); err != nil {
			return DesktopSettings{}, err
		}
	}
	a.notifyStatus()
	return a.GetSettings()
}

// ChooseDownloadDirectory opens the native directory picker. An empty string
// means the user cancelled; saving the returned path is handled by the regular
// UpdateSettings flow, including validation and immediate service re-targeting.
func (a *DesktopApp) ChooseDownloadDirectory() (string, error) {
	ctx := a.wailsCtx
	if ctx == nil {
		return "", errors.New("桌面窗口尚未就绪")
	}
	a.mu.RLock()
	current := a.cfg.File.DownloadDir
	a.mu.RUnlock()
	if current == "" {
		current = config.DefaultDownloadDir()
	}
	return wailsruntime.OpenDirectoryDialog(ctx, wailsruntime.OpenDialogOptions{
		Title:            "选择 Necto 接收文件的保存目录",
		DefaultDirectory: current,
	})
}

func fingerprint(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

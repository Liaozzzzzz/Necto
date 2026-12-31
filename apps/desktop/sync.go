//go:build windows || darwin

package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/filelist"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/platform"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/service"
	"github.com/liaozzzzzz/necto/core/version"
)

// desktopSync owns the optional device-side sync engine. Without a hub binding
// the desktop remains the local-only clipboard history shell.
type desktopSync struct {
	keyStore *keystore.Store
	identity *identity.Identity
	service  *service.Service
	binding  localstore.HubBinding
	// localOnly is true when this device has no shared group and syncs only
	// through local-pair groups.
	localOnly bool

	mu      sync.Mutex
	started bool
	closed  bool
	cancel  context.CancelFunc
	done    chan struct{}
}

// ensureLocalIdentity creates or loads the stable desktop identity and binds
// its derived DeviceId into the local store. It runs before optional hub sync
// initialization so a first-time user can pair from the UI without a random
// legacy id blocking BindDeviceID.
func (a *DesktopApp) ensureLocalIdentity(ctx context.Context) error {
	root := a.cfg.Storage.Root
	ks, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		return fmt.Errorf("open desktop keystore: %w", err)
	}
	defer ks.Close()
	id, _, err := ks.LoadOrCreateIdentity(ctx, rand.Reader)
	if err != nil {
		return fmt.Errorf("load desktop identity: %w", err)
	}
	defer id.Wipe()
	if _, err := a.store.BindDeviceID(ctx, id.DeviceID); err != nil {
		return fmt.Errorf("bind desktop device id: %w", err)
	}
	return nil
}

// initSync wires the sync engine only when the local store has a persisted hub
// binding (normally written by pairing) and the hub is enabled. The KEK is an
// explicitly local keyfile until OS keystore adapters replace it.
func (a *DesktopApp) initSync(ctx context.Context) error {
	a.mu.RLock()
	revoked := a.revoked
	hubEnabled := a.cfg.Hub.Enabled
	a.mu.RUnlock()
	if revoked {
		return nil
	}
	a.mu.Lock()
	a.syncInitError = ""
	a.mu.Unlock()
	allGroups, err := a.store.ListGroups(ctx, true)
	if err != nil {
		return err
	}
	var activeGroups []localstore.Group
	var binding localstore.HubBinding
	foundShared, localOnly := false, false
	nowMs := a.now().UnixMilli()
	for _, g := range allGroups {
		// Pending local groups are invitation targets until the second device
		// is admitted. They still need a runtime (to issue that invitation) but
		// do not fan out or appear as active GroupContexts.
		if g.State != localstore.GroupActive && g.State != localstore.GroupPending {
			continue
		}
		if g.State == localstore.GroupPending && g.PendingExpiresAtMs > 0 && g.PendingExpiresAtMs <= nowMs {
			continue
		}
		if g.Kind == localstore.GroupShared && !hubEnabled {
			continue
		}
		activeGroups = append(activeGroups, g)
		if g.Kind == localstore.GroupShared && !foundShared && len(g.HubDeviceID) == 16 {
			binding = localstore.HubBinding{URL: g.HubURL, QUICURL: g.HubQUICURL,
				DeviceID: g.HubDeviceID, IDPub: g.HubIDPub, GroupID: g.GroupID}
			foundShared = true
		}
	}
	if len(activeGroups) == 0 {
		return nil
	}
	if !foundShared {
		localOnly = true
		first := activeGroups[0]
		for _, g := range activeGroups {
			if g.Kind == localstore.GroupLocalPair {
				first = g
				break
			}
		}
		binding = localstore.HubBinding{GroupID: first.GroupID}
	}
	// LAN discovery is the P0 zero-config path: if this binding predates the
	// QUIC endpoint (or nectod moved address), look the hub up by its pinned
	// device id before dialing. Discovery is only a hint; the QUIC handshake
	// still pins the expected Ed25519 identity.
	if binding.QUICURL == "" && a.cfg.Network.MDNS && !localOnly {
		discoverCtx, cancelDiscover := context.WithTimeout(ctx, 900*time.Millisecond)
		entry, discoverErr := discovery.ResolveService(discoverCtx, hex.EncodeToString(binding.DeviceID), a.cfg.Network.MDNSName, 900*time.Millisecond)
		cancelDiscover()
		if discoverErr == nil && entry.Address != "" {
			binding.QUICURL = "quic://" + entry.Address
			_ = a.store.SaveSharedGroup(ctx, binding.AsGroup())
		}
	}
	root := a.cfg.Storage.Root
	diag := openSyncDiagnosticLog(root)
	diag.write("event=start version=%s revision=%s hub=%q quic=%q",
		version.Version, localBuildRevision(), binding.URL, binding.QUICURL)
	ks, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		return fmt.Errorf("open desktop keystore: %w", err)
	}
	cleanup := true
	var id *identity.Identity
	defer func() {
		if cleanup {
			if id != nil {
				id.Wipe()
			}
			_ = ks.Close()
		}
	}()
	id, err = ks.LoadIdentity(ctx)
	if err != nil {
		if errors.Is(err, keystore.ErrIdentityNotFound) {
			return errors.New("缺少本机设备身份，请重新配对这台设备。")
		}
		return fmt.Errorf("load desktop identity: %w", err)
	}
	if _, err := a.store.BindDeviceID(ctx, id.DeviceID); err != nil {
		return fmt.Errorf("bind desktop device id: %w", err)
	}
	keys := make(service.GroupKeyRing)
	var epoch uint32
	for _, g := range activeGroups {
		entries, err := ks.LoadGroupKeys(ctx, g.GroupID)
		if err != nil {
			return fmt.Errorf("读取本机设备网络密钥失败：%w", err)
		}
		if len(entries) == 0 {
			return errors.New("找不到该设备网络的密钥，请重新配对这台设备。")
		}
		groupHex := hex.EncodeToString(g.GroupID)
		if keys[groupHex] == nil {
			keys[groupHex] = make(map[uint32][]byte)
		}
		for _, entry := range entries {
			keys[groupHex][entry.Epoch] = entry.Key
			if g.Kind == localstore.GroupShared && entry.Epoch > epoch {
				epoch = entry.Epoch
			}
		}
	}
	chunks, err := cas.Open(filepath.Join(root, "chunks"))
	if err != nil {
		return fmt.Errorf("open desktop chunk store: %w", err)
	}
	downloadDir := a.cfg.File.DownloadDir
	if downloadDir == "" {
		downloadDir = config.DefaultDownloadDir()
	}
	if downloadDir == "" {
		return errors.New("无法确定系统默认的接收文件保存位置，请在设置中指定。")
	}
	folderOpts, err := service.FoldersFromConfig(a.cfg.Folders)
	if err != nil {
		return err
	}
	_, lazyFileClipboard := a.clipboard.(platform.LazyFileClipboard)
	var onLazyFileList func(context.Context, string, []service.LazyFileListEntry) error
	if lazyFileClipboard {
		onLazyFileList = a.applyLazyFileList
	}
	svc, err := service.New(ctx, service.Options{
		Store: a.store, Identity: id, Keys: keys, KeyStore: ks,
		ChunkStore: chunks, DownloadDir: downloadDir, AutoAcceptFiles: a.cfg.File.AutoAccept,
		AutoApplyMaxAge:            time.Duration(a.cfg.Clipboard.AutoApplyMaxAgeMinutes) * time.Minute,
		MaxConcurrentIncomingFiles: a.cfg.File.MaxConcurrentIncoming,
		MaxConcurrentOutgoingFiles: a.cfg.File.MaxConcurrentOutgoing,
		MaxFileBytes:               a.cfg.File.MaxFileBytes,
		UploadPolicy:               a.cfg.File.UploadPolicy,
		Folders:                    folderOpts,
		TrashDays:                  a.cfg.Retention.TrashDays,
		VersionRetentionDays:       a.cfg.Retention.VersionDays,
		OnFoldersChanged: func() {
			a.emit("folders:changed", nil)
		},
		RelayListener:         true,
		KeyEpochRetentionDays: a.cfg.Retention.KeyEpochRetentionDays,
		RotateIntervalDays:    a.cfg.Security.RotateIntervalDays,
		Hub: service.HubConfig{
			URL: binding.URL, QUICURL: binding.QUICURL, DeviceID: binding.DeviceID,
			Ed25519Public: binding.IDPub, GroupID: binding.GroupID, Epoch: epoch,
		},
		DeviceName: a.cfg.Device.Name, Platform: localPlatform(), FileRetryCount: a.fileRetryCount(ctx),
		FileTargetTTL:     time.Duration(a.cfg.File.SpoolTTLHours) * time.Hour,
		ApplyText:         a.applyRemoteText,
		ApplyClip:         a.applyRemoteClip,
		ApplyFileList:     a.applyRemoteFileList,
		MaxBlobBytes:      a.cfg.Clipboard.MaxCaptureBytes,
		LazyFileClipboard: lazyFileClipboard,
		OnLazyFileList:    onLazyFileList,
		OnEvent: func(localstore.Event) {
			a.notifyHistory()
		},
		OnDeliveryChanged: a.notifyDeliveryChanged,
		OnClipControl: func() {
			a.notifyHistory()
		},
		OnPeersChanged: func() {
			// PairConfirm promotes the invitation-only local group to active;
			// start the work that was intentionally withheld while pending.
			a.mu.RLock()
			wailsCtx := a.wailsCtx
			a.mu.RUnlock()
			a.startActiveGroupRuntime(wailsCtx)
			a.notifyStatus()
			a.emit(eventDevicesChanged, nil)
			a.kickLanFallback()
		},
		OnSelfRevoked: func() {
			rt := a.syncRT.Load()
			if rt == nil || rt.service == nil {
				return
			}
			// A local-pair leave removes only that group. Other local groups
			// (and any shared group) keep running. If the last access was a
			// local pair, this is not a server revocation: drop the empty
			// runtime and keep the local application available.
			if len(rt.service.GroupIDs()) > 0 {
				a.syncRT.Store(rt)
				a.notifyStatus()
				a.emit(eventDevicesChanged, nil)
				return
			}
			a.handleLastLocalAccessGone(rt)
		},
		OnConnectionChanged: func(ev service.ConnectionEvent) {
			diag.connection(ev)
			a.notifyStatus()
			a.kickLanFallback()
			if ev.Connected {
				go func() {
					if _, err := a.CleanupStorage(); err != nil {
						log.Printf("necto: reconnect spool cleanup failed: %v", err)
					}
				}()
			}
		},
		OnTransferChanged: a.notifyTransferChanged,
		OnNotification:    a.queueNotification,
		LANAvailable:      a.hasLANRouteTo,
		LANFileEndpoint:   a.hasLANFileEndpoint,
		SpoolCanAdmit:     a.spoolCanAdmit,
		RetryMin:          2 * time.Second, RetryMax: 5 * time.Minute,
	})
	if err != nil {
		return fmt.Errorf("create desktop sync service: %w", err)
	}
	svc.SetCatchUpEnabled(a.catchUpEnabled(ctx))
	a.syncRT.Store(&desktopSync{
		keyStore: ks, identity: id, service: svc, binding: binding, localOnly: localOnly,
	})
	cleanup = false
	return nil
}

// startActiveGroupRuntime starts the background work that is only valid once
// at least one group has been activated. Pending local groups are excluded.
// It is idempotent and runs again when the first local pair is confirmed.
func (a *DesktopApp) startActiveGroupRuntime(ctx context.Context) {
	if a.isPaused() || a.syncRT.Load() == nil || !a.hasActiveGroup() {
		return
	}
	a.startWatcher()
	a.startSync()
	if ctx == nil {
		ctx = context.Background()
	}
	a.startLanFallbackWorker(ctx)
}

func (a *DesktopApp) startSync() {
	rt := a.syncRT.Load()
	if a.isPaused() || rt == nil || rt.service == nil || !a.hasActiveGroup() {
		return
	}
	rt.mu.Lock()
	if rt.started || rt.closed {
		rt.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	rt.started, rt.cancel, rt.done = true, cancel, done
	rt.mu.Unlock()
	go func() {
		defer close(done)
		err := rt.service.Run(ctx)
		if errors.Is(err, service.ErrRevoked) {
			a.handleRevokedSync(rt, err)
			return
		}
		if err != nil {
			a.setLastError(err)
		}
		a.emit(eventStatusChanged, nil)
	}()
}

// handleLastLocalAccessGone is the local-pair counterpart of a server
// revocation. It tears down the now-empty access runtime, without marking the
// device as server-revoked or touching local history and the clipboard watcher.
func (a *DesktopApp) handleLastLocalAccessGone(rt *desktopSync) {
	if rt == nil {
		return
	}
	rt.mu.Lock()
	cancel := rt.cancel
	rt.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	a.mu.RLock()
	wailsCtx := a.wailsCtx
	a.mu.RUnlock()
	a.notifyStatus()
	a.emit(eventDevicesChanged, nil)
	go func() {
		time.Sleep(50 * time.Millisecond)
		a.stopSync()
		a.syncRT.Store(nil)
		a.startPairedRuntime(wailsCtx)
		a.notifyStatus()
		a.emit(eventDevicesChanged, nil)
	}()
}

// handleRevokedSync removes only the access that was revoked. A server revoke
// removes the shared group and its keys; local-pair groups, local history and
// the clipboard watcher keep working. It is called from the sync goroutine
// after Run returns, so waits on that goroutine must happen asynchronously.
func (a *DesktopApp) handleRevokedSync(rt *desktopSync, cause error) {
	ctx := context.Background()
	log.Printf("necto: access revoked: %v", cause)
	a.stopLanDiscovery()
	a.stopLanPeerServer()
	a.stopLanFallbackWorker()
	// Revocation is group-scoped: only the shared group is removed. Local-pair
	// groups keep working and keep their history.
	shared, hadShared, sharedErr := a.store.SharedGroup(ctx, false)
	if sharedErr != nil {
		log.Printf("necto: read shared group on revoke: %v", sharedErr)
	}
	if hadShared && rt.keyStore != nil {
		if _, err := rt.keyStore.DeleteGroupKeys(ctx, shared.GroupID); err != nil {
			log.Printf("necto: delete revoked group keys: %v", err)
		}
	}
	if hadShared {
		if err := a.store.DeleteGroup(ctx, shared.GroupID); err != nil {
			log.Printf("necto: delete revoked shared group: %v", err)
		}
	}
	if err := a.store.DeleteSharedGroups(ctx); err != nil && !hadShared {
		log.Printf("necto: clear revoked hub binding: %v", err)
	}
	if rt.service != nil {
		_ = rt.service.RefreshGroups(ctx)
	}
	remaining, _ := a.store.ListGroups(ctx, true)
	remainingActive := 0
	for _, g := range remaining {
		if g.State == localstore.GroupActive || g.State == localstore.GroupPending {
			remainingActive++
		}
	}
	a.mu.RLock()
	wailsCtx := a.wailsCtx
	a.mu.RUnlock()
	if remainingActive > 0 {
		// The shared group is gone but local-pair groups remain usable. Rebuild
		// the runtime in local-only mode instead of marking the device revoked.
		rt.mu.Lock()
		cancel := rt.cancel
		rt.mu.Unlock()
		if cancel != nil {
			cancel()
		}
		a.mu.Lock()
		a.revoked = false
		a.lastError = ""
		a.mu.Unlock()
		a.notifyStatus()
		a.emit(eventDevicesChanged, nil)
		go func() {
			time.Sleep(50 * time.Millisecond)
			a.stopSync()
			if err := a.initSync(context.Background()); err != nil {
				log.Printf("necto: restart local-only runtime failed: %v", err)
				return
			}
			a.startPairedRuntime(wailsCtx)
			a.notifyStatus()
			a.emit(eventDevicesChanged, nil)
		}()
		return
	}
	if err := a.store.SetMeta(ctx, metaHubRevoked, "1"); err != nil {
		log.Printf("necto: persist revoked state: %v", err)
	}
	rt.mu.Lock()
	cancel := rt.cancel
	rt.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	a.mu.Lock()
	a.revoked = true
	a.lastError = ""
	a.mu.Unlock()
	a.notifyStatus()
	a.emit(eventDevicesChanged, nil)
	// No access remains. Drop the runtime (so the unpaired LAN listener can
	// take over), but keep the local core and clipboard watcher alive so the
	// desktop remains a usable local application and can pair again.
	go func() {
		time.Sleep(50 * time.Millisecond)
		a.stopSync()
		a.syncRT.Store(nil)
		a.startPairedRuntime(wailsCtx)
		a.notifyStatus()
		a.emit(eventDevicesChanged, nil)
	}()
}

func (a *DesktopApp) stopSync() {
	rt := a.syncRT.Load()
	if rt == nil {
		return
	}
	rt.mu.Lock()
	if rt.closed {
		rt.mu.Unlock()
		return
	}
	rt.closed = true
	cancel, done := rt.cancel, rt.done
	svc, ks, id := rt.service, rt.keyStore, rt.identity
	rt.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if svc != nil {
		_ = svc.Close()
	}
	if done != nil {
		select {
		case <-done:
		case <-time.After(3 * time.Second):
		}
	}
	if ks != nil {
		_ = ks.Close()
	}
	if id != nil {
		id.Wipe()
	}
}

// captureText inserts a local history event and, when sync is configured,
// enqueues the corresponding signed/encrypted ClipPut envelope. Storage of the
// local event happens before the outbox write so an offline hub cannot lose
// the user's capture.
func (a *DesktopApp) captureText(ctx context.Context, text string, nowMs int64, flags localstore.ContentFlags, publish bool) (localstore.Event, error) {
	ev, err := a.store.InsertTextWithFlags(ctx, text, nowMs, flags)
	if err != nil {
		return ev, err
	}
	if !publish {
		return ev, nil
	}
	rt := a.syncRT.Load()
	if rt != nil && rt.service != nil {
		preview := ev.Preview
		if err := rt.service.PublishCapturedClip(ctx, ev, service.CapturedClip{
			Kind: protocol.KindText, Payload: []byte(text), Preview: &preview,
			Sensitive: flags.Sensitive,
		}); err != nil {
			// The local capture has already committed. A group/queue failure
			// must not turn the user's successful local history write into a
			// clipboard capture error.
			log.Printf("necto: local capture saved but access fan-out failed: %v", err)
			return ev, nil
		}
		a.kickLanFallback()
	}
	return ev, nil
}

// captureRich inserts a local HTML/RTF/PNG capture and publishes the same
// kind/payload to sync. preview is typically the clipboard's plain-text
// fallback; an empty preview gets a readable kind label in local history.
func (a *DesktopApp) captureRich(ctx context.Context, kind protocol.ClipKind, payload []byte, preview, mime string, nowMs int64, flags localstore.ContentFlags, publish bool) (localstore.Event, error) {
	normalized, err := clipboard.Normalize(uint8(kind), payload)
	if err != nil {
		return localstore.Event{}, err
	}
	payload = normalized
	ev, err := a.store.InsertContentWithFlags(ctx, int(kind), payload, preview, nowMs, flags)
	if err != nil {
		return ev, err
	}
	if !publish {
		return ev, nil
	}
	rt := a.syncRT.Load()
	if rt != nil && rt.service != nil {
		var previewPtr, mimePtr *string
		if preview != "" {
			p := preview
			previewPtr = &p
		}
		if mime != "" {
			m := mime
			mimePtr = &m
		}
		if err := rt.service.PublishCapturedClip(ctx, ev, service.CapturedClip{
			Kind: kind, Payload: payload, Preview: previewPtr, Mime: mimePtr,
			Sensitive: flags.Sensitive,
		}); err != nil {
			log.Printf("necto: local rich capture saved but access fan-out failed: %v", err)
			return ev, nil
		}
		a.kickLanFallback()
	}
	return ev, nil
}

// captureFileList publishes the OS file-list clipboard through the normal
// file transfer pipeline (durable progress/cancel) and then a kind=4 ClipPut.
func (a *DesktopApp) captureFileList(ctx context.Context, paths []string, nowMs int64) (localstore.Event, error) {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil || !a.hasActiveGroup() {
		return a.captureLocalFileList(ctx, paths, nowMs)
	}
	_ = nowMs // the service uses its own clock for the listed file transfers
	ev, err := rt.service.PublishCapturedFileList(ctx, paths)
	if err != nil {
		// Keep the local history write; the access fan-out can be retried by a
		// later explicit send. Do not turn it into a failed clipboard capture.
		log.Printf("necto: file-list publish failed, keeping local-only history: %v", err)
		return a.captureLocalFileList(ctx, paths, nowMs)
	}
	return ev, nil
}

// applyRemoteText is the service.ApplyText hook. It uses the same clipboard
// serialization and watcher-baseline update as ApplyEvent, so the resulting
// changeCount never loops back as a newly captured local event.
func (a *DesktopApp) applyRemoteText(_ context.Context, text string) error {
	a.clipMu.Lock()
	defer a.clipMu.Unlock()
	if err := a.clipboard.WriteText(text); err != nil {
		return err
	}
	a.recordClipboardWriteLocked(text)
	return nil
}

// applyRemoteClip applies verified HTML/RTF/PNG to the platform clipboard.
// Backends without a rich writer return service.ErrClipboardUnsupported so the
// sender records a skipped ClipAck instead of retrying forever.
func (a *DesktopApp) applyRemoteClip(_ context.Context, clip clipboard.ClipPut) error {
	rich, ok := a.clipboard.(platform.RichClipboard)
	if !ok {
		return fmt.Errorf("%w: kind %d", service.ErrClipboardUnsupported, clip.Kind)
	}
	if clip.Payload.Inline == nil {
		return service.ErrClipboardUnsupported
	}
	payload, err := clipboard.Normalize(uint8(clip.Kind), clip.Payload.Inline)
	if err != nil {
		return err
	}
	a.clipMu.Lock()
	defer a.clipMu.Unlock()
	if err := rich.WriteClip(platform.ClipContent{Kind: clip.Kind, Payload: payload}); err != nil {
		return err
	}
	a.recordClipboardWriteLocked(string(payload))
	return nil
}

func (a *DesktopApp) resolveFileListPaths(ctx context.Context, eventID string, payload []byte) ([]string, error) {
	if localPaths, ok, err := a.localFileListPaths(ctx, eventID); err == nil && ok {
		for _, path := range localPaths {
			if _, statErr := os.Stat(path); statErr != nil {
				return nil, fmt.Errorf("本地文件列表中有一项已不可用：%s", filepath.Base(path))
			}
		}
		return localPaths, nil
	}
	list, err := filelist.Decode(payload)
	if err != nil {
		return nil, err
	}
	paths := make([]string, len(list.Entries))
	for i, entry := range list.Entries {
		rec, err := a.store.GetTransfer(ctx, entry.TransferID)
		if err != nil || rec.State != localstore.TransferDone || rec.LocalPath == "" {
			return nil, fmt.Errorf("file-list entry %q has not finished downloading", entry.Name)
		}
		paths[i] = rec.LocalPath
	}
	return paths, nil
}

// applyRemoteFileList is the delayed service hook for kind=4 ClipPuts. All
// referenced transfers are already on disk when the service calls it.
func (a *DesktopApp) applyRemoteFileList(ctx context.Context, clip clipboard.ClipPut, files []string) error {
	rich, ok := a.clipboard.(platform.RichClipboard)
	if !ok {
		return fmt.Errorf("%w: file-list clipboard", service.ErrClipboardUnsupported)
	}
	if clip.Kind != protocol.KindFileList || len(files) == 0 {
		return service.ErrClipboardUnsupported
	}
	a.clipMu.Lock()
	defer a.clipMu.Unlock()
	if err := rich.WriteClip(platform.ClipContent{Kind: protocol.KindFileList, Files: files}); err != nil {
		return err
	}
	a.recordClipboardWriteLocked(strings.Join(files, "\x00"))
	return nil
}

// applyLazyFileList installs an OS-level promise for a received file-list
// ClipPut. No file bytes are fetched until the user pastes; the platform's
// provider callback then calls service.MaterializeFileList and returns the
// materialized path for the requested entry.
func (a *DesktopApp) applyLazyFileList(ctx context.Context, eventID string, entries []service.LazyFileListEntry) error {
	backend, ok := a.clipboard.(platform.LazyFileClipboard)
	if !ok {
		return fmt.Errorf("%w: lazy file-list clipboard", service.ErrClipboardUnsupported)
	}
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return errors.New("同步服务尚未就绪，无法设置文件列表剪贴板。")
	}
	files := make([]platform.LazyFile, len(entries))
	for i, entry := range entries {
		files[i] = platform.LazyFile{Name: entry.Name, Size: entry.Size}
	}
	fetch := func(index int) (string, error) {
		if index < 0 || index >= len(entries) {
			return "", fmt.Errorf("lazy file index %d out of range", index)
		}
		// The paste may happen long after the sync connection that delivered
		// the descriptor; never tie materialization to that old ctx lifetime.
		paths, err := rt.service.MaterializeFileList(context.Background(), eventID, 5*time.Minute)
		if err != nil {
			return "", err
		}
		if index >= len(paths) {
			return "", fmt.Errorf("lazy file index %d missing after materialize", index)
		}
		return paths[index], nil
	}
	a.clipMu.Lock()
	defer a.clipMu.Unlock()
	if err := backend.WriteLazyFiles(files, fetch); err != nil {
		return err
	}
	names := make([]string, len(entries))
	for i := range entries {
		names[i] = entries[i].Name
	}
	a.recordClipboardWriteLocked(strings.Join(names, "\x00"))
	return nil
}

type syncStatus struct {
	available              bool
	paired                 bool
	online                 bool
	transport              string
	epoch                  uint32
	note                   string
	hubURL                 string
	reconnectPausedUntilMs int64
	localOnly              bool
}

// hasActiveGroup reports whether this device belongs to at least one joined,
// effective group. A pending local group is only an invitation target: it
// must not make the device look paired, start clipboard capture, or fan out.
func (a *DesktopApp) hasActiveGroup() bool {
	groups, err := a.store.ListGroups(context.Background(), false)
	return err == nil && len(groups) > 0
}

func (a *DesktopApp) syncStatusSnapshot() syncStatus {
	if a.isPaused() {
		if !a.hasActiveGroup() {
			return syncStatus{}
		}
		shared, hasShared, err := a.store.SharedGroup(context.Background(), false)
		out := syncStatus{
			paired: true, localOnly: !hasShared,
			note: "同步已暂停。恢复后会继续同步暂停期间收到的内容。",
		}
		if err == nil && hasShared {
			out.hubURL = shared.HubURL
		}
		return out
	}
	rt := a.syncRT.Load()
	if rt == nil {
		return syncStatus{}
	}
	if !a.hasActiveGroup() {
		return syncStatus{}
	}
	if rt.service == nil {
		return syncStatus{paired: true, hubURL: rt.binding.URL}
	}
	if rt.localOnly {
		return syncStatus{
			available: true, paired: true, hubURL: "",
			note: "这是仅局域网设备网络：不连接服务器，局域网内的成员可直接同步。", localOnly: true,
		}
	}
	st := rt.service.Status()
	out := syncStatus{
		available: true, paired: true, online: st.Connected, transport: st.Transport,
		epoch: st.Epoch, hubURL: rt.binding.URL,
		reconnectPausedUntilMs: st.ReconnectPausedUntilMs,
	}
	if st.Connected {
		out.note = "已连接服务器：本机剪贴板会加密同步到设备网络中的其他设备，已复制内容不会发送到其他位置。"
	} else if st.ReconnectPausedUntilMs > a.now().UnixMilli() {
		out.note = "已暂停自动重连；同一局域网内的已配对设备仍可直接收发，恢复后会自动补发。"
	} else if st.LastError != "" {
		out.note = friendlySyncConnectionError(st.LastError)
	} else {
		out.note = "正在连接服务器；同一局域网内的已配对设备仍可直接收发，恢复后会自动补发。"
	}
	return out
}

// serverAccessState is scoped to the optional server access. It must never be
// used as a readiness gate for the local application.
func (a *DesktopApp) serverAccessState(syncInfo syncStatus) string {
	if a.revoked {
		return "revoked"
	}
	_, hasShared, err := a.store.SharedGroup(context.Background(), false)
	if err != nil || !hasShared {
		a.mu.RLock()
		hubEnabled := a.cfg.Hub.Enabled
		a.mu.RUnlock()
		if !hubEnabled {
			return "disabled"
		}
		return "none"
	}
	if a.isPaused() {
		return "paused"
	}
	if syncInfo.online {
		return "online"
	}
	a.mu.RLock()
	initErr := a.syncInitError
	a.mu.RUnlock()
	if initErr != "" {
		return "offline"
	}
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil && rt.service.Status().LastError != "" {
		return "offline"
	}
	return "connecting"
}

// friendlySyncConnectionError turns transport details into an actionable
// status sentence for the UI. The raw error stays in Service.Status for logs
// and diagnostics and must never be rendered as a clipboard-listener error.
func friendlySyncConnectionError(raw string) string {
	lower := strings.ToLower(raw)
	detail := "暂时无法连接服务器。请确认服务器已开机并正在运行 Necto 服务。"
	switch {
	case strings.Contains(lower, "timeout"), strings.Contains(lower, "timed out"),
		strings.Contains(lower, "deadline exceeded"):
		detail = "连接服务器超时。请确认服务器是否正常运行，并检查当前网络。"
	case strings.Contains(lower, "no such host"), strings.Contains(lower, "no route to host"),
		strings.Contains(lower, "network is unreachable"):
		detail = "无法访问服务器。请检查服务器地址和当前网络连接。"
	case strings.Contains(lower, "unknown server"), strings.Contains(lower, "expected server"),
		strings.Contains(lower, "bad signature"), strings.Contains(lower, "identity"):
		detail = "无法验证服务器身份。请确认连接的是已配对的服务器。"
	}
	return detail + "Necto 会自动重试；同一局域网内的已配对设备仍可直接收发。"
}

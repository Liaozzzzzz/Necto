//go:build windows || darwin

package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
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
)

// desktopSync owns the optional device-side sync engine. Without a hub binding
// the desktop remains the local-only clipboard history shell.
type desktopSync struct {
	keyStore *keystore.Store
	identity *identity.Identity
	service  *service.Service
	binding  localstore.HubBinding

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
		if !errors.Is(err, localstore.ErrDeviceIDMismatch) {
			return fmt.Errorf("bind desktop device id: %w", err)
		}
		// Pre-P0 desktop builds could have stored a random id before an
		// identity existed. Migrate only the explicitly unpaired case; a
		// paired database must fail instead of silently breaking trust.
		if _, migrateErr := a.store.RebindUnpairedDeviceID(ctx, id.DeviceID); migrateErr != nil {
			return fmt.Errorf("migrate legacy desktop device id: %w", migrateErr)
		}
	}
	return nil
}

// initSync wires the sync engine only when the local store has a persisted hub
// binding (normally written by pairing) and the hub is enabled. The KEK is an
// explicitly local keyfile until OS keystore adapters replace it.
func (a *DesktopApp) initSync(ctx context.Context) error {
	if !a.cfg.Hub.Enabled {
		return nil
	}
	a.mu.RLock()
	revoked := a.revoked
	a.mu.RUnlock()
	if revoked {
		return nil
	}
	binding, ok, err := a.store.GetHubBinding(ctx)
	if err != nil {
		return err
	}
	if !ok {
		return nil
	}
	// LAN discovery is the P0 zero-config path: if this binding predates the
	// QUIC endpoint (or nectod moved address), look the hub up by its pinned
	// device id before dialing. Discovery is only a hint; the QUIC handshake
	// still pins the expected Ed25519 identity.
	if binding.QUICURL == "" && a.cfg.Network.MDNS {
		discoverCtx, cancelDiscover := context.WithTimeout(ctx, 900*time.Millisecond)
		entry, discoverErr := discovery.Resolve(discoverCtx, hex.EncodeToString(binding.DeviceID), 900*time.Millisecond)
		cancelDiscover()
		if discoverErr == nil && entry.Address != "" {
			binding.QUICURL = "quic://" + entry.Address
			_ = a.store.SaveHubBinding(ctx, binding)
		}
	}
	root := a.cfg.Storage.Root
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
			return errors.New("hub binding exists but no device identity exists in keys.db; pair this device again")
		}
		return fmt.Errorf("load desktop identity: %w", err)
	}
	if _, err := a.store.BindDeviceID(ctx, id.DeviceID); err != nil {
		return fmt.Errorf("bind desktop device id: %w", err)
	}
	entries, err := ks.LoadKnotKeys(ctx, binding.KnotID)
	if err != nil {
		return fmt.Errorf("load desktop knot keys: %w", err)
	}
	if len(entries) == 0 {
		return errors.New("hub binding exists but keys.db has no key for its knot")
	}
	keys := make(service.MapKeyRing, len(entries))
	var epoch uint32
	for _, entry := range entries {
		keys[entry.Epoch] = entry.Key
		if entry.Epoch > epoch {
			epoch = entry.Epoch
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
		return errors.New("resolve desktop download dir: system Downloads directory is unavailable")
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
		UploadPolicy:         a.cfg.File.UploadPolicy,
		Folders:              folderOpts,
		TrashDays:            a.cfg.Retention.TrashDays,
		VersionRetentionDays: a.cfg.Retention.VersionDays,
		OnFoldersChanged: func() {
			a.emit("folders:changed", nil)
		},
		RelayListener:         true,
		KeyEpochRetentionDays: a.cfg.Retention.KeyEpochRetentionDays,
		RotateIntervalDays:    a.cfg.Security.RotateIntervalDays,
		Hub: service.HubConfig{
			URL: binding.URL, QUICURL: binding.QUICURL, DeviceID: binding.DeviceID,
			Ed25519Public: binding.IDPub, KnotID: binding.KnotID, Epoch: epoch,
		},
		DeviceName: a.cfg.Device.Name, Platform: localPlatform(),
		ApplyText:         a.applyRemoteText,
		ApplyClip:         a.applyRemoteClip,
		ApplyFileList:     a.applyRemoteFileList,
		MaxBlobBytes:      a.cfg.Clipboard.MaxCaptureBytes,
		LazyFileClipboard: lazyFileClipboard,
		OnLazyFileList:    onLazyFileList,
		OnEvent: func(localstore.Event) {
			a.notifyHistory()
		},
		OnClipControl: func() {
			a.notifyHistory()
		},
		OnPeersChanged: func() {
			a.notifyStatus()
			a.emit(eventDevicesChanged, nil)
		},
		OnTransferChanged: func() {
			a.emit(eventTransferChanged, nil)
			a.notifyStatus()
		},
		OnNotification: a.queueNotification,
		RetryMin:       time.Second, RetryMax: 30 * time.Second,
	})
	if err != nil {
		return fmt.Errorf("create desktop sync service: %w", err)
	}
	a.syncRT = &desktopSync{
		keyStore: ks, identity: id, service: svc, binding: binding,
	}
	cleanup = false
	return nil
}

func (a *DesktopApp) startSync() {
	rt := a.syncRT
	if rt == nil || rt.service == nil {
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

// handleRevokedSync moves this desktop back to the unpaired state after the
// hub rejects its handshake with ERR_REVOKED. It is called from the sync
// goroutine after Run returns, so it must not wait on that goroutine's done
// channel. The local identity and clipboard history are kept for a later
// pairing, while the old hub binding and knot keys are removed.
func (a *DesktopApp) handleRevokedSync(rt *desktopSync, cause error) {
	ctx := context.Background()
	a.stopWatcher()
	a.stopLanDiscovery()
	if err := a.store.DeleteHubBinding(ctx); err != nil {
		log.Printf("necto: clear revoked hub binding: %v", err)
	}
	if rt.keyStore != nil {
		if _, err := rt.keyStore.DeleteKnotKeys(ctx, rt.binding.KnotID); err != nil {
			log.Printf("necto: delete revoked knot keys: %v", err)
		}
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
	a.lastError = cause.Error()
	a.mu.Unlock()
	a.notifyStatus()
	a.emit(eventDevicesChanged, nil)
}

func (a *DesktopApp) stopSync() {
	rt := a.syncRT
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
	rt := a.syncRT
	if rt != nil && rt.service != nil {
		preview := ev.Preview
		if err := rt.service.PublishCapturedClip(ctx, ev, service.CapturedClip{
			Kind: protocol.KindText, Payload: []byte(text), Preview: &preview,
			Sensitive: flags.Sensitive,
		}); err != nil {
			return ev, fmt.Errorf("local event stored but sync enqueue failed: %w", err)
		}
		go a.forwardClipboardEventToLAN(ev.ID)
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
	rt := a.syncRT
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
			return ev, fmt.Errorf("local event stored but sync enqueue failed: %w", err)
		}
		go a.forwardClipboardEventToLAN(ev.ID)
	}
	return ev, nil
}

// captureFileList publishes the OS file-list clipboard through the normal
// file transfer pipeline (durable progress/cancel) and then a kind=4 ClipPut.
func (a *DesktopApp) captureFileList(ctx context.Context, paths []string, nowMs int64) (localstore.Event, error) {
	rt := a.syncRT
	if rt == nil || rt.service == nil {
		return localstore.Event{}, fmt.Errorf("file-list capture requires an active sync service")
	}
	_ = nowMs // the service uses its own clock for the listed file transfers
	return rt.service.PublishCapturedFileList(ctx, paths)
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

func (a *DesktopApp) resolveFileListPaths(ctx context.Context, payload []byte) ([]string, error) {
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
	rt := a.syncRT
	if rt == nil || rt.service == nil {
		return errors.New("同步服务尚未就绪，无法设置惰性文件剪贴板")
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
	available bool
	paired    bool
	online    bool
	transport string
	epoch     uint32
	note      string
	lastError string
	hubURL    string
}

func (a *DesktopApp) syncStatusSnapshot() syncStatus {
	rt := a.syncRT
	if rt == nil {
		return syncStatus{}
	}
	if rt.service == nil {
		return syncStatus{paired: true, hubURL: rt.binding.URL}
	}
	st := rt.service.Status()
	out := syncStatus{
		available: true, paired: true, online: st.Connected, transport: st.Transport,
		epoch: st.Epoch, lastError: st.LastError, hubURL: rt.binding.URL,
	}
	if st.Connected {
		out.note = "已连接 Hub：本机剪贴板会加密同步到 knot 成员，已复制内容不会发送到其他位置。"
	} else if st.LastError != "" {
		out.note = "同步引擎已就绪，正在连接 Hub：" + st.LastError
	} else {
		out.note = "同步引擎已就绪，正在连接 Hub…"
	}
	return out
}

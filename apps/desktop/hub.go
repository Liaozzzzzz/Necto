//go:build windows || darwin

package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/service"
	qrcode "github.com/skip2/go-qrcode"
	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

const eventTransferChanged = "transfer:changed"
const eventDevicesChanged = "devices:changed"

func localPlatform() uint8 {
	switch runtime.GOOS {
	case "windows":
		return uint8(protocol.PlatformWindows)
	case "darwin":
		return uint8(protocol.PlatformMacOS)
	case "linux":
		return uint8(protocol.PlatformLinux)
	default:
		return 0
	}
}

func hexID(id []byte) string { return hex.EncodeToString(id) }

// JoinHub consumes a one-time necto://pair URI from the device page. A
// successful join persists the binding and keys, then starts the normal sync
// loop without restarting the desktop process.
func (a *DesktopApp) JoinHub(uri string) (desktopPairingView, error) {
	var out desktopPairingView
	uri = strings.TrimSpace(uri)
	if uri == "" {
		return out, errors.New("请粘贴可信设备生成的 necto://pair 配对码")
	}
	if _, ok, err := a.store.GetHubBinding(context.Background()); err != nil {
		return out, err
	} else if ok {
		return out, errors.New("这台设备已经加入一个 knot，不能重复配对")
	}
	if a.syncRT != nil {
		a.mu.RLock()
		revoked := a.revoked
		a.mu.RUnlock()
		if !revoked {
			return out, errors.New("同步引擎已启动，不能重复配对")
		}
		a.stopSync()
		a.syncRT = nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	root := a.cfg.Storage.Root
	ks, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		return out, fmt.Errorf("打开本机密钥库失败: %w", err)
	}
	defer ks.Close()
	id, err := ks.LoadIdentity(ctx)
	if err != nil {
		if errors.Is(err, keystore.ErrIdentityNotFound) {
			return out, errors.New("本机设备身份不存在，请重新启动 Necto 后再试")
		}
		return out, fmt.Errorf("读取本机设备身份失败: %w", err)
	}
	defer id.Wipe()

	result, err := service.Join(ctx, service.JoinOptions{
		Store: a.store, KeyStore: ks, Identity: id, URI: uri,
		Rand: rand.Reader, Now: time.Now, Timeout: 35 * time.Second,
	})
	if err != nil {
		switch {
		case errors.Is(err, pairing.ErrInvitationUsed), errors.Is(err, pairing.ErrInvitationCanceled):
			return out, errors.New("这个配对码已失效（已使用或已取消），请在另一台设备上重新生成")
		case errors.Is(err, pairing.ErrInvitationExpired):
			return out, errors.New("这个配对码已过期，请在另一台设备上重新生成")
		}
		return out, err
	}
	a.mu.Lock()
	a.revoked = false
	a.lastError = ""
	a.mu.Unlock()
	if err := a.store.SetMeta(context.Background(), metaHubRevoked, "0"); err != nil {
		return out, fmt.Errorf("配对已保存，但清除撤销标记失败: %w", err)
	}
	if err := a.initSync(context.Background()); err != nil {
		return out, fmt.Errorf("配对已保存，但启动同步失败: %w", err)
	}
	a.mu.RLock()
	wailsCtx := a.wailsCtx
	a.mu.RUnlock()
	a.startPairedRuntime(wailsCtx)
	a.notifyStatus()
	a.emit(eventDevicesChanged, nil)
	return desktopPairingView{
		DeviceID: hexID(id.DeviceID), HubURL: result.Binding.URL,
		SAS: result.SAS, Epoch: result.KeyEpoch,
	}, nil
}

// CreatePairingInvitation asks the connected sync service for a one-time QR
// payload. The caller displays it locally; it is never written to disk/logs.
func (a *DesktopApp) CreatePairingInvitation() (desktopInvitation, error) {
	var out desktopInvitation
	rt := a.syncRT
	if rt == nil || rt.service == nil {
		return out, errors.New("请先完成配对并连接到 hub")
	}
	if !rt.service.Status().Connected {
		return out, errors.New("尚未连接到 hub，暂时不能生成配对码")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	view, err := rt.service.CreateInvitation(ctx, service.InvitationOptions{TTL: 5 * time.Minute})
	if err != nil {
		return out, err
	}
	png, err := qrcode.Encode(view.URI, qrcode.Medium, 320)
	if err != nil {
		return out, err
	}
	return desktopInvitation{
		URI: view.URI, QRDataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(png),
		ExpiresAtMs: view.ExpiresAtMs,
	}, nil
}

// PendingPairings returns SAS codes for candidates that already consumed a
// local invitation and are waiting for the final PairConfirm. The UI polls it
// while the invitation dialog is open.
func (a *DesktopApp) PendingPairings() []desktopPairingPending {
	out := []desktopPairingPending{}
	rt := a.syncRT
	if rt == nil || rt.service == nil {
		return out
	}
	for _, p := range rt.service.PendingPairings() {
		out = append(out, desktopPairingPending{DeviceID: hexID(p.DeviceID), SAS: p.SAS})
	}
	return out
}

// GetDevices returns the local device and every active peer. Online is based on
// the latest authenticated DevList; it is never fabricated from last-seen time.
func (a *DesktopApp) GetDevices() ([]desktopDevice, error) {
	ctx := context.Background()
	peers, err := a.store.ListPeers(ctx, false)
	if err != nil {
		return nil, err
	}
	a.mu.RLock()
	cfg := a.cfg
	a.mu.RUnlock()
	onlineSelf := false
	onlinePeers := map[string]bool{}
	if rt := a.syncRT; rt != nil && rt.service != nil {
		st := rt.service.Status()
		onlineSelf = st.Connected
		onlinePeers = rt.service.OnlineDevices()
	}
	localID, err := a.store.EnsureDeviceID(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]desktopDevice, 0, len(peers)+1)
	out = append(out, desktopDevice{
		DeviceID: localID, Name: cfg.Device.Name, Platform: localPlatform(),
		Online: onlineSelf, Local: true,
	})
	for _, p := range peers {
		out = append(out, desktopDevice{
			DeviceID: hexID(p.DeviceID), Name: p.Name, Platform: p.Platform,
			Online: onlinePeers[string(p.DeviceID)], Local: false,
			JoinedAtMs: p.JoinedAtMs, LastSeenMs: p.LastSeenMs,
			LanAddress: a.lanAddress(hexID(p.DeviceID)), LanLastSuccessMs: a.lanLastSuccessAt(hexID(p.DeviceID)),
		})
	}
	return out, nil
}

// SendFiles sends local files through the active sync service. All active
// peers receive the resulting FileOffer (the P0 drop semantics). Results are
// returned per path so the UI can show one row per file.
func (a *DesktopApp) SendFiles(paths []string) ([]desktopTransferResult, error) {
	results := make([]desktopTransferResult, 0, len(paths))
	rt := a.syncRT
	if rt == nil || rt.service == nil {
		return results, errors.New("尚未配对，无法发送文件")
	}
	if !rt.service.Status().Connected {
		return a.sendFilesViaLAN(rt, paths)
	}
	for _, path := range paths {
		path = strings.TrimSpace(path)
		if path == "" {
			continue
		}
		transferID, err := rt.service.SendFile(context.Background(), path)
		if err != nil {
			a.emit(eventTransferChanged, path)
			return results, fmt.Errorf("发送 %s 失败: %w", filepath.Base(path), err)
		}
		results = append(results, desktopTransferResult{
			Path: path, Name: filepath.Base(path), TransferID: hexID(transferID),
		})
	}
	if len(results) > 0 {
		a.emit(eventTransferChanged, paths)
	}
	return results, nil
}

// CancelTransfer cancels one in-flight incoming or outgoing file transfer.
// The local row is persisted as cancelled and a FileCancel envelope is queued
// for the peer. A transfer that already finished returns a clear error instead
// of silently rewriting its final history state.
func (a *DesktopApp) CancelTransfer(transferID string) (bool, error) {
	id, err := hex.DecodeString(strings.TrimSpace(transferID))
	if err != nil || len(id) != 16 {
		return false, errors.New("无效的文件传输 ID")
	}
	rt := a.syncRT
	if rt == nil || rt.service == nil {
		return false, errors.New("尚未配对，无法取消文件传输")
	}
	if err := rt.service.CancelTransfer(context.Background(), id); err != nil {
		if errors.Is(err, service.ErrTransferNotActive) {
			return false, errors.New("该文件传输已经结束，无法取消")
		}
		return false, fmt.Errorf("取消文件传输失败: %w", err)
	}
	a.emit(eventTransferChanged, transferID)
	return true, nil
}

// ChooseFilesToSend opens the native multi-file picker and sends the selected
// files. This is the toolbar path; drag/drop uses SendFiles directly.
func (a *DesktopApp) ChooseFilesToSend() ([]desktopTransferResult, error) {
	ctx := a.wailsCtx
	if ctx == nil {
		return nil, errors.New("桌面窗口尚未就绪")
	}
	if rt := a.syncRT; rt == nil || rt.service == nil {
		return nil, errors.New("尚未配对，无法发送文件")
	}
	paths, err := wailsruntime.OpenMultipleFilesDialog(ctx, wailsruntime.OpenDialogOptions{
		Title: "选择要通过 Necto 发送的文件",
	})
	if err != nil {
		return nil, err
	}
	if len(paths) == 0 {
		return []desktopTransferResult{}, nil
	}
	return a.SendFiles(paths)
}

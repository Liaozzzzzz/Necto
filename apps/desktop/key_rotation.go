//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/rotation"
	"github.com/liaozzzzzz/necto/core/service"
)

// securitySyncService returns the connected sync service for key-management
// actions, or an error explaining why the action cannot run yet.
func (a *DesktopApp) securitySyncService() (*service.Service, error) {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return nil, errors.New("请先完成配对，再管理密钥。")
	}
	if !rt.service.Status().Connected {
		return nil, errors.New("尚未连接到服务器，无法管理密钥。")
	}
	return rt.service, nil
}

// waitForMembersSynced waits for the full DevList snapshot. Rotating before it
// arrives would omit members from the new epoch's KeyGrants.
func waitForMembersSynced(ctx context.Context, svc *service.Service) error {
	if svc.MembersSynced() {
		return nil
	}
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return errors.New("设备列表尚未同步，请稍后重试。")
		case <-ticker.C:
			if svc.MembersSynced() {
				return nil
			}
		}
	}
}

// RotateKey advances the group to the next key epoch immediately (manual
// rotation). The service installs the new key, sends each member a KeyGrant,
// and announces KeyRotate to the hub before returning.
func (a *DesktopApp) RotateKey() (uint32, error) {
	svc, err := a.securitySyncService()
	if err != nil {
		return 0, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := waitForMembersSynced(ctx, svc); err != nil {
		return 0, err
	}
	epoch, err := svc.Rotate(ctx, service.RotateOptions{Reason: rotation.ReasonManual})
	if err != nil {
		if errors.Is(err, service.ErrMembersNotSynced) {
			return 0, errors.New("设备列表尚未同步，请稍后重试。")
		}
		return 0, fmt.Errorf("更新安全密钥失败：%w", err)
	}
	a.emit(eventDevicesChanged, nil)
	a.notifyStatus()
	return epoch, nil
}

// RevokeDevice removes one remote member and rotates to a new epoch so the
// revoked device cannot decrypt future content. The local peer row is
// revoked by the service; the hub revokes membership and drops its queues.
func (a *DesktopApp) RevokeDevice(deviceID string) (uint32, error) {
	// Compatibility entry point: remove the device from every group it appears
	// in. The two explicit actions below let the UI state them separately.
	if err := a.UnpairLocalDevice(deviceID); err != nil && !errors.Is(err, errNotLocalPair) {
		return 0, err
	}
	epoch, err := a.RemoveServerAccess(deviceID)
	if errors.Is(err, errNotInSharedGroup) {
		return 0, nil
	}
	return epoch, err
}

// errNotInSharedGroup reports that the device has no shared-group membership.
var errNotInSharedGroup = errors.New("设备不在服务器设备网络中")

// errNotLocalPair reports that the device is not in any local-pair group.
var errNotLocalPair = errors.New("该设备不在局域网配对中")

// RemoveServerAccess removes the device from the single shared group (server
// key rotation). Local-pair groups are untouched.
func (a *DesktopApp) RemoveServerAccess(deviceID string) (uint32, error) {
	id, err := hex.DecodeString(strings.TrimSpace(deviceID))
	if err != nil || len(id) != 16 {
		return 0, errors.New("无效的设备 ID")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	shared, ok, err := a.store.SharedGroup(ctx, false)
	if err != nil {
		return 0, err
	}
	if !ok {
		return 0, errNotInSharedGroup
	}
	member, mErr := a.store.GetMember(ctx, shared.GroupID, id)
	if mErr != nil || member.State != localstore.PeerActive {
		return 0, errNotInSharedGroup
	}
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return 0, errors.New("请先完成配对，再管理密钥。")
	}
	svc, securityErr := a.securitySyncService()
	if securityErr != nil {
		return 0, securityErr
	}
	if strings.EqualFold(strings.TrimSpace(deviceID), svc.DeviceIDHex()) {
		return 0, errors.New("不能移除本机设备")
	}
	if err := waitForMembersSynced(ctx, svc); err != nil {
		return 0, err
	}
	epoch, err := svc.Rotate(ctx, service.RotateOptions{RevokedDeviceID: id, Reason: rotation.ReasonDeviceRemoved})
	if err != nil {
		return 0, fmt.Errorf("移除服务器访问失败：%w", err)
	}
	a.emit(eventDevicesChanged, nil)
	a.notifyStatus()
	return epoch, nil
}

// LeaveSharedGroup removes this device from its shared group: the server-side
// membership is revoked and the local shared-group state is forgotten.
// Local-pair groups are untouched. This is the only supported way to switch to
// another server group: JoinHub refuses a new shared invitation while one is
// still registered.
func (a *DesktopApp) LeaveSharedGroup() (uint32, error) {
	a.joinMu.Lock()
	defer a.joinMu.Unlock()
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return 0, errors.New("当前没有可退出的服务器设备网络。")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	epoch, err := rt.service.LeaveSharedGroup(ctx)
	if err != nil {
		if errors.Is(err, service.ErrNotConnected) || errors.Is(err, service.ErrMembersNotSynced) {
			return 0, errors.New("需要连接服务器才能退出服务器设备网络，请检查连接后重试。")
		}
		return 0, fmt.Errorf("退出服务器设备网络失败：%w", err)
	}
	a.stopLanFallbackWorker()
	a.stopLanPeerServer()
	a.stopLanDiscovery()
	a.stopSync()
	a.syncRT.Store(nil)
	a.mu.Lock()
	a.revoked = false
	a.lastError = ""
	wailsCtx := a.wailsCtx
	a.mu.Unlock()
	if err := a.initSync(context.Background()); err != nil {
		return epoch, fmt.Errorf("已退出服务器设备网络，但重新初始化同步失败：%w", err)
	}
	a.startPairedRuntime(wailsCtx)
	a.notifyStatus()
	a.emit(eventDevicesChanged, nil)
	return epoch, nil
}

// UnpairLocalDevice dissolves every local-pair group this device shares with
// the target device. Shared-group membership and other local groups stay.
func (a *DesktopApp) UnpairLocalDevice(deviceID string) error {
	id, err := hex.DecodeString(strings.TrimSpace(deviceID))
	if err != nil || len(id) != 16 {
		return errors.New("无效的设备 ID")
	}
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return errors.New("请先完成配对，再管理密钥。")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	groups, err := a.store.ListGroups(ctx, false)
	if err != nil {
		return err
	}
	removedAny := false
	for _, g := range groups {
		if g.Kind != localstore.GroupLocalPair {
			continue
		}
		m, merr := a.store.GetMember(ctx, g.GroupID, id)
		if merr != nil || m.State != localstore.PeerActive {
			continue
		}
		if err := rt.service.LeaveLocalGroup(ctx, g.GroupID); err != nil {
			return fmt.Errorf("解除局域网配对失败：%w", err)
		}
		removedAny = true
	}
	if !removedAny {
		return errNotLocalPair
	}
	a.lanSessionMgr().closePeer(hex.EncodeToString(id))
	if !a.hasActiveGroup() {
		// The last local access is gone. Drop the empty sync runtime and let
		// the local-first listener take over so this desktop can be discovered
		// and paired again without restarting the app.
		a.mu.RLock()
		wailsCtx := a.wailsCtx
		a.mu.RUnlock()
		a.stopLanFallbackWorker()
		a.stopLanPeerServer()
		a.stopSync()
		a.syncRT.Store(nil)
		a.startPairedRuntime(wailsCtx)
	}
	a.emit(eventDevicesChanged, nil)
	a.notifyStatus()
	return nil
}

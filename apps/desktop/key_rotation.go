//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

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
	id, err := hex.DecodeString(strings.TrimSpace(deviceID))
	if err != nil || len(id) != 16 {
		return 0, errors.New("无效的设备 ID")
	}
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return 0, errors.New("请先完成配对，再管理密钥。")
	}
	svc := rt.service
	localOnly := isLocalGroupBinding(rt.binding)
	if !localOnly {
		var securityErr error
		svc, securityErr = a.securitySyncService()
		if securityErr != nil {
			return 0, securityErr
		}
	}
	if strings.EqualFold(strings.TrimSpace(deviceID), svc.DeviceIDHex()) {
		return 0, errors.New("不能移除本机设备")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if !localOnly {
		if err := waitForMembersSynced(ctx, svc); err != nil {
			return 0, err
		}
	}
	rotateOpts := service.RotateOptions{RevokedDeviceID: id, Reason: rotation.ReasonDeviceRemoved}
	var epoch uint32
	if localOnly {
		epoch, err = svc.RotateLocal(ctx, rotateOpts)
	} else {
		epoch, err = svc.Rotate(ctx, rotateOpts)
	}
	if err != nil {
		if localOnly {
			// RotateLocal can remove the local peer and only then fail while
			// waiting for acknowledgements. Refresh every device view even in
			// that case so the revoked row does not remain on screen.
			a.emit(eventDevicesChanged, nil)
			a.notifyStatus()
		}
		switch {
		case errors.Is(err, service.ErrUnknownMember):
			return 0, errors.New("该设备不在成员列表中或已被移除")
		case errors.Is(err, service.ErrMembersNotSynced):
			return 0, errors.New("设备列表尚未同步，请稍后重试。")
		case localOnly && errors.Is(err, service.ErrNotConnected):
			return 0, errors.New("无法安全移出：纯局域网组需要其余成员都有活动的局域网直连，请稍后重试")
		}
		return 0, fmt.Errorf("移除设备失败：%w", err)
	}
	a.emit(eventDevicesChanged, nil)
	a.notifyStatus()
	return epoch, nil
}

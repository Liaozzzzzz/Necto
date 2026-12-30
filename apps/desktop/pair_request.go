//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"strings"
	"time"
)

const desktopPairRequestTimeout = 90 * time.Second

// PendingPairRequests returns both requests received through the running sync
// service and requests received while this desktop is still unpaired. The UI
// must display the device id and ask the local user before answering.
func (a *DesktopApp) PendingPairRequests() []desktopPairRequest {
	out := []desktopPairRequest{}
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		for _, req := range rt.service.PendingPairRequests() {
			out = append(out, desktopPairRequest{
				DeviceID: hexID(req.DeviceID), Name: req.Name, RequestedAtMs: req.RequestedAtMs,
			})
		}
	}
	a.unpairedPairReqMu.Lock()
	if pending := a.unpairedPairReq; pending != nil {
		out = append(out, pending.request)
	}
	a.unpairedPairReqMu.Unlock()
	return out
}

// AnswerPairRequest resolves a pending LAN click-pairing request. It is only
// reachable from the local Wails UI; an unpaired desktop creates its local
// group only after this explicit accept.
func (a *DesktopApp) AnswerPairRequest(deviceID string, accept bool) error {
	id, err := hex.DecodeString(strings.TrimSpace(deviceID))
	if err != nil || len(id) != 16 {
		return errors.New("无效的设备 ID")
	}
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		if rt.service.AnswerPairRequest(id, accept) {
			return nil
		}
	}
	a.unpairedPairReqMu.Lock()
	pending := a.unpairedPairReq
	matched := pending != nil && strings.EqualFold(pending.request.DeviceID, deviceID)
	if matched {
		a.unpairedPairReq = nil
	}
	a.unpairedPairReqMu.Unlock()
	if !matched {
		return errors.New("这条配对请求已失效")
	}
	select {
	case pending.answer <- accept:
	default:
	}
	return nil
}

// awaitUnpairedPairRequest blocks a single inbound PairRequest handler until
// the local user answers or the request expires. It is intentionally
// fail-closed: a second concurrent request and a deadline expiry both return
// false without issuing an invitation.
func (a *DesktopApp) awaitUnpairedPairRequest(ctx context.Context, deviceID []byte, name string) bool {
	if len(deviceID) != 16 {
		return false
	}
	pending := &desktopPendingPairRequest{
		request: desktopPairRequest{
			DeviceID: hexID(deviceID), Name: sanitizeDesktopPairName(name),
			RequestedAtMs: a.now().UnixMilli(),
		},
		answer: make(chan bool, 1),
	}
	a.unpairedPairReqMu.Lock()
	if a.unpairedPairReq != nil {
		a.unpairedPairReqMu.Unlock()
		return false
	}
	a.unpairedPairReq = pending
	a.unpairedPairReqMu.Unlock()
	defer func() {
		a.unpairedPairReqMu.Lock()
		if a.unpairedPairReq == pending {
			a.unpairedPairReq = nil
		}
		a.unpairedPairReqMu.Unlock()
	}()
	timer := time.NewTimer(desktopPairRequestTimeout)
	defer timer.Stop()
	select {
	case accepted := <-pending.answer:
		return accepted
	case <-ctx.Done():
		return false
	case <-timer.C:
		return false
	}
}

func sanitizeDesktopPairName(name string) string {
	name = strings.TrimSpace(name)
	runes := make([]rune, 0, len(name))
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			continue
		}
		runes = append(runes, r)
	}
	if len(runes) > 60 {
		runes = runes[:60]
	}
	return string(runes)
}

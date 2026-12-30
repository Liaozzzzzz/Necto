//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"log"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
)

// A LAN-only pair has no server to publish presence. The persistent direct
// session is the primary liveness signal; a short TTL from the last successful
// exchange also covers the gap between a connection ending and the UI reacting.
var (
	lanSessionReconcileInterval = 5 * time.Second
	lanSessionConnectTimeout    = 2 * time.Second
	lanPresenceTTL              = 10 * time.Second
	lanSessionReconcileWorkers  = 4
)

// errLanPeerDissolved is returned when a LAN session dial completes the
// pinned handshake in needs-pairing mode: the peer no longer lists this
// device as a member, so the local pair was dissolved (or its app data was
// wiped) and the leave notice was lost or never sent.
var errLanPeerDissolved = errors.New("对端已解除与本机的局域网配对")

// kickLanPresence asks the worker to reconcile missing sessions after mDNS
// reports a fresh LAN address. The channel is buffered; while the worker is
// stopped the signal is simply consumed at the next start.
func (a *DesktopApp) kickLanPresence() {
	if a.lanPresenceKick == nil {
		return
	}
	select {
	case a.lanPresenceKick <- struct{}{}:
	default:
	}
}

// ensureLocalGroupSessions makes sure active local-group peers with a known
// LAN address have one long-lived authenticated session. Existing sessions are
// reused as-is: no application Ping is sent, and QUIC's own keepalive detects
// a dead link. A failed dial enters the session manager's exponential backoff,
// so absent peers cost one bounded attempt window, not a new handshake every
// few seconds.
func (a *DesktopApp) ensureLocalGroupSessions(ctx context.Context) {
	rt := a.syncRT.Load()
	if rt == nil || rt.identity == nil {
		return
	}
	groups, err := a.store.ListGroups(ctx, false)
	if err != nil {
		return
	}
	var direct map[string]bool
	if rt.service != nil {
		direct = rt.service.DirectOnlineDevices()
	}
	type target struct {
		peer    localstore.Peer
		address string
	}
	targets := make([]target, 0)
	seen := make(map[string]bool)
	manager := a.lanSessionMgr()
	for _, group := range groups {
		if group.Kind != localstore.GroupLocalPair || group.State != localstore.GroupActive {
			continue
		}
		members, err := a.store.ListGroupMembers(ctx, group.GroupID, false)
		if err != nil {
			continue
		}
		for _, peer := range members {
			if peer.State != localstore.PeerActive || bytes.Equal(peer.DeviceID, rt.identity.DeviceID) {
				continue
			}
			idHex := hex.EncodeToString(peer.DeviceID)
			if seen[idHex] {
				continue
			}
			seen[idHex] = true
			if direct[string(peer.DeviceID)] || manager.online(idHex) {
				continue
			}
			address := a.lanAddress(idHex)
			if address == "" {
				continue
			}
			if until := manager.backoffUntil(idHex, address); !until.IsZero() && a.now().Before(until) {
				continue
			}
			targets = append(targets, target{peer: peer, address: address})
		}
	}
	if len(targets) == 0 {
		return
	}
	workers := lanSessionReconcileWorkers
	if workers <= 0 {
		workers = 1
	}
	if workers > len(targets) {
		workers = len(targets)
	}
	sem := make(chan struct{}, workers)
	var wg sync.WaitGroup
	for _, candidate := range targets {
		if ctx.Err() != nil {
			break
		}
		sem <- struct{}{}
		wg.Add(1)
		go func(candidate target) {
			defer wg.Done()
			defer func() { <-sem }()
			connectCtx, cancel := context.WithTimeout(ctx, lanSessionConnectTimeout)
			_, err := lanAcquireSession(a, connectCtx, rt, candidate.peer, candidate.address, false)
			cancel()
			if err == nil {
				a.markLanSuccess(hex.EncodeToString(candidate.peer.DeviceID), a.now().UnixMilli())
				return
			}
			if errors.Is(err, errLanPeerDissolved) {
				// The far side removed this pairing. Clean up the local
				// group too instead of showing a pair that only exists here.
				a.dissolveLocalGroupsWith(ctx, candidate.peer.DeviceID)
				return
			}
			var pending *lanRetryPendingError
			if ctx.Err() == nil && !errors.As(err, &pending) {
				log.Printf("necto: LAN session to %s unavailable: %v", shortDeviceIDForLog(hex.EncodeToString(candidate.peer.DeviceID)), err)
			}
		}(candidate)
	}
	wg.Wait()
}

// lanPresenceFresh reports whether a LAN exchange succeeded recently.
func (a *DesktopApp) lanPresenceFresh(deviceID string, nowMs int64) bool {
	last := a.lanLastSuccessAt(deviceID)
	return last > 0 && nowMs-last <= lanPresenceTTL.Milliseconds()
}

// dissolveLocalGroupsWith removes every active local-pair group shared with
// peerID after durable evidence that the peer no longer knows this device.
// A leave notice cannot be delivered in this state; this only drops the
// local side so the device list converges with the peer's.
func (a *DesktopApp) dissolveLocalGroupsWith(ctx context.Context, peerID []byte) {
	rt := a.syncRT.Load()
	groups, err := a.store.ListGroups(ctx, false)
	if err != nil {
		return
	}
	changed := false
	for _, g := range groups {
		if g.Kind != localstore.GroupLocalPair || g.State != localstore.GroupActive {
			continue
		}
		m, merr := a.store.GetMember(ctx, g.GroupID, peerID)
		if merr != nil || m.State != localstore.PeerActive {
			continue
		}
		if rt != nil && rt.service != nil {
			leaveCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			if err := rt.service.LeaveLocalGroup(leaveCtx, g.GroupID); err == nil {
				changed = true
			}
			cancel()
		} else if err := a.store.DeleteGroup(ctx, g.GroupID); err == nil {
			changed = true
		}
	}
	if changed {
		a.lanSessionMgr().closePeer(hex.EncodeToString(peerID))
		a.emit(eventDevicesChanged, nil)
		a.notifyStatus()
	}
}

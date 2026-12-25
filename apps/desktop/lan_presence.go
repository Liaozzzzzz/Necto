//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
)

// A LAN-only pair has no server to publish presence. Keep a bounded TTL from
// successful pinned QUIC Ping/Pong probes so the device list reflects whether
// a local-group peer is currently reachable instead of waiting for a message
// to open a direct session.
var (
	lanPresenceInterval = 5 * time.Second
	lanPresenceTimeout  = 2 * time.Second
	lanPresenceTTL      = 10 * time.Second
)

// errLanPeerDissolved is returned by the LAN probe when the peer completed
// the pinned handshake in needs-pairing mode: its listener no longer lists
// this device as a member, so the local pair was dissolved (or its app data
// was wiped) and the leave notice was lost or never sent.
var errLanPeerDissolved = errors.New("对端已解除与本机的局域网配对")

// kickLanPresence requests an immediate probe after mDNS reports a fresh LAN
// address. The channel is buffered; while the worker is stopped the signal is
// simply consumed at the next start.
func (a *DesktopApp) kickLanPresence() {
	if a.lanPresenceKick == nil {
		return
	}
	select {
	case a.lanPresenceKick <- struct{}{}:
	default:
	}
}

// probeLocalGroupPresence pings active local-group peers that do not already
// have a live direct session. A successful probe refreshes lanLastSuccess;
// GetDevices treats a fresh value as online. Failures simply let the TTL
// expire, so a vanished peer goes offline without destroying the pairing.
func (a *DesktopApp) probeLocalGroupPresence(ctx context.Context) {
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
	checked := false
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
			checked = true
			if direct[string(peer.DeviceID)] {
				continue
			}
			idHex := hex.EncodeToString(peer.DeviceID)
			address := a.lanAddress(idHex)
			if address == "" {
				continue
			}
			probeCtx, cancel := context.WithTimeout(ctx, lanPresenceTimeout)
			probeErr := lanProbeDial(probeCtx, rt.identity, peer, address)
			cancel()
			if probeErr == nil {
				a.noteLanPresence(idHex, a.now().UnixMilli())
			} else if errors.Is(probeErr, errLanPeerDissolved) {
				// The far side removed this pairing. Clean up the local
				// group too instead of showing a pair that only exists here.
				a.dissolveLocalGroupsWith(ctx, peer.DeviceID)
			}
		}
	}
	// Emit every cycle for a local-paired peer so the UI also reacts when a
	// successful probe ages past the TTL and the device becomes offline.
	if checked {
		a.emit(eventDevicesChanged, nil)
	}
}

// noteLanPresence records a reachable LAN probe in memory. Unlike an explicit
// ProbeLanPeer/send success it does not rewrite the preferences row on every
// background tick; lanLastSuccess is already persisted by those actions and
// the TTL makes stale values harmless after a restart.
func (a *DesktopApp) noteLanPresence(deviceID string, atMs int64) {
	if len(deviceID) != 32 {
		return
	}
	a.lanMu.Lock()
	if a.lanLastSuccess == nil {
		a.lanLastSuccess = make(map[string]int64)
	}
	if atMs > a.lanLastSuccess[deviceID] {
		a.lanLastSuccess[deviceID] = atMs
	}
	a.lanMu.Unlock()
}

// lanPresenceFresh reports whether the peer answered a LAN probe recently.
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
		a.emit(eventDevicesChanged, nil)
		a.notifyStatus()
	}
}

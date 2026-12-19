//go:build windows || darwin

package main

import (
	"context"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/discovery"
)

// The scan window lets mDNS responders answer the browse query; the interval
// avoids staying in continuous multicast traffic. Tests may shorten both.
var (
	lanScanWindow   = 1800 * time.Millisecond
	lanScanInterval = 6 * time.Second
	lanBrowse       = discovery.Browse
)

// startLanDiscovery starts a background browse for _necto._udp nodes. The
// advertised address is only a candidate hint; a future direct dial must still
// pin the device_id through the necto handshake. No clipboard content or keys
// are exposed by mDNS.
func (a *DesktopApp) startLanDiscovery(parent context.Context) {
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	a.mu.RUnlock()
	if !enabled {
		return
	}
	a.lanMu.Lock()
	if a.lanCancel != nil {
		a.lanMu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	a.lanCancel, a.lanDone = cancel, done
	a.lanMu.Unlock()
	go func() {
		defer close(done)
		a.runLanDiscovery(ctx)
	}()
}

func (a *DesktopApp) stopLanDiscovery() {
	a.lanMu.Lock()
	cancel, done := a.lanCancel, a.lanDone
	a.lanCancel, a.lanDone = nil, nil
	a.lanMu.Unlock()
	if cancel == nil {
		return
	}
	cancel()
	<-done
}

func (a *DesktopApp) runLanDiscovery(ctx context.Context) {
	for {
		found := make(map[string]string)
		var foundMu sync.Mutex
		scanCtx, cancel := context.WithCancel(ctx)
		err := lanBrowse(scanCtx, func(entry discovery.Entry) {
			id := strings.ToLower(strings.TrimSpace(entry.DeviceID))
			if len(id) != 32 || strings.TrimSpace(entry.Address) == "" {
				return
			}
			foundMu.Lock()
			found[id] = entry.Address
			foundMu.Unlock()
		})
		if err == nil {
			timer := time.NewTimer(lanScanWindow)
			select {
			case <-ctx.Done():
				timer.Stop()
				cancel()
				return
			case <-timer.C:
			}
		} else {
			log.Printf("necto: LAN discovery browse failed: %v", err)
		}
		cancel()
		if err == nil {
			foundMu.Lock()
			next := make(map[string]string, len(found))
			for id, address := range found {
				next[id] = address
			}
			foundMu.Unlock()
			a.setLanAddresses(next)
		}
		timer := time.NewTimer(lanScanInterval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (a *DesktopApp) setLanAddresses(next map[string]string) {
	a.lanMu.Lock()
	if equalLANAddresses(a.lanAddresses, next) {
		a.lanMu.Unlock()
		return
	}
	a.lanAddresses = next
	a.lanMu.Unlock()
	a.emit(eventDevicesChanged, nil)
}

func (a *DesktopApp) lanAddress(deviceID string) string {
	a.lanMu.RLock()
	defer a.lanMu.RUnlock()
	return a.lanAddresses[strings.ToLower(deviceID)]
}

func equalLANAddresses(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for id, address := range a {
		if b[id] != address {
			return false
		}
	}
	return true
}

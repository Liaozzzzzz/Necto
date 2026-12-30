//go:build windows || darwin

package main

import (
	"context"
	"fmt"
	"log"
	"strings"
	"time"
)

// lanNetworkFingerprint captures the selected networks and the concrete
// addresses they currently expose. A change means the existing listeners,
// advertisements and dial cache are stale and must be rebuilt.
func (a *DesktopApp) lanNetworkFingerprint(ctx context.Context) string {
	selected, _ := a.selectedLANNetworks(ctx)
	addrs := a.selectedLANListenAddresses(ctx)
	return strings.Join(selected, ",") + "|" + strings.Join(addrs, ",")
}

// startLanNetworkWatcher polls the OS interface table. The standard library
// has no portable network-change callback, and a short poll is sufficient for
// the "switched Wi-Fi / interface came back" requirement. It is started once
// per process from onStartup.
func (a *DesktopApp) startLanNetworkWatcher(ctx context.Context) {
	if ctx == nil {
		return
	}
	a.lanNetWatchOnce.Do(func() {
		go func() {
			last := a.lanNetworkFingerprint(context.Background())
			ticker := time.NewTicker(5 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					current := a.lanNetworkFingerprint(context.Background())
					if current == last {
						continue
					}
					last = current
					// Tear down old advertisements/listeners and re-read
					// addresses so a recovered network starts listening again.
					a.mu.RLock()
					enabled := a.cfg.Network.MDNS
					// log helps diagnose network switches without user data.
					label := fmt.Sprintf("mdns=%v networks=%s", enabled, current)
					a.mu.RUnlock()
					log.Printf("necto: LAN network changed (%s), restarting listeners", label)
					a.restartLanRuntime()
				}
			}
		}()
	})
}

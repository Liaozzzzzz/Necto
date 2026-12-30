//go:build windows || darwin

package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"sort"
	"strings"

	"github.com/liaozzzzzz/necto/core/config"
)

const metaLanNetworks = "network.lan_networks"

// DesktopLanNetwork is one selectable local network interface. IDs are the
// OS interface names (for example en0); addresses are informational and are
// refreshed on every read.
type DesktopLanNetwork struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Addresses []string `json:"addresses"`
	Selected  bool     `json:"selected"`
	Up        bool     `json:"up"`
}

// DesktopLanSettings is the settings-page view of LAN mode. Port is the
// actual bound UDP port while the direct listener is running, zero otherwise.
type DesktopLanSettings struct {
	Enabled  bool                `json:"enabled"`
	Networks []DesktopLanNetwork `json:"networks"`
	Port     int                 `json:"port"`
}

type DesktopLanSettingsUpdate struct {
	Enabled    bool     `json:"enabled"`
	NetworkIDs []string `json:"network_ids"`
}

func (a *DesktopApp) selectedLANNetworks(ctx context.Context) ([]string, error) {
	raw, ok, err := a.store.GetMeta(ctx, metaLanNetworks)
	if err != nil || !ok || strings.TrimSpace(raw) == "" {
		// Default to every currently usable network. Settings still exposes
		// the per-interface checkboxes so the user can turn any network off;
		// an explicit saved empty list stays empty.
		out := make([]string, 0)
		for _, network := range listLANNetworks(nil) {
			if network.Up && len(network.Addresses) > 0 {
				out = append(out, network.ID)
			}
		}
		sort.Strings(out)
		return out, nil
	}
	var selected []string
	if err := json.Unmarshal([]byte(raw), &selected); err != nil {
		return nil, nil
	}
	return selected, nil
}

func networkKind(name string) string {
	lower := strings.ToLower(name)
	switch {
	case strings.Contains(lower, "wi-fi"), strings.Contains(lower, "wifi"), strings.HasPrefix(lower, "wlan"):
		return "Wi-Fi"
	case strings.Contains(lower, "eth"), strings.HasPrefix(lower, "en"):
		return "有线网络"
	case strings.Contains(lower, "utun"), strings.Contains(lower, "vpn"), strings.HasPrefix(lower, "tap"):
		return "VPN"
	default:
		return "网络接口"
	}
}

func listLANNetworks(selected map[string]bool) []DesktopLanNetwork {
	interfaces, _ := net.Interfaces()
	out := make([]DesktopLanNetwork, 0, len(interfaces))
	for _, iface := range interfaces {
		if iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		addresses := make([]string, 0, len(addrs))
		for _, addr := range addrs {
			ip, _, err := net.ParseCIDR(addr.String())
			if err != nil || ip.IsLoopback() {
				continue
			}
			addresses = append(addresses, ip.String())
		}
		if len(addresses) == 0 && iface.Flags&net.FlagUp == 0 {
			continue
		}
		sort.Strings(addresses)
		out = append(out, DesktopLanNetwork{
			ID: iface.Name, Name: iface.Name, Kind: networkKind(iface.Name),
			Addresses: addresses, Selected: selected[iface.Name],
			Up: iface.Flags&net.FlagUp != 0,
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Selected != out[j].Selected {
			return out[i].Selected
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// GetLanSettings returns the selectable networks, current selection and the
// actual bound port. It never reports a port for a stopped listener.
func (a *DesktopApp) GetLanSettings() (DesktopLanSettings, error) {
	selected, err := a.selectedLANNetworks(context.Background())
	if err != nil {
		return DesktopLanSettings{}, err
	}
	selectedSet := make(map[string]bool, len(selected))
	for _, id := range selected {
		selectedSet[id] = true
	}
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	a.mu.RUnlock()
	a.lanMu.RLock()
	port := a.lanListenPort
	a.lanMu.RUnlock()
	return DesktopLanSettings{Enabled: enabled, Networks: listLANNetworks(selectedSet), Port: port}, nil
}

// UpdateLanSettings persists the master switch and selected networks and
// restarts the LAN listener so unselected interfaces stop receiving at once.
func (a *DesktopApp) UpdateLanSettings(input DesktopLanSettingsUpdate) (DesktopLanSettings, error) {
	known := make(map[string]bool)
	for _, iface := range listLANNetworks(nil) {
		known[iface.ID] = true
	}
	selected := make([]string, 0, len(input.NetworkIDs))
	seen := make(map[string]bool)
	for _, id := range input.NetworkIDs {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		if !known[id] {
			return DesktopLanSettings{}, errors.New("要启用的网络接口不存在或已断开")
		}
		seen[id] = true
		selected = append(selected, id)
	}
	sort.Strings(selected)
	raw, err := json.Marshal(selected)
	if err != nil {
		return DesktopLanSettings{}, err
	}
	if err := a.store.SetMeta(context.Background(), metaLanNetworks, string(raw)); err != nil {
		return DesktopLanSettings{}, err
	}
	enabledValue := "false"
	if input.Enabled {
		enabledValue = "true"
	}
	if err := config.UpdateFile(a.configPath, config.Value{
		Section: "network", Key: "mdns", Value: enabledValue,
	}); err != nil {
		return DesktopLanSettings{}, err
	}
	a.mu.Lock()
	a.cfg.Network.MDNS = input.Enabled
	a.mu.Unlock()
	a.restartLanRuntime()
	return a.GetLanSettings()
}

func (a *DesktopApp) lanSelectionAllows(addr net.Addr) bool {
	if addr == nil {
		return false
	}
	host, _, err := net.SplitHostPort(addr.String())
	if err != nil {
		return false
	}
	if zone := strings.IndexByte(host, '%'); zone >= 0 {
		host = host[:zone]
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	selected, err := a.selectedLANNetworks(context.Background())
	if err != nil || len(selected) == 0 {
		return false
	}
	interfaces, _ := net.Interfaces()
	for _, iface := range interfaces {
		if !containsString(selected, iface.Name) ||
			iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, candidate := range addrs {
			_, network, err := net.ParseCIDR(candidate.String())
			if err == nil && network.Contains(ip) {
				return true
			}
		}
	}
	return false
}

// lanDiscoveryAddressAllowed applies the same selected-network rule to an
// mDNS address before it enters the dial cache. Browsing itself cannot be
// interface-scoped through the zeroconf library, so without this check an
// address heard on a VPN/public network would still be used for a direct dial.
func (a *DesktopApp) lanDiscoveryAddressAllowed(address string) bool {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return false
	}
	if zone := strings.IndexByte(host, '%'); zone >= 0 {
		host = host[:zone]
	}
	ip := net.ParseIP(host)
	if ip == nil || ip.IsLoopback() {
		return false
	}
	return a.lanSelectionAllows(&net.UDPAddr{IP: ip})
}

func containsString(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

func (a *DesktopApp) selectedLANInterfaceObjects(ctx context.Context) []net.Interface {
	selected, _ := a.selectedLANNetworks(ctx)
	selectedSet := make(map[string]bool, len(selected))
	for _, id := range selected {
		selectedSet[id] = true
	}
	interfaces, _ := net.Interfaces()
	out := make([]net.Interface, 0, len(selected))
	for _, iface := range interfaces {
		if selectedSet[iface.Name] && iface.Flags&net.FlagUp != 0 {
			out = append(out, iface)
		}
	}
	return out
}

func (a *DesktopApp) hasSelectedLAN() bool {
	// A selected interface that is down or has no address cannot host a
	// listener. Treat it as not available until the network returns.
	return len(a.selectedLANListenAddresses(context.Background())) > 0
}

// restartLanRuntime applies a settings change immediately: existing sessions
// are closed, advertisements removed, and only the newly selected networks
// are allowed to establish a new direct connection.
func (a *DesktopApp) restartLanRuntime() {
	a.stopLanDiscovery()
	a.stopLanPeerServer()
	a.stopUnpairedPairServer()
	a.stopLanFallbackWorker()
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	ctx := a.wailsCtx
	a.mu.RUnlock()
	if !enabled || !a.hasSelectedLAN() {
		// Nothing is listening any more, so stale addresses must not keep
		// showing devices as reachable (or be used for a direct dial).
		a.setLanAddresses(map[string]string{})
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	a.startLanDiscovery(ctx)
	if rt := a.syncRT.Load(); rt != nil {
		a.startLanPeerServer(ctx)
		a.startLanFallbackWorker(ctx)
	} else {
		// An unpaired desktop still needs its pairing listener back so other
		// devices can discover and click-pair with it.
		a.startUnpairedPairServer(ctx)
	}
}

//go:build windows || darwin

package main

import (
	"context"
	"errors"
	"net"
	"strconv"

	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

// selectedLANListenAddresses returns the concrete addresses of the user's
// selected, currently active interfaces. A wildcard listener is deliberately
// not used: an unselected interface must not receive an authenticated peer
// socket at all.
func (a *DesktopApp) selectedLANListenAddresses(ctx context.Context) []string {
	selected, err := a.selectedLANNetworks(ctx)
	if err != nil || len(selected) == 0 {
		return nil
	}
	set := make(map[string]bool, len(selected))
	for _, id := range selected {
		set[id] = true
	}
	interfaces, _ := net.Interfaces()
	seen := make(map[string]bool)
	out := make([]string, 0, len(selected)*2)
	for _, iface := range interfaces {
		if !set[iface.Name] || iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, addr := range addrs {
			ip, _, err := net.ParseCIDR(addr.String())
			if err != nil || ip.IsLoopback() {
				continue
			}
			host := ip.String()
			if ip.To4() == nil && ip.IsLinkLocalUnicast() {
				host += "%" + iface.Name
			}
			if !seen[host] {
				seen[host] = true
				out = append(out, host)
			}
		}
	}
	return out
}

// listenOnSelectedLAN binds one peer listener per selected interface address.
// All sockets share the same UDP port so the single LAN address:port shown in
// the UI and the mDNS record stay valid for every selected network.
func (a *DesktopApp) listenOnSelectedLAN(
	ctx context.Context, cfg quictransport.PeerServerConfig,
) ([]*quictransport.PeerServer, int, error) {
	addrs := a.selectedLANListenAddresses(ctx)
	if len(addrs) == 0 {
		return nil, 0, errors.New("没有可用的已选局域网地址")
	}
	var lastErr error
	for attempt := 0; attempt < 6; attempt++ {
		servers := make([]*quictransport.PeerServer, 0, len(addrs))
		port := 0
		ok := true
		for _, addr := range addrs {
			one := cfg
			one.ListenAddr = net.JoinHostPort(addr, strconv.Itoa(port))
			server, _, err := quictransport.ListenPeer(one)
			if err != nil {
				lastErr = err
				ok = false
				break
			}
			udpAddr, isUDP := server.Addr().(*net.UDPAddr)
			if !isUDP || udpAddr.Port <= 0 || udpAddr.Port > 65535 {
				_ = server.Close()
				lastErr = errors.New("局域网监听地址无效")
				ok = false
				break
			}
			if port == 0 {
				port = udpAddr.Port
			} else if udpAddr.Port != port {
				_ = server.Close()
				lastErr = errors.New("局域网监听端口不一致")
				ok = false
				break
			}
			servers = append(servers, server)
		}
		if ok && len(servers) == len(addrs) {
			return servers, port, nil
		}
		for _, server := range servers {
			_ = server.Close()
		}
	}
	if lastErr == nil {
		lastErr = errors.New("局域网监听启动失败")
	}
	return nil, 0, lastErr
}

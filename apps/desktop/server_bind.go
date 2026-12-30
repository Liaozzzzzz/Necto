//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
)

type localGroupBindMember struct {
	DeviceID     []byte `json:"device_id"`
	Name         string `json:"name"`
	Platform     uint8  `json:"platform"`
	IDPub        []byte `json:"id_pub"`
	XPub         []byte `json:"x_pub"`
	Capabilities uint64 `json:"capabilities"`
	JoinedAtMs   int64  `json:"joined_at_ms"`
}

type localGroupBindRequest struct {
	Token   string                 `json:"token"`
	GroupID []byte                 `json:"group_id"`
	Epoch   uint32                 `json:"epoch"`
	Members []localGroupBindMember `json:"members"`
}

type serverBindResponse struct {
	DeviceID      []byte `json:"device_id"`
	Ed25519Public []byte `json:"ed25519_public"`
}

type serverGroupInfo struct {
	GroupID       []byte `json:"group_id"`
	DeviceID      []byte `json:"device_id"`
	Ed25519Public []byte `json:"ed25519_public"`
}

type serverEndpoints struct {
	bind string
	info string
	hub  string
	// host is the URL host (with its port, if any); plain is true for an
	// unencrypted http:// or ws:// scheme.
	host  string
	plain bool
}

// serverEndpointsFromInput accepts the HTTP base URL printed by nectod, an
// explicit ws(s):// URL, or a bare host:port. It derives the admin HTTP base
// and the necto/1 WebSocket endpoint; it does not guess a QUIC port.
func serverEndpointsFromInput(raw string) (serverEndpoints, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return serverEndpoints{}, errors.New("请填写服务器地址")
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return serverEndpoints{}, errors.New("服务器地址格式不正确")
	}
	httpScheme := "http"
	wsScheme := "ws"
	switch strings.ToLower(u.Scheme) {
	case "https", "wss":
		httpScheme, wsScheme = "https", "wss"
	case "http", "ws":
	default:
		return serverEndpoints{}, errors.New("服务器地址应使用 http(s) 或 ws(s)")
	}
	host := u.Host
	hubPath := "/ws/v1"
	if u.Path != "" && !strings.HasPrefix(u.Path, "/api/") && u.Path != "/" {
		hubPath = u.Path
	}
	base := httpScheme + "://" + host
	return serverEndpoints{
		bind: base + "/api/group/bind",
		info: base + "/api/group/info",
		hub:  wsScheme + "://" + host + hubPath,
		host: host, plain: httpScheme == "http",
	}, nil
}

// isLoopbackHost reports whether a URL host names this machine: a literal
// 127.0.0.0/8 or ::1 address, or the "localhost" name (with any port).
func isLoopbackHost(host string) bool {
	hostname := host
	if h, _, err := net.SplitHostPort(host); err == nil {
		hostname = h
	}
	hostname = strings.Trim(hostname, "[]")
	if strings.EqualFold(strings.TrimSpace(hostname), "localhost") {
		return true
	}
	ip := net.ParseIP(hostname)
	return ip != nil && ip.IsLoopback()
}

func postServerJSON(ctx context.Context, endpoint string, body any, out any) (int, error) {
	payload, err := json.Marshal(body)
	if err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var problem struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(raw, &problem)
		message := strings.TrimSpace(problem.Error.Message)
		if message == "" {
			message = strings.TrimSpace(problem.Error.Code)
		}
		if message == "" {
			message = fmt.Sprintf("服务器返回 HTTP %d", resp.StatusCode)
		}
		return resp.StatusCode, errors.New(message)
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return resp.StatusCode, errors.New("服务器返回了无法识别的响应")
		}
	}
	return resp.StatusCode, nil
}

// ConnectLocalGroupToServer binds a local-only group to a server. With a token
// it claims an empty server via the one-time admin token and imports all local
// members. Without a token it attaches this already-admitted member by
// fetching the server's public group identity and verifying the group id.
//
// Existing local-group peers can repeat the no-token form with the same server
// URL after the first member has claimed the server.
func (a *DesktopApp) ConnectLocalGroupToServer(serverURL, token string) (DesktopStatus, error) {
	_, _ = serverURL, token
	// Local-pair groups are server-less by definition. A device that wants a
	// shared group joins it with a server pairing code; local pairs stay
	// untouched and keep working alongside the shared group.
	return DesktopStatus{}, errors.New("局域网配对的设备不能转换为服务器设备网络；请在服务器上生成配对码后加入服务器设备网络")
}

func (a *DesktopApp) applyServerBinding(ctx context.Context, groupID []byte, hubURL string, serverID, serverPub []byte) error {
	binding := localstore.HubBinding{
		URL: hubURL, DeviceID: append([]byte(nil), serverID...),
		IDPub: append([]byte(nil), serverPub...), GroupID: append([]byte(nil), groupID...),
	}
	if err := binding.Validate(); err != nil {
		return fmt.Errorf("无法保存服务器连接: %w", err)
	}
	// Remember the binding the device had before this switch so a failure to
	// start the new runtime can restore it instead of leaving a saved binding
	// with no running sync loop.
	previous, hadPrevious, prevErr := a.store.SharedGroup(ctx, false)
	if prevErr != nil {
		return prevErr
	}
	if err := a.store.SaveSharedGroup(ctx, binding.AsGroup()); err != nil {
		return err
	}
	a.stopWatcher()
	a.stopLanFallbackWorker()
	a.stopLanPeerServer()
	a.stopLanDiscovery()
	a.stopSync()
	a.syncRT.Store(nil)
	if err := a.initSync(ctx); err != nil {
		if hadPrevious {
			if restoreErr := a.store.SaveSharedGroup(ctx, previous); restoreErr == nil {
				if restartErr := a.initSync(ctx); restartErr == nil {
					a.mu.RLock()
					wailsCtx := a.wailsCtx
					a.mu.RUnlock()
					a.startPairedRuntime(wailsCtx)
					a.notifyStatus()
				}
			}
		} else if deleteErr := a.store.DeleteSharedGroups(ctx); deleteErr != nil {
			log.Printf("necto: could not remove failed server binding: %v", deleteErr)
		}
		return fmt.Errorf("服务器绑定已保存，但启动同步服务失败: %w", err)
	}
	a.mu.RLock()
	wailsCtx := a.wailsCtx
	a.mu.RUnlock()
	a.startPairedRuntime(wailsCtx)
	a.notifyStatus()
	a.emit(eventDevicesChanged, nil)
	return nil
}

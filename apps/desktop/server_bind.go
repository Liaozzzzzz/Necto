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

func (a *DesktopApp) localGroupDescriptor(ctx context.Context) (localGroupBindRequest, error) {
	var req localGroupBindRequest
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return req, errors.New("本地同步服务尚未就绪")
	}
	binding, ok, err := a.store.GetHubBinding(ctx)
	if err != nil {
		return req, err
	}
	if !ok || !isLocalGroupBinding(binding) {
		return req, errors.New("只有尚未连接服务器的纯局域网设备网络可以绑定服务器")
	}
	epoch := rt.service.Status().Epoch
	if epoch == 0 {
		epoch = 1
	}
	req.GroupID = append([]byte(nil), binding.GroupID...)
	req.Epoch = epoch
	nowMs := a.now().UnixMilli()
	req.Members = append(req.Members, localGroupBindMember{
		DeviceID: append([]byte(nil), rt.identity.DeviceID...), Name: a.cfg.Device.Name,
		Platform: localPlatform(), IDPub: append([]byte(nil), rt.identity.Ed25519Public...),
		XPub:         append([]byte(nil), rt.identity.X25519Public...),
		Capabilities: rt.service.Capabilities(), JoinedAtMs: nowMs,
	})
	peers, err := a.store.ListPeers(ctx, false)
	if err != nil {
		return req, err
	}
	for _, peer := range peers {
		// Peers from a previous group can remain in the local table after this
		// device was itself removed. Never import them as members of a new
		// local group: only this binding's group is part of the roster.
		if peer.State != localstore.PeerActive || bytes.Equal(peer.DeviceID, rt.identity.DeviceID) ||
			!bytes.Equal(peer.GroupID, binding.GroupID) {
			continue
		}
		req.Members = append(req.Members, localGroupBindMember{
			DeviceID: append([]byte(nil), peer.DeviceID...), Name: peer.Name,
			Platform: peer.Platform, IDPub: append([]byte(nil), peer.IDPub...),
			XPub: append([]byte(nil), peer.XPub...), Capabilities: peer.Capabilities,
			JoinedAtMs: peer.JoinedAtMs,
		})
	}
	return req, nil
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
	a.joinMu.Lock()
	defer a.joinMu.Unlock()

	ctx := context.Background()
	req, err := a.localGroupDescriptor(ctx)
	if err != nil {
		return DesktopStatus{}, err
	}
	binding, _, err := a.store.GetHubBinding(ctx)
	if err != nil {
		return DesktopStatus{}, err
	}
	endpoints, err := serverEndpointsFromInput(serverURL)
	if err != nil {
		return DesktopStatus{}, err
	}
	// The no-token path trusts the Ed25519 public key the server reports over
	// this channel. Over plain http/ws anyone on the path could substitute
	// their own key, so only allow it for a server on this machine.
	if endpoints.plain && !isLoopbackHost(endpoints.host) {
		return DesktopStatus{}, errors.New("非本机地址必须使用 https（或 wss）连接服务器，否则服务器身份可能被伪造；请为服务器配置 TLS 反向代理。")
	}
	var serverID, serverPub []byte
	token = strings.TrimSpace(token)
	if token != "" {
		req.Token = token
		var result serverBindResponse
		if _, err := postServerJSON(ctx, endpoints.bind, req, &result); err != nil {
			return DesktopStatus{}, fmt.Errorf("绑定服务器失败: %w", err)
		}
		serverID, serverPub = result.DeviceID, result.Ed25519Public
	} else {
		infoReq, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoints.info, nil)
		if err != nil {
			return DesktopStatus{}, err
		}
		resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(infoReq)
		if err != nil {
			return DesktopStatus{}, fmt.Errorf("读取服务器设备网络信息失败: %w", err)
		}
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return DesktopStatus{}, errors.New("服务器不支持读取设备网络信息")
		}
		var info serverGroupInfo
		if err := json.Unmarshal(raw, &info); err != nil {
			return DesktopStatus{}, errors.New("服务器返回了无法识别的设备网络信息")
		}
		if !bytes.Equal(info.GroupID, binding.GroupID) {
			return DesktopStatus{}, errors.New("这台服务器上还没有绑定当前局域网设备网络，请先在主设备上用绑定令牌完成绑定")
		}
		serverID, serverPub = info.DeviceID, info.Ed25519Public
	}
	if len(serverID) != 16 || len(serverPub) != 32 {
		return DesktopStatus{}, errors.New("服务器返回的身份信息不完整")
	}
	if err := a.applyServerBinding(ctx, binding.GroupID, endpoints.hub, serverID, serverPub); err != nil {
		return DesktopStatus{}, err
	}
	return a.GetStatus()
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
	previous, hadPrevious, prevErr := a.store.GetHubBinding(ctx)
	if prevErr != nil {
		return prevErr
	}
	if err := a.store.SaveHubBinding(ctx, binding); err != nil {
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
			if restoreErr := a.store.SaveHubBinding(ctx, previous); restoreErr == nil {
				if restartErr := a.initSync(ctx); restartErr == nil {
					a.mu.RLock()
					wailsCtx := a.wailsCtx
					a.mu.RUnlock()
					a.startPairedRuntime(wailsCtx)
					a.notifyStatus()
				}
			}
		} else if deleteErr := a.store.DeleteHubBinding(ctx); deleteErr != nil {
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

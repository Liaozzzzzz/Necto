//go:build windows || darwin

package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/service"
	"github.com/liaozzzzzz/necto/core/wss"
	qrcode "github.com/skip2/go-qrcode"
	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

const eventTransferChanged = "transfer:changed"
const eventDevicesChanged = "devices:changed"
const eventPairingSAS = "pairing:join-sas"
const lanPairResolveTimeout = 3 * time.Second

func localPlatform() uint8 {
	switch runtime.GOOS {
	case "windows":
		return uint8(protocol.PlatformWindows)
	case "darwin":
		return uint8(protocol.PlatformMacOS)
	case "linux":
		return uint8(protocol.PlatformLinux)
	default:
		return 0
	}
}

func hexID(id []byte) string { return hex.EncodeToString(id) }

// JoinHub consumes a one-time necto://pair URI from the device page. A
// successful join persists the binding and keys, then starts the normal sync
// loop without restarting the desktop process.
func (a *DesktopApp) JoinHub(uri string) (desktopPairingView, error) {
	return a.joinPairingURI(uri, false)
}

// joinPairingURI joins a pairing code. Local-group invitations are accepted
// only through the LAN pairing paths; the server join entry must not accept a
// local invitation as if it were a shared-group code.
func (a *DesktopApp) joinPairingURI(uri string, allowLocalGroup bool) (desktopPairingView, error) {
	a.joinMu.Lock()
	defer a.joinMu.Unlock()

	var out desktopPairingView
	uri = strings.TrimSpace(uri)
	if uri == "" {
		return out, errors.New("请粘贴可信设备生成的配对码。")
	}
	if parsed, parseErr := pairing.ParseURI(uri); parseErr == nil &&
		parsed.IsLocalGroupInvite() && !allowLocalGroup {
		return out, errors.New("局域网配对请使用“附近设备”里的配对或扫码入口。")
	}
	// A device may belong to one shared group plus multiple local pairs. Only
	// a second shared group is forbidden; local invitations remain valid while
	// the shared runtime is already running, and a local-only runtime may join
	// its first server group through this same entry point.
	if parsed, parseErr := pairing.ParseURI(uri); parseErr == nil &&
		len(parsed.HubDeviceID) > 0 {
		if _, ok, err := a.store.SharedGroup(context.Background(), false); err != nil {
			return out, err
		} else if ok {
			return out, errors.New("这台设备已经加入一个服务器设备网络，不能重复加入第二个。")
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	// The SAS prompt must not outlive the join deadline; JoinLAN itself
	// gives up after 35s, so a 40s prompt here would otherwise report a
	// timeout after the caller has already moved on.
	confirmSAS := func(sas, inviterName string) (bool, error) {
		return a.confirmPairingSASWithWait(sas, inviterName, sasWaitWithin(ctx, 40*time.Second))
	}
	root := a.cfg.Storage.Root
	ks, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		return out, fmt.Errorf("打开本机密钥库失败: %w", err)
	}
	defer ks.Close()
	id, err := ks.LoadIdentity(ctx)
	if err != nil {
		if errors.Is(err, keystore.ErrIdentityNotFound) {
			return out, errors.New("本机设备身份不存在，请重新启动 Necto 后再试")
		}
		return out, fmt.Errorf("读取本机设备身份失败: %w", err)
	}
	defer id.Wipe()

	var result service.JoinResult
	viaLAN := false
	localInvite := false
	if parsed, parseErr := pairing.ParseURI(uri); parseErr == nil && parsed.IsLocalGroupInvite() {
		localInvite = true
	}
	if parsed, parseErr := pairing.ParseURI(uri); parseErr == nil &&
		(len(parsed.HubDeviceID) == 16 && len(parsed.HubEd25519Public) == 32 || localInvite) {
		// Prefer a LAN inviter. This is the only path that works while the
		// server is unreachable, and it also avoids a hub round-trip when both
		// devices share a network. Use the address already found by the
		// background LAN discovery when possible; otherwise (or if that
		// address went stale) ask mDNS on demand.
		inviterID := hex.EncodeToString(parsed.InviterDeviceID)
		attempts := make([]string, 0, 2)
		if cached := a.lanAddress(inviterID); cached != "" {
			attempts = append(attempts, cached)
		}
		resolved := false
		resolveInviter := func() {
			if resolved {
				return
			}
			resolved = true
			discoverCtx, cancelDiscover := context.WithTimeout(ctx, lanPairResolveTimeout)
			entry, discoverErr := discovery.ResolveService(discoverCtx, inviterID, a.cfg.Network.MDNSName, lanPairResolveTimeout)
			cancelDiscover()
			if discoverErr != nil || entry.Address == "" {
				return
			}
			for _, existing := range attempts {
				if existing == entry.Address {
					return
				}
			}
			attempts = append(attempts, entry.Address)
		}
		if len(attempts) == 0 {
			resolveInviter()
		}
		for i := 0; i < len(attempts); i++ {
			viaLAN = true
			result, err = service.JoinLAN(ctx, service.JoinLANOptions{
				Store: a.store, KeyStore: ks, Identity: id, URI: uri,
				DeviceName: a.cfg.Device.Name, Platform: localPlatform(),
				Endpoint: attempts[i], Rand: rand.Reader, Now: time.Now, Timeout: 35 * time.Second,
				ConfirmSASWithInviter: confirmSAS,
			})
			if err == nil {
				break
			}
			viaLAN = false
			// A LAN-resolved inviter might be an older build or the
			// connection could have dropped; an unreachable hub will fail
			// quickly on its own, while a hub-routed invitation still works.
			// Invitation-level answers are conclusive though.
			if errors.Is(err, pairing.ErrInvitationExpired) ||
				errors.Is(err, pairing.ErrInvitationUsed) ||
				errors.Is(err, pairing.ErrInvitationCanceled) ||
				strings.Contains(err.Error(), "SAS confirmation") {
				// The user already answered the SAS prompt (or the invitation
				// was refused). Do not fall through to the hub path and ask
				// again.
				if strings.Contains(err.Error(), "SAS confirmation") {
					return out, errors.New("已取消配对。请确认另一台设备显示的 6 位验证码后重试。")
				}
				return out, err
			}
			// A cached address may be stale. Try mDNS once before giving up
			// on the LAN path and falling back to the server relay.
			if i == len(attempts)-1 {
				resolveInviter()
			}
		}
	}
	if localInvite && !viaLAN && err == nil {
		err = errors.New("局域网配对失败：请确认两台设备在同一局域网且配对码仍在有效期内")
	}
	if !viaLAN && !localInvite {
		result, err = service.Join(ctx, service.JoinOptions{
			Store: a.store, KeyStore: ks, Identity: id, URI: uri,
			DeviceName: a.cfg.Device.Name, Platform: localPlatform(),
			Rand: rand.Reader, Now: time.Now, Timeout: 35 * time.Second,
			ConfirmSASWithInviter: confirmSAS,
		})
	}
	if err != nil {
		switch {
		case errors.Is(err, pairing.ErrInvitationUsed), errors.Is(err, pairing.ErrInvitationCanceled):
			return out, errors.New("这个配对码已失效（已使用或已取消），请在另一台设备上重新生成")
		case errors.Is(err, pairing.ErrInvitationExpired):
			return out, errors.New("这个配对码已过期，请在另一台设备上重新生成")
		case strings.Contains(err.Error(), "SAS confirmation"):
			return out, errors.New("已取消配对。请确认另一台设备显示的 6 位验证码后重试。")
		}
		return out, err
	}
	a.mu.Lock()
	a.revoked = false
	a.lastError = ""
	a.mu.Unlock()
	if err := a.store.SetMeta(context.Background(), metaHubRevoked, "0"); err != nil {
		return out, fmt.Errorf("配对已保存，但清除移除标记失败：%w", err)
	}
	if a.syncRT.Load() != nil {
		// Pairing wrote a new group through a separate keystore handle. Rebuild
		// the runtime so it loads the full registry and all group keys; an
		// already-running shared/local runtime must not block this.
		a.stopSync()
		a.syncRT.Store(nil)
	}
	if err := a.initSync(context.Background()); err != nil {
		return out, fmt.Errorf("配对已保存，但启动同步服务失败：%w", err)
	}
	a.mu.RLock()
	wailsCtx := a.wailsCtx
	a.mu.RUnlock()
	a.startPairedRuntime(wailsCtx)
	a.notifyStatus()
	a.emit(eventDevicesChanged, nil)
	return desktopPairingView{
		DeviceID: hexID(id.DeviceID), HubURL: result.Binding.URL,
		SAS: result.SAS, Epoch: result.KeyEpoch,
	}, nil
}

// CreateLocalGroup adds a new two-device local-pair group. It never resets
// shared-group state and never blocks on other local groups: a device may be in
// one shared group and several local groups at the same time. The LAN pairing
// flows use this pending group to issue a one-time invitation.
func (a *DesktopApp) CreateLocalGroup() (DesktopStatus, error) {
	a.joinMu.Lock()
	defer a.joinMu.Unlock()

	ctx := context.Background()
	ks, err := keystore.Open(ctx, filepath.Join(a.cfg.Storage.Root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(a.cfg.Storage.Root, "master.key")})
	if err != nil {
		return DesktopStatus{}, fmt.Errorf("打开本机密钥库失败: %w", err)
	}
	defer ks.Close()
	id, err := ks.LoadIdentity(ctx)
	if err != nil {
		return DesktopStatus{}, fmt.Errorf("读取本机设备身份失败: %w", err)
	}
	defer id.Wipe()
	if _, err := a.store.BindDeviceID(ctx, id.DeviceID); err != nil {
		return DesktopStatus{}, fmt.Errorf("保存本机设备身份失败: %w", err)
	}
	groupID, err := ids.NewGroupID()
	if err != nil {
		return DesktopStatus{}, err
	}
	key, err := keygrant.NewGroupKey(rand.Reader)
	if err != nil {
		return DesktopStatus{}, err
	}
	if err := ks.StoreGroupKeys(ctx, groupID, []keygrant.KeyEntry{{Epoch: 1, Key: key}}); err != nil {
		return DesktopStatus{}, fmt.Errorf("保存本地设备网络密钥失败: %w", err)
	}
	nowMs := a.now().UnixMilli()
	if err := a.store.UpsertGroup(ctx, localstore.Group{
		GroupID: groupID, Kind: localstore.GroupLocalPair, State: localstore.GroupPending,
		CreatedAtMs: nowMs, PendingExpiresAtMs: nowMs + 30*60*1000,
	}); err != nil {
		return DesktopStatus{}, fmt.Errorf("保存本地设备网络失败: %w", err)
	}
	if err := a.store.UpsertMember(ctx, localstore.Peer{
		DeviceID: id.DeviceID, GroupID: groupID, Name: a.cfg.Device.Name,
		Platform: localPlatform(), Capabilities: wss.DefaultCapabilities,
		IDPub: id.Ed25519Public, XPub: id.X25519Public, JoinedAtMs: nowMs,
	}); err != nil {
		return DesktopStatus{}, fmt.Errorf("保存本地设备网络成员失败: %w", err)
	}
	if err := a.store.SetMeta(ctx, metaHubRevoked, "0"); err != nil {
		return DesktopStatus{}, err
	}
	a.mu.Lock()
	a.revoked = false
	a.lastError = ""
	wailsCtx := a.wailsCtx
	a.mu.Unlock()
	// Rebuild the runtime so the new group's key and members are loaded.
	a.stopSync()
	if err := a.initSync(ctx); err != nil {
		return DesktopStatus{}, fmt.Errorf("启动本地设备网络失败: %w", err)
	}
	a.startPairedRuntime(wailsCtx)
	a.notifyStatus()
	a.emit(eventDevicesChanged, nil)
	return a.GetStatus()
}

// confirmPairingSAS shows the six-digit code and the inviter's display name
// while the candidate waits before sending PairConfirm. It is the desktop
// candidate's equivalent of the phone's SAS dialog. Without a Wails context
// (tests or headless callers) the pairing continues, matching the previous
// behavior.
func (a *DesktopApp) confirmPairingSAS(sas, inviterName string) (bool, error) {
	return a.confirmPairingSASWithWait(sas, inviterName, 0)
}

// sasWaitWithin bounds the SAS confirmation wait to at most maxWait and to
// one second less than ctx's remaining time, so the prompt never outlives the
// caller's deadline.
func sasWaitWithin(ctx context.Context, maxWait time.Duration) time.Duration {
	if maxWait <= 0 {
		maxWait = 40 * time.Second
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		return maxWait
	}
	if remaining := time.Until(deadline) - time.Second; remaining < maxWait {
		return remaining
	}
	return maxWait
}

// confirmPairingSASWithWait is confirmPairingSAS with an explicit prompt
// timeout. maxWait <= 0 selects the default 40s.
func (a *DesktopApp) confirmPairingSASWithWait(sas, inviterName string, maxWait time.Duration) (bool, error) {
	a.mu.RLock()
	wailsCtx := a.wailsCtx
	a.mu.RUnlock()
	if wailsCtx == nil {
		return true, nil
	}
	answer := make(chan bool, 1)
	a.pairConfirmMu.Lock()
	if a.pairConfirmCh != nil {
		a.pairConfirmMu.Unlock()
		return false, errors.New("另一轮配对确认正在进行，请稍后再试。")
	}
	a.pairConfirmCh = answer
	a.pairConfirmMu.Unlock()
	defer func() {
		a.pairConfirmMu.Lock()
		if a.pairConfirmCh == answer {
			a.pairConfirmCh = nil
		}
		a.pairConfirmMu.Unlock()
	}()
	// The renderer shows the custom modal and answers through
	// AnswerPairingConfirmation. The event carries the short code and public
	// display name only; the reply is a boolean and no key material crosses
	// the bridge.
	a.emit(eventPairingSAS, map[string]any{"sas": sas, "inviterName": inviterName})
	if maxWait <= 0 {
		maxWait = 40 * time.Second
	}
	timer := time.NewTimer(maxWait)
	defer timer.Stop()
	select {
	case ok := <-answer:
		return ok, nil
	case <-wailsCtx.Done():
		return false, nil
	case <-timer.C:
		return false, nil
	}
}

// AnswerPairingConfirmation is called by the in-app SAS modal. It resolves the
// blocked JoinHub call after the user compares the code on both devices.
func (a *DesktopApp) AnswerPairingConfirmation(accept bool) error {
	a.pairConfirmMu.Lock()
	answer := a.pairConfirmCh
	a.pairConfirmMu.Unlock()
	if answer == nil {
		return errors.New("当前没有等待确认的配对。")
	}
	select {
	case answer <- accept:
		return nil
	default:
		return errors.New("配对确认已经提交。")
	}
}

// CreatePairingInvitation asks the connected sync service for a one-time QR
// payload for the shared (server) group. Local pairing has its own QR entry
// through CreateLocalPairingInvitation and does not require a server.
func (a *DesktopApp) CreatePairingInvitation() (desktopInvitation, error) {
	var out desktopInvitation
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return out, errors.New("请先完成配对，再生成配对码。")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, ok, err := a.store.SharedGroup(ctx, false); err != nil {
		return out, err
	} else if !ok {
		return out, errors.New("当前未连接服务器。要与附近设备配对，请生成本机二维码，或扫描附近的局域网设备。")
	}
	if !rt.service.Status().Connected {
		return out, errors.New("当前未连接服务器，连接后才能生成邀请配对码。")
	}
	view, err := rt.service.CreateInvitation(ctx, service.InvitationOptions{TTL: 5 * time.Minute})
	if err != nil {
		return out, err
	}
	return encodeDesktopInvitation(view)
}

// latestPendingLocalGroup returns the newest invitation-only local group.
func (a *DesktopApp) latestPendingLocalGroup(ctx context.Context) (localstore.Group, error) {
	groups, err := a.store.ListGroups(ctx, true)
	if err != nil {
		return localstore.Group{}, err
	}
	for i := len(groups) - 1; i >= 0; i-- {
		if groups[i].Kind == localstore.GroupLocalPair && groups[i].State == localstore.GroupPending {
			return groups[i], nil
		}
	}
	return localstore.Group{}, errors.New("没有等待配对的本机局域网组")
}

// createLocalPairingInvitation prepares a fresh local group and returns its
// one-time invitation. The inviter can show it as a QR code for a nearby
// device to scan, or deliver it over an authenticated LAN pairing session.
func (a *DesktopApp) createLocalPairingInvitation(ctx context.Context) (desktopInvitation, error) {
	if _, err := a.CreateLocalGroup(); err != nil {
		return desktopInvitation{}, err
	}
	group, err := a.latestPendingLocalGroup(ctx)
	if err != nil {
		return desktopInvitation{}, err
	}
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return desktopInvitation{}, errors.New("本机同步服务尚未就绪，请稍后重试。")
	}
	view, err := rt.service.CreateLocalInvitation(ctx, group.GroupID, service.InvitationOptions{TTL: 5 * time.Minute})
	if err != nil {
		return desktopInvitation{}, err
	}
	return encodeDesktopInvitation(view)
}

// CreateLocalPairingInvitation creates a fresh local-pair invitation and
// returns a QR code that another device can scan. It is device-local and does
// not require a server or an existing server group.
func (a *DesktopApp) CreateLocalPairingInvitation() (desktopInvitation, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return a.createLocalPairingInvitation(ctx)
}

func encodeDesktopInvitation(view service.InvitationView) (desktopInvitation, error) {
	png, err := qrcode.Encode(view.URI, qrcode.Medium, 320)
	if err != nil {
		return desktopInvitation{}, err
	}
	return desktopInvitation{
		URI: view.URI, QRDataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(png),
		ExpiresAtMs: view.ExpiresAtMs,
	}, nil
}

// PendingPairings returns SAS codes for candidates that already consumed a
// local invitation and are waiting for the final PairConfirm. The UI polls it
// while the invitation dialog is open.
func (a *DesktopApp) PendingPairings() []desktopPairingPending {
	out := []desktopPairingPending{}
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return out
	}
	for _, p := range rt.service.PendingPairings() {
		out = append(out, desktopPairingPending{DeviceID: hexID(p.DeviceID), SAS: p.SAS})
	}
	return out
}

// GetDevices returns the local device and every active peer. Online is based on
// the latest authenticated DevList; it is never fabricated from last-seen time.
func (a *DesktopApp) GetDevices() ([]desktopDevice, error) {
	ctx := context.Background()
	devices, err := a.store.ListDevices(ctx)
	if err != nil {
		return nil, err
	}
	groupKinds := map[string]localstore.GroupKind{}
	pendingGroups := map[string]struct{}{}
	if gs, gerr := a.store.ListGroups(ctx, true); gerr == nil {
		for _, g := range gs {
			if g.State == localstore.GroupPending {
				// Invitation-only local groups are not device networks yet.
				pendingGroups[string(g.GroupID)] = struct{}{}
				continue
			}
			if g.State == localstore.GroupActive {
				groupKinds[string(g.GroupID)] = g.Kind
			}
		}
	}
	a.mu.RLock()
	cfg := a.cfg
	a.mu.RUnlock()
	onlineSelf := false
	onlinePeers := map[string]bool{}
	directOnline := map[string]bool{}
	lanDiscovered := map[string]bool{}
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		st := rt.service.Status()
		onlineSelf = st.Connected
		onlinePeers = rt.service.OnlineDevices()
		directOnline = rt.service.DirectOnlineDevices()
	}
	for _, id := range a.lanCandidateIDs() {
		lanDiscovered[id] = true
	}
	localID, err := a.store.EnsureDeviceID(ctx)
	if err != nil {
		return nil, err
	}
	nowMs := a.now().UnixMilli()
	out := make([]desktopDevice, 0, len(devices)+1)
	out = append(out, desktopDevice{
		DeviceID: localID, Name: cfg.Device.Name, Platform: localPlatform(),
		Online: onlineSelf, Local: true,
	})
	for _, d := range devices {
		if hexID(d.DeviceID) == localID {
			continue
		}
		if len(d.Groups) > 0 {
			visible := false
			for _, gid := range d.Groups {
				if _, pending := pendingGroups[string(gid)]; !pending {
					visible = true
					break
				}
			}
			if !visible {
				continue
			}
		}
		perms, permErr := a.store.GetPeerPermissions(ctx, d.DeviceID)
		if permErr != nil {
			perms = localstore.DefaultPeerPermissions(d.DeviceID)
		}
		serverOnline := onlinePeers[string(d.DeviceID)]
		directOnlineNow := directOnline[string(d.DeviceID)]
		lanSessionNow := a.lanSessionMgr().online(hexID(d.DeviceID))
		lanDirectOnline := directOnlineNow || lanSessionNow
		lanPresenceNow := a.lanPresenceFresh(hexID(d.DeviceID), nowMs)
		lanDiscoveredNow := lanDiscovered[hexID(d.DeviceID)]
		viaServer, viaLAN := false, false
		lanLastOK := a.lanLastSuccessAt(hexID(d.DeviceID))
		accesses := make([]desktopDeviceAccess, 0, len(d.Groups))
		routes := make([]desktopDeviceRoute, 0, len(d.Groups)*2)
		for _, gid := range d.Groups {
			kind, active := groupKinds[string(gid)]
			if !active {
				continue
			}
			groupHex := hexID(gid)
			accessKind := "local"
			switch kind {
			case localstore.GroupShared:
				viaServer = true
				accessKind = "server"
			case localstore.GroupLocalPair:
				viaLAN = true
			}
			accesses = append(accesses, desktopDeviceAccess{
				GroupID: groupHex, Kind: accessKind, State: "active",
			})
			// Both access kinds can use an authenticated LAN direct route.
			// mDNS discovery alone is a hint, never a connected route.
			lanState, lanSource := "unknown", "lan"
			if lanDirectOnline || lanPresenceNow {
				lanState, lanSource = "connected", "lan_direct"
			} else if lanDiscoveredNow {
				lanState, lanSource = "discovered", "lan_discovery"
			}
			lastLAN := lanLastOK
			if lanState == "connected" && lastLAN == 0 {
				lastLAN = nowMs
			}
			routes = append(routes, desktopDeviceRoute{
				GroupID: groupHex, Transport: "lan", State: lanState,
				Source: lanSource, LastOKMs: lastLAN,
			})
			if kind == localstore.GroupShared {
				serverState := "unknown"
				var serverLastOK int64
				if serverOnline {
					serverState, serverLastOK = "connected", nowMs
				}
				routes = append(routes, desktopDeviceRoute{
					GroupID: groupHex, Transport: "server", State: serverState,
					Source: "server", LastOKMs: serverLastOK,
				})
			}
		}
		out = append(out, desktopDevice{
			DeviceID: hexID(d.DeviceID), Name: d.Name, Platform: d.Platform,
			// Derived sort/filter value only: connected requires a live
			// authenticated session (or a recent successful exchange). mDNS
			// discovery is not enough. Routes above carry the actual source.
			Online:       serverOnline || lanDirectOnline || lanPresenceNow,
			ServerOnline: serverOnline, DirectOnline: lanDirectOnline,
			LanDiscovered: lanDiscoveredNow,
			JoinedAtMs:    d.JoinedAtMs, LastSeenMs: d.LastSeenMs,
			LanAddress: a.lanAddress(hexID(d.DeviceID)), LanLastSuccessMs: lanLastOK,
			SendMask: int(perms.SendMask), ReceiveMask: int(perms.RecvMask),
			SendEnabled: perms.SendEnabled, ReceiveEnabled: perms.RecvEnabled,
			RemoteSendMask: int(perms.RemoteSendMask), RemoteRecvMask: int(perms.RemoteRecvMask),
			ViaServer: viaServer, ViaLAN: viaLAN, Accesses: accesses, Routes: routes,
		})
	}
	return out, nil
}

// SetPeerPermissions updates this device's content consent for one peer. A
// changed snapshot is announced in the background; local consent is enforced
// immediately even if the peer is offline.
func (a *DesktopApp) SetPeerPermissions(deviceID string, sendMask, receiveMask int) (DesktopPeerPermissions, error) {
	rt := a.syncRT.Load()
	id, err := hex.DecodeString(strings.TrimSpace(deviceID))
	if err != nil || len(id) != 16 {
		return DesktopPeerPermissions{}, errors.New("无效的设备 ID")
	}
	if sendMask < 0 || sendMask > int(protocol.ContentMaskAll) ||
		receiveMask < 0 || receiveMask > int(protocol.ContentMaskAll) {
		return DesktopPeerPermissions{}, errors.New("内容权限包含未知类别")
	}
	ctx := context.Background()
	var perms localstore.PeerPermissions
	if rt != nil && rt.service != nil {
		perms, err = rt.service.SetPeerPermissions(ctx, id,
			protocol.ContentMask(sendMask), protocol.ContentMask(receiveMask))
	} else {
		// Paused or not yet connected: persist the local consent and let the
		// next runtime announce it with its bumped revision.
		if peer, peerErr := a.store.GetPeer(ctx, id); peerErr != nil || peer.State != localstore.PeerActive {
			return DesktopPeerPermissions{}, errors.New("请先完成配对，再设置设备权限。")
		}
		perms, err = a.store.SetLocalPeerPermissions(ctx, id,
			protocol.ContentMask(sendMask), protocol.ContentMask(receiveMask), a.now().UnixMilli())
	}
	if err != nil {
		return DesktopPeerPermissions{}, err
	}
	a.emit(eventStatusChanged, nil)
	a.emit(eventDevicesChanged, nil)
	return DesktopPeerPermissions{
		DeviceID: hexID(perms.PeerID), SendMask: int(perms.SendMask),
		ReceiveMask: int(perms.RecvMask), SendEnabled: perms.SendEnabled,
		ReceiveEnabled: perms.RecvEnabled,
		RemoteSendMask: int(perms.RemoteSendMask),
		RemoteRecvMask: int(perms.RemoteRecvMask),
	}, nil
}

// SetSyncPermissions updates the device-wide content permission defaults.
// Existing per-device category overrides are reset to the new defaults; the
// per-device direction switches are preserved (Android parity).
func (a *DesktopApp) SetSyncPermissions(sendMask, receiveMask int) (DesktopSyncPermissions, error) {
	if sendMask < 0 || sendMask > int(protocol.ContentMaskAll) ||
		receiveMask < 0 || receiveMask > int(protocol.ContentMaskAll) {
		return DesktopSyncPermissions{}, errors.New("内容权限包含未知类别")
	}
	ctx := context.Background()
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		if err := rt.service.SetGlobalContentPermissions(ctx,
			protocol.ContentMask(sendMask), protocol.ContentMask(receiveMask)); err != nil {
			return DesktopSyncPermissions{}, err
		}
	} else {
		// Global defaults are a local preference and are allowed before pairing
		// or while sync is paused.
		if err := a.store.SetPermissionDefaults(ctx,
			protocol.ContentMask(sendMask), protocol.ContentMask(receiveMask), a.now().UnixMilli()); err != nil {
			return DesktopSyncPermissions{}, err
		}
	}
	a.emit(eventStatusChanged, nil)
	a.emit(eventDevicesChanged, nil)
	return DesktopSyncPermissions{SendMask: sendMask, ReceiveMask: receiveMask}, nil
}

// SetPeerSyncControl changes one device's send/receive master switches.
// Turning a direction on selects every category; turning it off clears them.
func (a *DesktopApp) SetPeerSyncControl(deviceID string, sendEnabled, receiveEnabled bool) (DesktopPeerPermissions, error) {
	id, err := hex.DecodeString(strings.TrimSpace(deviceID))
	if err != nil || len(id) != 16 {
		return DesktopPeerPermissions{}, errors.New("无效的设备 ID")
	}
	ctx := context.Background()
	var perms localstore.PeerPermissions
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		perms, err = rt.service.SetPeerPermissionControl(ctx, id, sendEnabled, receiveEnabled)
	} else {
		if peer, peerErr := a.store.GetPeer(ctx, id); peerErr != nil || peer.State != localstore.PeerActive {
			return DesktopPeerPermissions{}, errors.New("该设备不在当前设备网络中")
		}
		perms, err = a.store.SetPeerEnabled(ctx, id, sendEnabled, receiveEnabled, a.now().UnixMilli())
	}
	if err != nil {
		return DesktopPeerPermissions{}, err
	}
	a.emit(eventStatusChanged, nil)
	a.emit(eventDevicesChanged, nil)
	return DesktopPeerPermissions{
		DeviceID: hexID(perms.PeerID), SendMask: int(perms.SendMask),
		ReceiveMask: int(perms.RecvMask), SendEnabled: perms.SendEnabled,
		ReceiveEnabled: perms.RecvEnabled,
		RemoteSendMask: int(perms.RemoteSendMask),
		RemoteRecvMask: int(perms.RemoteRecvMask),
	}, nil
}

// SendFiles sends local files through the active sync service. The service
// creates one group-scoped copy per active group (shared origin_id, distinct
// transfer/manifest ids), then routes each target LAN-first with the same
// transfer's hub fallback. NOTE: unlike the App's background share queue this
// Wails call waits for the whole fan-out (SendFileTo's Phase 2 wg.Wait): the
// call returns only after every copy's LAN attempt/hub offer has finished.
func (a *DesktopApp) SendFiles(paths []string) ([]desktopTransferResult, error) {
	results := make([]desktopTransferResult, 0, len(paths))
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return results, errors.New("请先完成配对，再发送文件。")
	}
	for _, path := range paths {
		path = strings.TrimSpace(path)
		if path == "" {
			continue
		}
		// A single SendFileTo call persists every group copy and may perform a
		// full LAN transfer for the first copy before it reaches the next
		// group. It is not a request-latency operation: the 30s cap used to
		// cancel multi-group fanout mid-file, leaving later groups without a
		// target and the in-flight target stuck in sending. Stage-level
		// timeouts (dial/accept/chunk) already bound network waits.
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
		id, err := rt.service.SendFileTo(ctx, path, nil)
		cancel()
		if err != nil {
			return results, fmt.Errorf("发送 %s 失败: %w", filepath.Base(path), err)
		}
		results = append(results, desktopTransferResult{
			Path: path, Name: filepath.Base(path), TransferID: hexID(id),
		})
	}
	if len(results) > 0 {
		a.emit(eventTransferChanged, paths)
	}
	return results, nil
}

// CancelTransfer cancels one in-flight incoming or outgoing file transfer.
// The local row is persisted as cancelled and a FileCancel envelope is queued
// for the peer. A transfer that already finished returns a clear error instead
// of silently rewriting its final history state.
func (a *DesktopApp) CancelTransfer(transferID string) (bool, error) {
	id, err := hex.DecodeString(strings.TrimSpace(transferID))
	if err != nil || len(id) != 16 {
		return false, errors.New("无效的文件传输 ID")
	}
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return false, errors.New("请先完成配对，再取消文件传输。")
	}
	if err := rt.service.CancelTransfer(context.Background(), id); err != nil {
		if errors.Is(err, service.ErrTransferNotActive) {
			return false, errors.New("该文件传输已结束，无法取消。")
		}
		return false, fmt.Errorf("取消文件传输失败: %w", err)
	}
	a.emit(eventTransferChanged, transferID)
	return true, nil
}

// ChooseFilesToSend opens the native multi-file picker and sends the selected
// files. This is the toolbar path; drag/drop uses SendFiles directly.
func (a *DesktopApp) ChooseFilesToSend() ([]desktopTransferResult, error) {
	ctx := a.wailsCtx
	if ctx == nil {
		return nil, errors.New("桌面窗口尚未就绪")
	}
	if rt := a.syncRT.Load(); rt == nil || rt.service == nil {
		return nil, errors.New("请先完成配对，再发送文件。")
	}
	paths, err := wailsruntime.OpenMultipleFilesDialog(ctx, wailsruntime.OpenDialogOptions{
		Title: "选择要通过 Necto 发送的文件",
	})
	if err != nil {
		return nil, err
	}
	if len(paths) == 0 {
		return []desktopTransferResult{}, nil
	}
	return a.SendFiles(paths)
}

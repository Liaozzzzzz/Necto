//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"

	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
	"github.com/liaozzzzzz/necto/core/service"
)

const lanLastSuccessMeta = "lan.last_success"

// Resolving one peer on demand covers the gap between the resident mDNS
// browse's entries expiring and its next refresh (or a missed announcement).
var lanResolveService = discovery.ResolveService

// errLanPeerDiscarded is returned by sendLanEnvelope when the direct peer
// answered with a DeliveredAck (instead of EnvelopeAck) for our message: it
// cannot use the envelope, so retrying the same envelope over LAN is pointless.
// The delivery ledger row has already been marked terminal by the caller's
// FailDirectDelivery call.
var errLanPeerDiscarded = errors.New("局域网直连：对方无法处理这条消息（已拒绝）")

// Discovery is a resident mDNS listener. The refresh query runs rarely (one
// short browse window per interval) while the resident socket still receives
// announcements and responses between refreshes. Tests may shorten these.
var (
	lanScanWindow        = 1800 * time.Millisecond
	lanScanInterval      = 60 * time.Second
	lanScanRetryBase     = time.Second
	lanScanRetryMax      = 30 * time.Second
	lanScanPruneInterval = 15 * time.Second
	// Keep the last observed address through several refresh intervals. The
	// QUIC session, not this hint, is what marks a peer connected.
	lanAddressGrace             = 3 * time.Minute
	lanBrowse                   = discovery.BrowseWithOptions
	lanResolve                  = discovery.Resolve
	lanDiscoveredAddressAllowed = func(a *DesktopApp, address string) bool {
		return a.lanDiscoveryAddressAllowed(address)
	}
	lanAdvertise = func(options discovery.AdvertiseOptions) (lanAdvertisement, error) {
		return discovery.Advertise(options)
	}
)

type lanAdvertisement interface {
	Shutdown()
}

// startLanDiscovery starts a background browse for _necto._udp nodes. The
// advertised address is only a candidate hint; a future direct dial must still
// pin the device_id through the necto handshake. No clipboard content or keys
// are exposed by mDNS.
func (a *DesktopApp) startLanDiscovery(parent context.Context) {
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	paused := a.paused
	a.mu.RUnlock()
	if paused || !enabled || !a.hasSelectedLAN() {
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

// startLanPeerServer makes this desktop reachable by its paired phones without
// going through the server. It is a paired-only listener: the handshake still
// pins an active member identity and never allows pairing or unknown devices.
func (a *DesktopApp) startLanPeerServer(parent context.Context) {
	rt := a.syncRT.Load()
	if parent == nil || rt == nil || rt.identity == nil || rt.service == nil {
		return
	}
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	paused := a.paused
	a.mu.RUnlock()
	if paused || !enabled || !a.hasSelectedLAN() {
		return
	}
	rt.mu.Lock()
	closed := rt.closed
	rt.mu.Unlock()
	if closed {
		return
	}
	capabilities := rt.service.Capabilities()

	a.lanMu.Lock()
	if a.lanPeerCancel != nil {
		a.lanMu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(parent)
	servers, listenPort, err := a.listenOnSelectedLAN(ctx, quictransport.PeerServerConfig{
		Identity:     rt.identity,
		Capabilities: capabilities,
		// Direct sessions are device-level. Group authorization is carried
		// per envelope, so the handshake must not advertise a group id.
		GroupID:  nil,
		KeyEpoch: 0,
		// A not-yet-paired device may complete the handshake with
		// NeedsPairing set and try a live one-time invitation. The session
		// layer then only permits Pair* controls until confirmation.
		AllowPairing: true,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			peer, err := a.store.GetPeer(context.Background(), deviceID)
			if err != nil || peer.State != localstore.PeerActive || len(peer.IDPub) != ed25519.PublicKeySize {
				return nil, handshake.ErrUnknownPeer
			}
			return ed25519.PublicKey(append([]byte(nil), peer.IDPub...)), nil
		},
	})
	if err != nil {
		a.lanMu.Unlock()
		cancel()
		log.Printf("necto: LAN peer listener unavailable: %v", err)
		return
	}
	advertisement, err := lanAdvertise(discovery.AdvertiseOptions{
		Port: listenPort, DeviceID: rt.identity.DeviceID, Fingerprint: rt.identity.Fingerprint(),
		Name:       a.cfg.Device.Name,
		Service:    a.cfg.Network.MDNSName,
		Interfaces: a.selectedLANInterfaceObjects(context.Background()),
	})
	if err != nil {
		a.lanMu.Unlock()
		cancel()
		for _, server := range servers {
			_ = server.Close()
		}
		log.Printf("necto: LAN peer advertisement failed: %v", err)
		return
	}
	done := make(chan struct{})
	a.lanListenPort = listenPort
	a.lanPeerCancel, a.lanPeerDone = cancel, done
	a.lanMu.Unlock()
	go func() {
		defer close(done)
		defer advertisement.Shutdown()
		var wg sync.WaitGroup
		for _, server := range servers {
			wg.Add(1)
			go func(server *quictransport.PeerServer) {
				defer wg.Done()
				defer server.Close()
				a.runLanPeerServer(ctx, server, rt.service)
			}(server)
		}
		wg.Wait()
	}()
}

func (a *DesktopApp) runLanPeerServer(ctx context.Context, server *quictransport.PeerServer, svc *service.Service) {
	var sessions sync.WaitGroup
	defer sessions.Wait()
	for {
		client, err := server.Accept(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Printf("necto: LAN peer accept failed: %v", err)
			select {
			case <-ctx.Done():
				return
			case <-time.After(250 * time.Millisecond):
			}
			continue
		}
		if !a.lanSelectionAllows(client.RemoteAddr()) {
			_ = client.Close()
			continue
		}
		if !client.Result().NeedsPairing {
			a.markLanSuccess(hexID(client.Result().PeerDeviceID), time.Now().UnixMilli())
		}
		done := make(chan struct{})
		sessions.Add(1)
		go func() {
			defer sessions.Done()
			defer close(done)
			svc.ServeLANPeer(ctx, client)
		}()
		go func() {
			select {
			case <-ctx.Done():
				_ = client.Close()
			case <-done:
			}
		}()
	}
}

func (a *DesktopApp) stopLanPeerServer() {
	a.lanMu.Lock()
	cancel, done := a.lanPeerCancel, a.lanPeerDone
	a.lanPeerCancel, a.lanPeerDone = nil, nil
	a.lanListenPort = 0
	a.lanMu.Unlock()
	if cancel == nil {
		return
	}
	cancel()
	<-done
}

func (a *DesktopApp) runLanDiscovery(ctx context.Context) {
	type knownAddress struct {
		address string
		name    string
		seen    time.Time
	}
	selfID := ""
	if rt := a.syncRT.Load(); rt != nil && rt.identity != nil {
		selfID = hexID(rt.identity.DeviceID)
	} else if localID, err := a.store.EnsureDeviceID(context.Background()); err == nil {
		// An unpaired desktop has no sync runtime, but it still advertises its
		// own (identity-bound) id over mDNS. The store-bound id is the same one
		// the unpaired pairing listener uses, so filter it out too.
		selfID = strings.ToLower(strings.TrimSpace(localID))
	}

	interfaces := a.selectedLANInterfaceObjects(ctx)
	options := discovery.BrowseOptions{Interfaces: interfaces, Service: a.cfg.Network.MDNSName}

	var stateMu sync.Mutex
	var publishMu sync.Mutex
	known := make(map[string]knownAddress)
	seededAt := time.Now()
	seededNames := a.lanNameSnapshot()
	for id, address := range a.lanAddressSnapshot() {
		known[id] = knownAddress{address: address, name: seededNames[id], seen: seededAt}
	}
	publish := func() {
		publishMu.Lock()
		defer publishMu.Unlock()
		stateMu.Lock()
		next := make(map[string]string, len(known))
		names := make(map[string]string, len(known))
		for id, entry := range known {
			next[id] = entry.address
			if entry.name != "" {
				names[id] = entry.name
			}
		}
		stateMu.Unlock()
		a.setLanDiscovery(next, names)
	}
	observe := func(entry discovery.Entry) {
		if ctx.Err() != nil {
			return
		}
		id := strings.ToLower(strings.TrimSpace(entry.DeviceID))
		if len(id) != 32 || strings.TrimSpace(entry.Address) == "" || id == selfID {
			return
		}
		if !lanDiscoveredAddressAllowed(a, entry.Address) {
			return
		}
		name := sanitizeDesktopPairName(entry.Name)
		stateMu.Lock()
		// Discovery results can arrive from several interfaces. A bare
		// announcement must not erase the name another record just supplied.
		if name == "" {
			name = known[id].name
		}
		known[id] = knownAddress{address: entry.Address, name: name, seen: time.Now()}
		stateMu.Unlock()
		// New announcements have to reach the device list immediately, not wait
		// for the next 60-second refresh.
		publish()
	}

	// One browse is kept alive for the entire runtime. Announcements arriving
	// between polls are therefore not lost in a gap between short scan
	// windows. This library stops its own retry after the first result, so a
	// cheap refresh query is scheduled below on top of the resident listener.
	go func() {
		delay := lanScanRetryBase
		if delay <= 0 {
			delay = time.Second
		}
		for ctx.Err() == nil {
			browseCtx, cancel := context.WithCancel(ctx)
			err := lanBrowse(browseCtx, observe, options)
			if err == nil {
				<-ctx.Done()
				cancel()
				return
			}
			cancel()
			log.Printf("necto: LAN discovery browse failed: %v", err)
			if delay > lanScanRetryMax {
				delay = lanScanRetryMax
			}
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
			if delay < lanScanRetryMax {
				delay *= 2
				if delay > lanScanRetryMax {
					delay = lanScanRetryMax
				}
			}
		}
	}()

	refreshDone := make(chan struct{}, 1)
	refreshing := false
	refresh := func() {
		refreshCtx, cancel := context.WithTimeout(ctx, lanScanWindow)
		defer cancel()
		if err := lanBrowse(refreshCtx, observe, options); err != nil {
			if ctx.Err() == nil {
				log.Printf("necto: LAN discovery refresh failed: %v", err)
			}
			select {
			case refreshDone <- struct{}{}:
			default:
			}
			return
		}
		// Browse returns after installing the resolver. Keep its context alive
		// for the whole receive window so the response callbacks can arrive.
		<-refreshCtx.Done()
		select {
		case refreshDone <- struct{}{}:
		case <-ctx.Done():
		}
	}

	refreshTicker := time.NewTicker(lanScanInterval)
	defer refreshTicker.Stop()
	pruneEvery := lanScanPruneInterval
	if half := lanAddressGrace / 2; half > 0 && half < pruneEvery {
		pruneEvery = half
	}
	if pruneEvery <= 0 {
		pruneEvery = time.Millisecond
	}
	pruneTicker := time.NewTicker(pruneEvery)
	defer pruneTicker.Stop()
	var scanWaiters []chan struct{}
	defer func() {
		for _, waiter := range scanWaiters {
			close(waiter)
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return
		case waiter := <-a.lanScanRequests:
			scanWaiters = append(scanWaiters, waiter)
			if refreshing {
				continue
			}
			refreshing = true
			go refresh()
		case <-refreshTicker.C:
			if refreshing {
				continue
			}
			refreshing = true
			go refresh()
		case <-refreshDone:
			refreshing = false
			for _, waiter := range scanWaiters {
				close(waiter)
			}
			scanWaiters = nil
		case <-pruneTicker.C:
			now := time.Now()
			removed := false
			stateMu.Lock()
			for id, entry := range known {
				if now.Sub(entry.seen) > lanAddressGrace {
					delete(known, id)
					removed = true
				}
			}
			stateMu.Unlock()
			if removed {
				publish()
			}
		}
	}
}

// ScanLanDevices asks the running LAN discovery loop for an immediate mDNS
// refresh and waits for that browse window to finish. It mirrors the mobile
// app's "scan again" action without replacing the resident listener.
func (a *DesktopApp) ScanLanDevices() error {
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	paused := a.paused
	parent := a.wailsCtx
	a.mu.RUnlock()
	if paused || !enabled || !a.hasSelectedLAN() {
		return errors.New("当前未开启局域网发现，请先在局域网设置中选择网络。")
	}
	if a.lanScanRequests == nil {
		return errors.New("本地网络扫描不可用。")
	}
	if parent == nil {
		parent = context.Background()
	}
	a.startLanDiscovery(parent)
	done := make(chan struct{})
	timeout := time.NewTimer(lanScanWindow + 2*time.Second)
	defer timeout.Stop()
	select {
	case a.lanScanRequests <- done:
	case <-timeout.C:
		return errors.New("本地网络扫描启动超时，请稍后重试。")
	}
	select {
	case <-done:
		return nil
	case <-timeout.C:
		return errors.New("本地网络扫描超时，请稍后重试。")
	}
}

func (a *DesktopApp) setLanAddresses(next map[string]string) {
	a.setLanDiscovery(next, nil)
}

// setLanDiscovery publishes the LAN device hints as one snapshot. A nil names
// map keeps the names already known for the surviving addresses; explicit
// discovery results always replace the name set with what was advertised.
func (a *DesktopApp) setLanDiscovery(next map[string]string, names map[string]string) {
	a.lanMu.Lock()
	nextNames := make(map[string]string, len(next))
	for id := range next {
		var name string
		if names == nil {
			name = a.lanNames[id]
		} else {
			name = names[id]
		}
		if name = sanitizeDesktopPairName(name); name != "" {
			nextNames[id] = name
		}
	}
	if equalLANMap(a.lanAddresses, next) && equalLANMap(a.lanNames, nextNames) {
		a.lanMu.Unlock()
		return
	}
	changed := make(map[string]string)
	if a.lanLastSuccess == nil {
		a.lanLastSuccess = make(map[string]int64)
	}
	for id, oldAddress := range a.lanAddresses {
		if newAddress, ok := next[id]; !ok || newAddress != oldAddress {
			delete(a.lanLastSuccess, id)
			changed[id] = next[id]
		}
	}
	for id, address := range next {
		if oldAddress, ok := a.lanAddresses[id]; !ok || oldAddress != address {
			changed[id] = address
		}
	}
	a.lanAddresses = next
	a.lanNames = nextNames
	a.lanMu.Unlock()
	manager := a.lanSessionMgr()
	for id, address := range changed {
		manager.addressChanged(id, address)
	}
	a.persistLanLastSuccess()
	a.emit(eventDevicesChanged, nil)
	// The unpaired connection gate shows the LAN candidate count, so publish a
	// fresh status whenever discovery changes the set.
	a.notifyStatus()
	a.kickLanFallback()
	a.kickLanPresence()
}

// lanCandidateIDs returns the sorted Necto device ids currently seen on the
// local network. Only id hints are exposed to the UI; the actual address stays
// local and is looked up again when a pairing code is submitted.
func (a *DesktopApp) lanCandidateIDs() []string {
	a.lanMu.RLock()
	out := make([]string, 0, len(a.lanAddresses))
	for id, address := range a.lanAddresses {
		if len(id) == 32 && strings.TrimSpace(address) != "" {
			out = append(out, id)
		}
	}
	a.lanMu.RUnlock()
	sort.Strings(out)
	return out
}

// lanCandidates returns sorted device ids plus their address hints for the
// devices page. Like lanCandidateIDs, this only exposes LAN-local discovery
// metadata and never the clipboard or key material.
func (a *DesktopApp) lanCandidates() []LanCandidate {
	a.lanMu.RLock()
	out := make([]LanCandidate, 0, len(a.lanAddresses))
	for id, address := range a.lanAddresses {
		if len(id) == 32 && strings.TrimSpace(address) != "" {
			out = append(out, LanCandidate{DeviceID: id, Address: address, Name: a.lanNames[id]})
		}
	}
	a.lanMu.RUnlock()
	sort.Slice(out, func(i, j int) bool { return out[i].DeviceID < out[j].DeviceID })
	return out
}

func (a *DesktopApp) lanAddress(deviceID string) string {
	a.lanMu.RLock()
	defer a.lanMu.RUnlock()
	return a.lanAddresses[strings.ToLower(deviceID)]
}

func (a *DesktopApp) lanLastSuccessAt(deviceID string) int64 {
	a.lanMu.RLock()
	defer a.lanMu.RUnlock()
	return a.lanLastSuccess[strings.ToLower(deviceID)]
}

func (a *DesktopApp) loadLanLastSuccess(ctx context.Context) {
	raw, ok, err := a.store.GetMeta(ctx, lanLastSuccessMeta)
	if err != nil || !ok || raw == "" {
		return
	}
	var stored map[string]int64
	if json.Unmarshal([]byte(raw), &stored) != nil {
		return
	}
	a.lanMu.Lock()
	if a.lanLastSuccess == nil {
		a.lanLastSuccess = make(map[string]int64)
	}
	for id, at := range stored {
		if len(id) == 32 && at > 0 {
			a.lanLastSuccess[id] = at
		}
	}
	a.lanMu.Unlock()
}

func (a *DesktopApp) markLanSuccess(deviceID string, atMs int64) {
	id := strings.ToLower(deviceID)
	a.lanMu.Lock()
	if a.lanLastSuccess == nil {
		a.lanLastSuccess = make(map[string]int64)
	}
	if atMs > a.lanLastSuccess[id] {
		a.lanLastSuccess[id] = atMs
	}
	a.lanMu.Unlock()
	a.persistLanLastSuccess()
	a.emit(eventDevicesChanged, nil)
}

func (a *DesktopApp) persistLanLastSuccess() {
	a.lanMu.RLock()
	snapshot := make(map[string]int64, len(a.lanLastSuccess))
	for id, at := range a.lanLastSuccess {
		snapshot[id] = at
	}
	a.lanMu.RUnlock()
	raw, err := json.Marshal(snapshot)
	if err != nil {
		return
	}
	_ = a.store.SetMeta(context.Background(), lanLastSuccessMeta, string(raw))
}

func equalLANMap(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for id, value := range a {
		if b[id] != value {
			return false
		}
	}
	return true
}

// ProbeLanPeer gets or creates the reusable pinned QUIC session for the mDNS
// candidate. The pinned handshake is the connectivity proof; there is no extra
// application Ping or throwaway connection for an explicit probe.
func (a *DesktopApp) ProbeLanPeer(deviceID string) (bool, error) {
	idHex := strings.ToLower(strings.TrimSpace(deviceID))
	if len(idHex) != 32 {
		return false, errors.New("局域网直连：设备 ID 必须是 32 位十六进制字符串。")
	}
	rawID, err := hex.DecodeString(idHex)
	if err != nil {
		return false, errors.New("局域网直连：设备 ID 不是有效的十六进制字符串。")
	}
	address := a.lanAddress(idHex)
	if address == "" {
		return false, errors.New("局域网直连：没有可用的设备地址。")
	}
	peer, err := a.store.GetPeer(context.Background(), rawID)
	if err != nil {
		return false, fmt.Errorf("局域网直连：读取设备公钥失败：%w", err)
	}
	if peer.State != localstore.PeerActive {
		return false, errors.New("局域网直连：该设备已被移除。")
	}
	rt := a.syncRT.Load()
	if rt == nil || rt.identity == nil {
		return false, errors.New("局域网直连：当前设备身份不可用。")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := lanAcquireSession(a, ctx, rt, peer, address, true); err != nil {
		if errors.Is(err, errLanPeerDissolved) {
			// The manual probe found the same durable evidence as the
			// background one: the peer removed this pairing. Drop the
			// local group so both device lists converge.
			a.dissolveLocalGroupsWith(context.Background(), rawID)
		}
		return false, err
	}
	return true, nil
}

func dialLanClient(ctx context.Context, id *identity.Identity, peer localstore.Peer, address string) (*quictransport.Client, error) {
	client, err := quictransport.Dial(ctx, "quic://"+address, quictransport.ClientConfig{
		Identity: id,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, peer.DeviceID) {
				return ed25519.PublicKey(append([]byte(nil), peer.IDPub...)), nil
			}
			return nil, handshake.ErrUnknownPeer
		},
		ExpectedServerID: append([]byte(nil), peer.DeviceID...),
		Capabilities:     service.LanPeerCapabilities,
		HandshakeTimeout: 2 * time.Second,
		// A peer that dropped this device answers needs_pairing instead of
		// killing the handshake, which the probe reports as a dissolved pair.
		AdvertiseIdentity: true,
	})
	if err != nil {
		return nil, fmt.Errorf("局域网直连握手失败：%w", err)
	}
	return client, nil
}

func readDeadline(ctx context.Context) time.Time {
	if deadline, ok := ctx.Deadline(); ok {
		return deadline
	}
	return time.Now().Add(3 * time.Second)
}

// lanEnvelopeSender is replaceable in tests. Production sends through the
// reusable per-peer session in lan_session.go. The hub outbox row is
// intentionally left alone: if the hub is offline it will later deliver the
// same (sender,msg_id) to everyone, and the phone's shared seen-state avoids
// re-applying the duplicate.
type lanEnvelopeSender func(ctx context.Context, app *DesktopApp, id *identity.Identity, peer localstore.Peer, address string, msgID, payload []byte, svc *service.Service) error

var lanSendEnvelope lanEnvelopeSender = func(
	ctx context.Context, app *DesktopApp, id *identity.Identity, peer localstore.Peer,
	address string, msgID, payload []byte, _ *service.Service,
) error {
	return app.sendLanSessionEnvelope(ctx, id, peer, address, msgID, payload)
}

// deliveredAckContains reports whether a DeliveredAck control (field 1 =
// recipient device id, field 2 = array of msg ids) names msgID. The layout
// mirrors the server's decodeDeliveredAck without importing core/wss.
func deliveredAckContains(msg map[uint8]any, msgID []byte) bool {
	arr, err := codec.GetArray(msg, 2)
	if err != nil {
		return false
	}
	for _, v := range arr {
		id, err := codec.AsBytes(v)
		if err == nil && bytes.Equal(id, msgID) {
			return true
		}
	}
	return false
}

var (
	lanFallbackTick                         = time.Second
	lanFallbackConnectedGrace time.Duration = 0
	lanFallbackFailureBase                  = 2 * time.Second
	lanFallbackFailureMax                   = 30 * time.Second
	lanFallbackDeliveryBatch                = 256
)

type lanFallbackFailure struct {
	address  string
	nextTry  time.Time
	attempts int
}

// startLanFallbackWorker keeps retrying non-terminal clipboard deliveries over
// LAN until the phone acknowledges them. A single attempt at capture time is
// not enough: mDNS may still be resolving, the phone may be starting its
// listener, and the hub may be connected while the phone is not.
func (a *DesktopApp) startLanFallbackWorker(parent context.Context) {
	rt := a.syncRT.Load()
	if parent == nil {
		parent = context.Background()
	}
	if rt == nil || rt.identity == nil {
		return
	}
	a.mu.RLock()
	lanEnabled := a.cfg.Network.MDNS
	paused := a.paused
	a.mu.RUnlock()
	if paused || !lanEnabled || !a.hasSelectedLAN() {
		return
	}
	a.lanMu.Lock()
	if a.lanFallbackCancel != nil {
		a.lanMu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	kick := make(chan struct{}, 1)
	a.lanFallbackCancel, a.lanFallbackDone, a.lanFallbackKick = cancel, done, kick
	a.lanMu.Unlock()
	go func() {
		defer close(done)
		a.runLanFallback(ctx, kick)
	}()
}

func (a *DesktopApp) stopLanFallbackWorker() {
	a.lanMu.Lock()
	cancel, done := a.lanFallbackCancel, a.lanFallbackDone
	a.lanFallbackCancel, a.lanFallbackDone, a.lanFallbackKick = nil, nil, nil
	a.lanMu.Unlock()
	if cancel == nil {
		a.lanSessionMgr().closeAll()
		return
	}
	cancel()
	// Outbound sessions outlive one send operation but never the worker that
	// owns their lifecycle. Close them before waiting: an in-flight envelope
	// acknowledgement wait must wake immediately on pause/shutdown/config
	// changes instead of sitting out its read deadline.
	a.lanSessionMgr().closeAll()
	<-done
	// An acquire that raced with cancel may have published a session just
	// after the first closeAll. The worker has now stopped, so no new one can
	// appear.
	a.lanSessionMgr().closeAll()
}

// kickLanFallback asks the worker to run now (for example right after a
// capture or after discovery changed an address). It never blocks the caller.
func (a *DesktopApp) kickLanFallback() {
	a.lanMu.RLock()
	kick := a.lanFallbackKick
	a.lanMu.RUnlock()
	if kick == nil {
		return
	}
	select {
	case kick <- struct{}{}:
	default:
	}
}

func (a *DesktopApp) runLanFallback(ctx context.Context, kick <-chan struct{}) {
	delivered := make(map[string]map[string]bool)
	failures := make(map[string]lanFallbackFailure)
	drain := func() { a.drainLanFallback(ctx, delivered, failures) }
	drain()
	ticker := time.NewTicker(lanFallbackTick)
	defer ticker.Stop()
	sessionTicker := time.NewTicker(lanSessionReconcileInterval)
	defer sessionTicker.Stop()
	a.ensureLocalGroupSessions(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-kick:
			drain()
		case <-a.lanPresenceKick:
			a.ensureLocalGroupSessions(ctx)
		case <-ticker.C:
			drain()
		case <-sessionTicker.C:
			a.ensureLocalGroupSessions(ctx)
		}
	}
}

func (a *DesktopApp) drainLanFallback(ctx context.Context, delivered map[string]map[string]bool, failures map[string]lanFallbackFailure) {
	rt := a.syncRT.Load()
	if rt == nil || rt.identity == nil {
		return
	}
	now := time.Now()
	nowMs := now.UnixMilli()
	msgIDs, err := a.store.PendingDeliveryMessages(ctx, nowMs, lanFallbackDeliveryBatch)
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("necto: LAN fallback scan failed: %v", err)
		}
		return
	}
	connected := rt.service != nil && rt.service.Status().Connected
	for _, msgID := range msgIDs {
		if ctx.Err() != nil {
			return
		}
		msgKey := hex.EncodeToString(msgID)
		outbox, err := a.store.GetOutbox(ctx, msgID)
		if err != nil || outbox.State == localstore.OutboxFailed {
			continue
		}
		// While connected, give the hub a short head start. The phone may have
		// paused auto-reconnect, in which case the hub cannot make progress
		// and this worker provides the working LAN path instead.
		if connected && nowMs-outbox.CreatedAtMs < lanFallbackConnectedGrace.Milliseconds() {
			continue
		}
		deliveries, err := a.store.DeliveriesForMessage(ctx, msgID)
		if err != nil {
			continue
		}
		for _, row := range deliveries {
			if row.State.Terminal() || row.ExpiresAtMs <= nowMs {
				continue
			}
			idHex := hex.EncodeToString(row.PeerID)
			if delivered[msgKey][idHex] {
				continue
			}
			address := a.lanAddress(idHex)
			if address == "" {
				continue
			}
			attemptKey := msgKey + "|" + idHex
			if failure, ok := failures[attemptKey]; ok && failure.address == address && now.Before(failure.nextTry) {
				continue
			}
			if until := a.lanSessionMgr().backoffUntil(idHex, address); !until.IsZero() && now.Before(until) {
				continue
			}
			peer, err := a.store.GetPeer(ctx, row.PeerID)
			if err != nil || peer.State != localstore.PeerActive {
				continue
			}
			sendCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err = lanSendEnvelope(sendCtx, a, rt.identity, peer, address, outbox.MsgID, outbox.Payload, rt.service)
			cancel()
			if err != nil {
				var pending *lanRetryPendingError
				if errors.As(err, &pending) {
					continue
				}
				if errors.Is(err, errLanPeerDissolved) {
					a.dissolveLocalGroupsWith(ctx, row.PeerID)
					continue
				}
				if errors.Is(err, errLanPeerDiscarded) {
					// The peer discarded the envelope and the ledger row is
					// already terminal; a retry would be re-dialled forever.
					if ctx.Err() == nil {
						log.Printf("necto: LAN fallback to %s discarded by peer: %v", shortDeviceIDForLog(idHex), err)
					}
					delete(failures, attemptKey)
					continue
				}
				if ctx.Err() == nil {
					log.Printf("necto: LAN fallback to %s failed: %v", shortDeviceIDForLog(idHex), err)
				}
				previous := failures[attemptKey]
				attempts := 1
				if previous.address == address {
					attempts = previous.attempts + 1
				}
				delay := lanFallbackFailureBase
				for i := 1; i < attempts && delay < lanFallbackFailureMax; i++ {
					delay *= 2
				}
				if delay > lanFallbackFailureMax {
					delay = lanFallbackFailureMax
				}
				failures[attemptKey] = lanFallbackFailure{address: address, nextTry: time.Now().Add(delay), attempts: attempts}
				continue
			}
			if delivered[msgKey] == nil {
				delivered[msgKey] = make(map[string]bool)
			}
			delivered[msgKey][idHex] = true
			delete(failures, attemptKey)
			a.markLanSuccess(idHex, time.Now().UnixMilli())
		}
		if rt.service == nil || !connected {
			continue
		}
		// Relay is a server path. local_pair copies must only use the LAN
		// branches above, even while a shared hub happens to be connected.
		outboxGroup, getGroupErr := a.store.GetGroup(ctx, outbox.GroupID)
		if getGroupErr != nil || outboxGroup.Kind != localstore.GroupShared {
			continue
		}
		// Relay is the last resort when no LAN address answered. It needs the
		// hub (or at least its QUIC relay endpoint), so only try it while the
		// service reports a live hub connection.
		for _, row := range deliveries {
			if row.State.Terminal() || row.ExpiresAtMs <= nowMs {
				continue
			}
			idHex := hex.EncodeToString(row.PeerID)
			if delivered[msgKey][idHex] {
				continue
			}
			// The hub already sent this envelope and is waiting for the
			// application-level ack; its own retry covers it. Running the
			// relay in parallel only duplicates the delivery attempt.
			if row.State == localstore.DeliverySent && row.NextTryMs > nowMs {
				continue
			}
			attemptKey := "relay|" + msgKey + "|" + idHex
			if failure, ok := failures[attemptKey]; ok && now.Before(failure.nextTry) {
				continue
			}
			relayCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err = sendEnvelopeViaRelay(relayCtx, rt.service, row.PeerID, outbox.MsgID, outbox.Payload)
			cancel()
			if err != nil {
				if ctx.Err() == nil {
					log.Printf("necto: relay fallback to %s failed: %v", shortDeviceIDForLog(idHex), err)
				}
				previous := failures[attemptKey]
				attempts := previous.attempts + 1
				delay := lanFallbackFailureBase
				for i := 1; i < attempts && delay < lanFallbackFailureMax; i++ {
					delay *= 2
				}
				if delay > lanFallbackFailureMax {
					delay = lanFallbackFailureMax
				}
				failures[attemptKey] = lanFallbackFailure{address: "relay", nextTry: time.Now().Add(delay), attempts: attempts}
				continue
			}
			if delivered[msgKey] == nil {
				delivered[msgKey] = make(map[string]bool)
			}
			delivered[msgKey][idHex] = true
			delete(failures, attemptKey)
		}
	}
	a.drainLocalControlOutbox(ctx, delivered, failures)
}

// ItemState and file-control envelopes have no per-recipient delivery rows.
// The ordinary LAN worker only scans delivery rows, so they need their own
// pass; otherwise a local-pair state event is sent only when the peer happens
// to hold an already-connected inbound session and is never retried.
func (a *DesktopApp) drainLocalControlOutbox(
	ctx context.Context,
	delivered map[string]map[string]bool,
	failures map[string]lanFallbackFailure,
) {
	rt := a.syncRT.Load()
	if rt == nil || rt.identity == nil {
		return
	}
	now := time.Now()
	nowMs := now.UnixMilli()
	groups, err := a.store.ListGroups(ctx, false)
	if err != nil {
		return
	}
	for _, group := range groups {
		if group.Kind != localstore.GroupLocalPair {
			continue
		}
		members, err := a.store.ListGroupMembers(ctx, group.GroupID, false)
		if err != nil {
			continue
		}
		rows, err := a.store.PendingOutboxForGroup(ctx, group.GroupID, nowMs, lanFallbackDeliveryBatch)
		if err != nil {
			continue
		}
		for _, outbox := range rows {
			if outbox.ExpiresAtMs <= nowMs {
				continue
			}
			recipientRows, rowErr := a.store.DeliveriesForMessage(ctx, outbox.MsgID)
			if rowErr != nil || len(recipientRows) > 0 {
				continue
			}
			env, err := envelope.Decode(outbox.Payload)
			if err != nil || !bytes.Equal(env.GroupID, group.GroupID) {
				continue
			}
			recipients := append([][]byte(nil), env.Recipients...)
			if len(recipients) == 0 {
				for _, member := range members {
					if member.State == localstore.PeerActive &&
						!bytes.Equal(member.DeviceID, rt.identity.DeviceID) {
						recipients = append(recipients, append([]byte(nil), member.DeviceID...))
					}
				}
			}
			msgKey := hex.EncodeToString(outbox.MsgID)
			for _, peerID := range recipients {
				if len(peerID) != 16 || bytes.Equal(peerID, rt.identity.DeviceID) {
					continue
				}
				member, memberErr := a.store.GetMember(context.Background(), group.GroupID, peerID)
				if memberErr != nil || member.State != localstore.PeerActive {
					continue
				}
				idHex := hex.EncodeToString(peerID)
				if delivered[msgKey][idHex] {
					continue
				}
				address := a.lanAddress(idHex)
				if address == "" {
					continue
				}
				attemptKey := msgKey + "|" + idHex
				if failure, ok := failures[attemptKey]; ok && failure.address == address && now.Before(failure.nextTry) {
					continue
				}
				if until := a.lanSessionMgr().backoffUntil(idHex, address); !until.IsZero() && now.Before(until) {
					continue
				}
				peer, peerErr := a.store.GetPeer(ctx, peerID)
				if peerErr != nil || peer.State != localstore.PeerActive {
					continue
				}
				sendCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
				err := lanSendEnvelope(sendCtx, a, rt.identity, peer, address, outbox.MsgID, outbox.Payload, rt.service)
				cancel()
				if err != nil {
					var pending *lanRetryPendingError
					if errors.As(err, &pending) {
						continue
					}
					if errors.Is(err, errLanPeerDissolved) {
						a.dissolveLocalGroupsWith(ctx, peerID)
						continue
					}
					previous := failures[attemptKey]
					attempts := 1
					if previous.address == address {
						attempts = previous.attempts + 1
					}
					delay := lanFallbackFailureBase
					for i := 1; i < attempts && delay < lanFallbackFailureMax; i++ {
						delay *= 2
					}
					if delay > lanFallbackFailureMax {
						delay = lanFallbackFailureMax
					}
					failures[attemptKey] = lanFallbackFailure{address: address, nextTry: time.Now().Add(delay), attempts: attempts}
					continue
				}
				if delivered[msgKey] == nil {
					delivered[msgKey] = make(map[string]bool)
				}
				delivered[msgKey][idHex] = true
				delete(failures, attemptKey)
				a.markLanSuccess(idHex, now.UnixMilli())
				if ackErr := a.store.AckOutbox(ctx, outbox.MsgID); ackErr != nil &&
					!errors.Is(ackErr, localstore.ErrOutboxNotFound) {
					log.Printf("necto: acknowledge local control outbox failed: %v", ackErr)
				}
			}
		}
	}
}

func sendEnvelopeViaRelay(ctx context.Context, svc *service.Service, peerID, msgID, payload []byte) error {
	client, err := svc.DialRelayPeer(ctx, peerID)
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()
	if err := client.SendEnvelope(payload); err != nil {
		return err
	}
	deadline := time.Now().Add(5 * time.Second)
	if dl, ok := ctx.Deadline(); ok && dl.Before(deadline) {
		deadline = dl
	}
	for {
		_ = client.SetReadDeadline(deadline)
		message, err := client.ReadMessage()
		if err != nil {
			return fmt.Errorf("中继：等待送达确认失败：%w", err)
		}
		if message.Kind == frame.SealedEnvelope {
			if handleErr := svc.HandleDirectEnvelope(ctx, client, message.Payload); handleErr != nil {
				log.Printf("necto: relay peer envelope handling failed: %v", handleErr)
			}
			continue
		}
		if message.Kind != frame.SealedControl {
			continue
		}
		control, err := frame.DecodeControl(message.Payload)
		if err != nil {
			continue
		}
		switch control.Type {
		case protocol.MsgEnvelopeAck:
			got, err := codec.GetBytes(control.Msg, 1)
			if err == nil && bytes.Equal(got, msgID) {
				return nil
			}
		case protocol.MsgEnvelopeReject:
			got, _ := codec.GetBytes(control.Msg, 1)
			if bytes.Equal(got, msgID) {
				reason, _ := codec.GetText(control.Msg, 3)
				return fmt.Errorf("中继：对方拒绝了这条消息：%s", reason)
			}
		}
	}
}

func (a *DesktopApp) lanAddressSnapshot() map[string]string {
	a.lanMu.RLock()
	defer a.lanMu.RUnlock()
	out := make(map[string]string, len(a.lanAddresses))
	for id, address := range a.lanAddresses {
		out[id] = address
	}
	return out
}

func (a *DesktopApp) lanNameSnapshot() map[string]string {
	a.lanMu.RLock()
	defer a.lanMu.RUnlock()
	out := make(map[string]string, len(a.lanNames))
	for id, name := range a.lanNames {
		out[id] = name
	}
	return out
}

// hasLANRouteTo is the service's LAN-first hint. It only says a discovery
// address exists for at least one recipient; the actual identity-pinned QUIC
// attempt remains the authority. Discovery being present never counts as a
// live connection.
func (a *DesktopApp) hasLANRouteTo(recipients [][]byte) bool {
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	a.mu.RUnlock()
	if !enabled || !a.hasSelectedLAN() {
		return false
	}
	for _, recipient := range recipients {
		if a.lanAddress(hexID(recipient)) != "" {
			return true
		}
	}
	return false
}

// hasLANFileEndpoint is the coordinator's LAN-first hint for one target. The
// dialer still pins the peer identity and verifies the QUIC handshake; this
// string is only a discovered candidate and is never a relay route.
func (a *DesktopApp) hasLANFileEndpoint(peerID []byte) string {
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	a.mu.RUnlock()
	if !enabled || !a.hasSelectedLAN() {
		return ""
	}
	id := strings.ToLower(hexID(peerID))
	if address := a.lanAddress(id); address != "" {
		return address
	}
	// The device may still be advertising even when the long-lived browse's
	// cache has expired (for example after the phone restarted). Resolve it
	// on demand in the background; the file target is scheduled for retry,
	// so it will pick up the address as soon as this succeeds.
	a.requestLANResolve(id)
	return ""
}

func (a *DesktopApp) requestLANResolve(deviceID string) {
	a.lanResolveMu.Lock()
	if a.lanResolving == nil {
		a.lanResolving = make(map[string]bool)
	}
	if a.lanResolving[deviceID] {
		a.lanResolveMu.Unlock()
		return
	}
	a.lanResolving[deviceID] = true
	a.lanResolveMu.Unlock()
	go func() {
		defer func() {
			a.lanResolveMu.Lock()
			delete(a.lanResolving, deviceID)
			a.lanResolveMu.Unlock()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		defer cancel()
		entry, err := lanResolveService(ctx, deviceID, a.cfg.Network.MDNSName, 900*time.Millisecond)
		if err != nil || strings.TrimSpace(entry.Address) == "" {
			return
		}
		if !lanDiscoveredAddressAllowed(a, entry.Address) {
			return
		}
		a.lanMu.Lock()
		next := make(map[string]string, len(a.lanAddresses)+1)
		for id, address := range a.lanAddresses {
			next[id] = address
		}
		next[strings.ToLower(deviceID)] = entry.Address
		a.lanMu.Unlock()
		a.setLanAddresses(next)
	}()
}

func (a *DesktopApp) fileTransferAllowed(ctx context.Context, peerID []byte) bool {
	p, err := a.store.GetPeerPermissions(ctx, peerID)
	if err != nil {
		return false
	}
	return p.SendMask.Allows(protocol.ContentTypeFile) && p.RemoteRecvMask.Allows(protocol.ContentTypeFile)
}

func shortDeviceIDForLog(id string) string {
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

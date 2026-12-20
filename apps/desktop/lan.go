//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"

	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
	"github.com/liaozzzzzz/necto/core/service"
)

const lanLastSuccessMeta = "lan.last_success"

// The scan window lets mDNS responders answer the browse query; the interval
// avoids staying in continuous multicast traffic. Tests may shorten both.
var (
	lanScanWindow   = 1800 * time.Millisecond
	lanScanInterval = 6 * time.Second
	lanBrowse       = discovery.Browse
	lanAdvertise    = func(options discovery.AdvertiseOptions) (lanAdvertisement, error) {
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
	// LAN discovery is a paired-mode operation. An unpaired client must not
	// create any listeners or browse for peers before it has joined a server.
	if a.syncRT == nil {
		return
	}
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	revoked := a.revoked
	a.mu.RUnlock()
	if !enabled || revoked {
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
	rt := a.syncRT
	if parent == nil || rt == nil || rt.identity == nil || rt.service == nil {
		return
	}
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	revoked := a.revoked
	a.mu.RUnlock()
	if !enabled || revoked {
		return
	}
	rt.mu.Lock()
	closed := rt.closed
	rt.mu.Unlock()
	if closed {
		return
	}
	capabilities := rt.service.Capabilities()
	epoch := rt.service.Status().Epoch

	a.lanMu.Lock()
	if a.lanPeerCancel != nil {
		a.lanMu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(parent)
	server, _, err := quictransport.ListenPeer(quictransport.PeerServerConfig{
		ListenAddr:   "0.0.0.0:0",
		Identity:     rt.identity,
		Capabilities: capabilities,
		KnotID:       append([]byte(nil), rt.binding.KnotID...),
		KeyEpoch:     epoch,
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
	udpAddr, ok := server.Addr().(*net.UDPAddr)
	if !ok || udpAddr.Port <= 0 || udpAddr.Port > 65535 {
		a.lanMu.Unlock()
		cancel()
		_ = server.Close()
		log.Printf("necto: LAN peer listener has an invalid address %q", server.Addr())
		return
	}
	advertisement, err := lanAdvertise(discovery.AdvertiseOptions{
		Port: udpAddr.Port, DeviceID: rt.identity.DeviceID, Fingerprint: rt.identity.Fingerprint(),
	})
	if err != nil {
		a.lanMu.Unlock()
		cancel()
		_ = server.Close()
		log.Printf("necto: LAN peer advertisement failed: %v", err)
		return
	}
	done := make(chan struct{})
	a.lanPeerCancel, a.lanPeerDone = cancel, done
	a.lanMu.Unlock()
	go func() {
		defer close(done)
		defer advertisement.Shutdown()
		defer server.Close()
		a.runLanPeerServer(ctx, server, rt.service)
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
	a.lanMu.Unlock()
	if cancel == nil {
		return
	}
	cancel()
	<-done
}

func (a *DesktopApp) runLanDiscovery(ctx context.Context) {
	selfID := ""
	if rt := a.syncRT; rt != nil && rt.identity != nil {
		selfID = hexID(rt.identity.DeviceID)
	}
	for {
		found := make(map[string]string)
		var foundMu sync.Mutex
		scanCtx, cancel := context.WithCancel(ctx)
		err := lanBrowse(scanCtx, func(entry discovery.Entry) {
			id := strings.ToLower(strings.TrimSpace(entry.DeviceID))
			if len(id) != 32 || strings.TrimSpace(entry.Address) == "" || id == selfID {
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
	if a.lanLastSuccess == nil {
		a.lanLastSuccess = make(map[string]int64)
	}
	for id, oldAddress := range a.lanAddresses {
		if newAddress, ok := next[id]; !ok || newAddress != oldAddress {
			delete(a.lanLastSuccess, id)
		}
	}
	a.lanAddresses = next
	a.lanMu.Unlock()
	a.persistLanLastSuccess()
	a.emit(eventDevicesChanged, nil)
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

// lanProbeDial is replaceable in tests; production uses the real QUIC binding.
var lanProbeDial = dialLanPeer

// ProbeLanPeer performs a pinned QUIC handshake against the mDNS candidate and
// then verifies the sealed session with a Ping/Pong. It is an explicit probe:
// no clipboard, file or presence state is exchanged and no route is replaced.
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
	rt := a.syncRT
	if rt == nil || rt.identity == nil {
		return false, errors.New("局域网直连：当前设备身份不可用。")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := lanProbeDial(ctx, rt.identity, peer, address); err != nil {
		return false, err
	}
	a.markLanSuccess(idHex, time.Now().UnixMilli())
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
		Capabilities:     uint64(protocol.CapText | protocol.CapFileDrop | protocol.CapManifest | protocol.CapLazyFile | protocol.CapNotify),
		HandshakeTimeout: 2 * time.Second,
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

func dialLanPeer(ctx context.Context, id *identity.Identity, peer localstore.Peer, address string) error {
	client, err := dialLanClient(ctx, id, peer, address)
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()
	nonce := make([]byte, 8)
	if _, err := rand.Read(nonce); err != nil {
		return fmt.Errorf("局域网直连：生成探测随机数失败：%w", err)
	}
	if err := client.SendControl(protocol.MsgPing, map[uint8]any{
		1: nonce, 2: time.Now().UnixMilli(),
	}); err != nil {
		return fmt.Errorf("局域网直连：发送探测消息失败：%w", err)
	}
	for {
		if err := client.SetReadDeadline(readDeadline(ctx)); err != nil {
			return fmt.Errorf("局域网直连：设置读取超时失败：%w", err)
		}
		message, err := client.ReadMessage()
		if err != nil {
			return fmt.Errorf("局域网直连：等待探测响应失败：%w", err)
		}
		if message.Kind != frame.SealedControl {
			continue
		}
		control, err := frame.DecodeControl(message.Payload)
		if err != nil || control.Type != protocol.MsgPong {
			continue
		}
		got, err := codec.GetBytes(control.Msg, 1)
		if err == nil && bytes.Equal(got, nonce) {
			return nil
		}
	}
}

// lanSendEnvelope is replaceable in tests. It sends one existing outbox
// envelope over a pinned direct QUIC session and waits for the peer's
// EnvelopeAck. The hub outbox row is intentionally left pending: if the hub is
// offline it will later deliver the same (sender,msg_id) to everyone, and the
// phone's shared seen-state avoids re-applying the duplicate.
var lanSendEnvelope = sendLanEnvelope

func sendLanEnvelope(ctx context.Context, id *identity.Identity, peer localstore.Peer, address string, msgID, payload []byte) error {
	client, err := dialLanClient(ctx, id, peer, address)
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()
	if err := client.SendEnvelope(payload); err != nil {
		return fmt.Errorf("局域网直连：发送消息失败：%w", err)
	}
	for {
		if err := client.SetReadDeadline(readDeadline(ctx)); err != nil {
			return fmt.Errorf("局域网直连：设置读取超时失败：%w", err)
		}
		message, err := client.ReadMessage()
		if err != nil {
			return fmt.Errorf("局域网直连：等待送达确认失败：%w", err)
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
				return fmt.Errorf("局域网直连：对方拒绝了这条消息：%s", reason)
			}
		}
	}
}

// forwardClipboardEventToLAN is the LAN fallback for a just-published event
// when the hub connection is down. It reuses the exact sealed outbox envelope
// (same msg_id), sends it to each LAN-reachable intended peer, and leaves the
// hub outbox/deliveries accounting untouched so the server still receives the
// event once it reconnects.
func (a *DesktopApp) forwardClipboardEventToLAN(eventID string) {
	rt := a.syncRT
	if rt == nil || rt.identity == nil {
		return
	}
	if rt.service != nil && rt.service.Status().Connected {
		return
	}
	eventUUID, err := uuid.Parse(eventID)
	if err != nil {
		return
	}
	deliveries, err := a.store.DeliveriesForEvent(context.Background(), eventUUID[:])
	if err != nil || len(deliveries) == 0 {
		return
	}
	outbox, err := a.store.GetOutbox(context.Background(), deliveries[0].MsgID)
	if err != nil || outbox.State != localstore.OutboxPending {
		return
	}
	wanted := make(map[string]bool, len(deliveries))
	for _, row := range deliveries {
		if !row.State.Terminal() {
			wanted[hex.EncodeToString(row.PeerID)] = true
		}
	}
	if len(wanted) == 0 {
		return
	}
	addresses := a.lanAddressSnapshot()
	relayWanted := make(map[string]bool, len(wanted))
	for id := range wanted {
		relayWanted[id] = true
	}
	for idHex, address := range addresses {
		if !wanted[strings.ToLower(idHex)] {
			continue
		}
		peerID, err := hex.DecodeString(idHex)
		if err != nil {
			continue
		}
		peer, err := a.store.GetPeer(context.Background(), peerID)
		if err != nil || peer.State != localstore.PeerActive {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		err = lanSendEnvelope(ctx, rt.identity, peer, address, outbox.MsgID, outbox.Payload)
		cancel()
		if err != nil {
			log.Printf("necto: LAN fallback to %s failed: %v", shortDeviceIDForLog(idHex), err)
		} else {
			a.markLanSuccess(idHex, time.Now().UnixMilli())
			delete(relayWanted, strings.ToLower(idHex))
		}
	}
	// LAN and user-overlay direct candidates have been exhausted. Relay is the
	// final NAT-traversal path: it still carries the end-to-end sealed envelope
	// (the server only sees RELAY_DATA wrapping the inner necto session).
	if rt.service != nil && len(relayWanted) > 0 {
		for idHex := range relayWanted {
			peerID, err := hex.DecodeString(idHex)
			if err != nil {
				continue
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			err = sendEnvelopeViaRelay(ctx, rt.service, peerID, outbox.MsgID, outbox.Payload)
			cancel()
			if err != nil {
				log.Printf("necto: relay fallback to %s failed: %v", shortDeviceIDForLog(idHex), err)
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

func shortDeviceIDForLog(id string) string {
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

// sendFilesViaLAN is the desktop file-drop fallback when the hub connection is
// down: send the prepared file to every active LAN peer candidate. The hub
// ledger is intentionally not touched; the user can retry the drop again when
// the hub returns.
func (a *DesktopApp) sendFilesViaLAN(rt *desktopSync, paths []string) ([]desktopTransferResult, error) {
	type target struct {
		peer    localstore.Peer
		address string
		relay   bool
	}
	targets := make([]target, 0)
	lanConfigured := make(map[string]bool)
	for idHex, address := range a.lanAddressSnapshot() {
		if strings.EqualFold(idHex, hexID(rt.binding.DeviceID)) {
			continue
		}
		peerID, err := hex.DecodeString(idHex)
		if err != nil || len(peerID) != 16 {
			continue
		}
		peer, err := a.store.GetPeer(context.Background(), peerID)
		if err != nil || peer.State != localstore.PeerActive {
			continue
		}
		targets = append(targets, target{peer: peer, address: address})
		lanConfigured[strings.ToLower(idHex)] = true
	}
	// Every other active peer is also reachable through the server relay when both
	// sides registered a listener. Relay entries are tried after the LAN
	// candidates, preserving the LAN -> direct -> relay preference.
	if peers, err := a.store.ListPeers(context.Background(), false); err == nil {
		for _, peer := range peers {
			if peer.State != localstore.PeerActive || bytes.Equal(peer.DeviceID, rt.binding.DeviceID) ||
				lanConfigured[hexID(peer.DeviceID)] {
				continue
			}
			targets = append(targets, target{peer: peer, relay: true})
		}
	}
	if len(targets) == 0 {
		return nil, errors.New("尚未连接到服务器，也没有可用的局域网或中继连接。")
	}
	results := make([]desktopTransferResult, 0, len(paths))
	for _, path := range paths {
		path = strings.TrimSpace(path)
		if path == "" {
			continue
		}
		var first []byte
		var lastErr error
		for _, target := range targets {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			var id []byte
			var err error
			if target.relay {
				id, err = rt.service.SendFileToRelay(ctx, path, target.peer.DeviceID)
			} else {
				id, err = rt.service.SendFileToLAN(ctx, path, target.peer.DeviceID, target.address)
			}
			cancel()
			if err != nil {
				lastErr = err
				log.Printf("necto: direct file to %s failed: %v", shortDeviceIDForLog(hexID(target.peer.DeviceID)), err)
				continue
			}
			if !target.relay {
				a.markLanSuccess(hexID(target.peer.DeviceID), time.Now().UnixMilli())
			}
			if first == nil {
				first = append([]byte(nil), id...)
			}
		}
		if first == nil {
			return results, fmt.Errorf("发送 %s 失败: %w", filepath.Base(path), lastErr)
		}
		results = append(results, desktopTransferResult{
			Path: path, Name: filepath.Base(path), TransferID: hexID(first),
		})
	}
	if len(results) > 0 {
		a.emit(eventTransferChanged, paths)
	}
	return results, nil
}

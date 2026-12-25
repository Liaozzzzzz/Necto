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
	"path/filepath"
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

// errLanPeerDiscarded is returned by sendLanEnvelope when the direct peer
// answered with a DeliveredAck (instead of EnvelopeAck) for our message: it
// cannot use the envelope, so retrying the same envelope over LAN is pointless.
// The delivery ledger row has already been marked terminal by the caller's
// FailDirectDelivery call.
var errLanPeerDiscarded = errors.New("局域网直连：对方无法处理这条消息（已拒绝）")

// The scan window lets mDNS responders answer the browse query; the interval
// avoids staying in continuous multicast traffic. Tests may shorten both.
var (
	lanScanWindow   = 1800 * time.Millisecond
	lanScanInterval = 6 * time.Second
	// mDNS can miss a responder on one scan. Keep the last address for a
	// short grace period instead of dropping it and breaking LAN sends.
	lanAddressGrace             = 30 * time.Second
	lanBrowse                   = discovery.Browse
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
	revoked := a.revoked
	a.mu.RUnlock()
	if !enabled || revoked || !a.hasSelectedLAN() {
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
	revoked := a.revoked
	a.mu.RUnlock()
	if !enabled || revoked || !a.hasSelectedLAN() {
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
		seen    time.Time
	}
	known := make(map[string]knownAddress)
	selfID := ""
	if rt := a.syncRT.Load(); rt != nil && rt.identity != nil {
		selfID = hexID(rt.identity.DeviceID)
	} else if localID, err := a.store.EnsureDeviceID(context.Background()); err == nil {
		// An unpaired desktop has no sync runtime, but it still advertises its
		// own (identity-bound) id over mDNS. The store-bound id is the same one
		// the unpaired pairing listener uses, so filter it out too.
		selfID = strings.ToLower(strings.TrimSpace(localID))
	}
	// lastGoodScan records when a browse last completed. While browse keeps
	// failing the per-scan pruning below never runs, so stale addresses are
	// dropped by age once the grace window has passed since the last good scan.
	lastGoodScan := time.Now()
	for {
		found := make(map[string]string)
		var foundMu sync.Mutex
		firstFound := make(chan struct{}, 1)
		scanCtx, cancel := context.WithCancel(ctx)
		err := lanBrowse(scanCtx, func(entry discovery.Entry) {
			id := strings.ToLower(strings.TrimSpace(entry.DeviceID))
			if len(id) != 32 || strings.TrimSpace(entry.Address) == "" || id == selfID {
				return
			}
			if !lanDiscoveredAddressAllowed(a, entry.Address) {
				return
			}
			foundMu.Lock()
			found[id] = entry.Address
			foundMu.Unlock()
			select {
			case firstFound <- struct{}{}:
			default:
			}
		})
		if err == nil {
			timer := time.NewTimer(lanScanWindow)
			select {
			case <-ctx.Done():
				timer.Stop()
				cancel()
				return
			case <-timer.C:
			case <-firstFound:
				// Publish the first candidate immediately instead of making the
				// pairing page wait out the whole scan window. Merge with the
				// previous list so an in-progress rescan does not briefly drop
				// already-known peers; the complete scan below still prunes.
				foundMu.Lock()
				early := make(map[string]string, len(found))
				for id, address := range found {
					early[id] = address
				}
				foundMu.Unlock()
				current := a.lanAddressSnapshot()
				for id, address := range early {
					current[id] = address
				}
				a.setLanAddresses(current)
				select {
				case <-ctx.Done():
					timer.Stop()
					cancel()
					return
				case <-timer.C:
				}
			}
		} else {
			log.Printf("necto: LAN discovery browse failed: %v", err)
		}
		cancel()
		var next map[string]string
		if err == nil {
			lastGoodScan = time.Now()
			now := time.Now()
			foundMu.Lock()
			for id, address := range found {
				known[id] = knownAddress{address: address, seen: now}
			}
			for id, entry := range known {
				if now.Sub(entry.seen) > lanAddressGrace {
					delete(known, id)
				}
			}
			foundMu.Unlock()
			next = make(map[string]string, len(known))
			for id, entry := range known {
				next[id] = entry.address
			}
			a.setLanAddresses(next)
		} else if time.Since(lastGoodScan) > lanAddressGrace {
			known = make(map[string]knownAddress)
			a.setLanAddresses(map[string]string{})
		}
		interval := lanScanInterval
		if err == nil && len(next) == 0 && interval > time.Second {
			// Nothing answered this scan. Probe again sooner so the pairing
			// page does not sit on the searching state for a full quiet gap.
			interval = time.Second
		}
		timer := time.NewTimer(interval)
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
	// The unpaired connection gate shows the LAN candidate count, so publish a
	// fresh status whenever discovery changes the set.
	a.notifyStatus()
	a.kickLanFallback()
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
			out = append(out, LanCandidate{DeviceID: id, Address: address})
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
	rt := a.syncRT.Load()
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
		Capabilities:     service.LanPeerCapabilities,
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

// lanEnvelopeSender is replaceable in tests. It sends one existing outbox
// envelope over a pinned direct QUIC session and waits for the peer's
// EnvelopeAck. The hub outbox row is intentionally left alone: if the hub is
// offline it will later deliver the same (sender,msg_id) to everyone, and the
// phone's shared seen-state avoids re-applying the duplicate.
type lanEnvelopeSender func(ctx context.Context, id *identity.Identity, peer localstore.Peer, address string, msgID, payload []byte, svc *service.Service) error

var lanSendEnvelope lanEnvelopeSender = sendLanEnvelope

func sendLanEnvelope(ctx context.Context, id *identity.Identity, peer localstore.Peer, address string, msgID, payload []byte, svc *service.Service) error {
	client, err := dialLanClient(ctx, id, peer, address)
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()
	if err := client.SendEnvelope(payload); err != nil {
		return fmt.Errorf("局域网直连：发送消息失败：%w", err)
	}
	servedChunks := false
	envelopeAcked := false
	clipAcked := false
	for {
		deadline := readDeadline(ctx)
		if servedChunks {
			// A large clipboard blob fetches its chunks over this same direct
			// session. Keep the link open long enough for the receiver to
			// finish and send its application ClipAck even if the original
			// short send deadline has already passed.
			deadline = time.Now().Add(30 * time.Second)
		}
		if err := client.SetReadDeadline(deadline); err != nil {
			return fmt.Errorf("局域网直连：设置读取超时失败：%w", err)
		}
		message, err := client.ReadMessage()
		if err != nil {
			return fmt.Errorf("局域网直连：等待送达确认失败：%w", err)
		}
		// A ClipAck is an end-to-end envelope just like ClipPut. The phone sends
		// it before its EnvelopeAck, so apply it here instead of discarding it.
		// That settles the per-recipient delivery row and records the real
		// applied/failed result even when the hub stays unreachable.
		if message.Kind == frame.SealedEnvelope && svc != nil {
			bodyType := protocol.MessageType(0)
			if env, decodeErr := envelope.Decode(message.Payload); decodeErr == nil {
				bodyType = env.BodyType
			}
			if handleErr := svc.HandleDirectEnvelope(ctx, client, message.Payload); handleErr != nil {
				log.Printf("necto: LAN peer envelope handling failed: %v", handleErr)
			}
			if bodyType == protocol.MsgClipAck {
				clipAcked = true
				if servedChunks && envelopeAcked {
					return nil
				}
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
				envelopeAcked = true
				if !servedChunks || clipAcked {
					return nil
				}
			}
		case protocol.MsgEnvelopeReject:
			got, _ := codec.GetBytes(control.Msg, 1)
			if bytes.Equal(got, msgID) {
				reason, _ := codec.GetText(control.Msg, 3)
				return fmt.Errorf("局域网直连：对方拒绝了这条消息：%s", reason)
			}
		case protocol.MsgDeliveredAck:
			// A direct peer that cannot use the envelope answers with a
			// DeliveredAck naming the discarded ids instead of an
			// EnvelopeAck/Reject. Settle the ledger row as failed so the
			// fallback worker stops re-dialling it on every tick.
			if !deliveredAckContains(control.Msg, msgID) {
				continue
			}
			if svc != nil {
				if failErr := svc.FailDirectDelivery(ctx, msgID, "对方无法处理这条消息（已拒绝）"); failErr != nil {
					log.Printf("necto: LAN peer discarded envelope, settle delivery failed: %v", failErr)
				}
			}
			return errLanPeerDiscarded
		default:
			// A server-less local group pushes its member roster (DevList) over
			// the direct session. Apply other controls too: the receiver is an
			// authenticated member and handleControl validates their shape.
			if svc != nil {
				if handleErr := svc.HandleDirectControl(ctx, client, control); handleErr != nil {
					log.Printf("necto: LAN direct control handling failed: %v", handleErr)
				}
				if control.Type == protocol.MsgChunkFetch {
					servedChunks = true
				}
			}
		}
	}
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
	a.mu.RUnlock()
	if !lanEnabled || !a.hasSelectedLAN() {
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
		return
	}
	cancel()
	<-done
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
	for {
		select {
		case <-ctx.Done():
			return
		case <-kick:
			drain()
		case <-ticker.C:
			drain()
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
			peer, err := a.store.GetPeer(ctx, row.PeerID)
			if err != nil || peer.State != localstore.PeerActive {
				continue
			}
			sendCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err = lanSendEnvelope(sendCtx, rt.identity, peer, address, outbox.MsgID, outbox.Payload, rt.service)
			cancel()
			if err != nil {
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
				peer, peerErr := a.store.GetPeer(ctx, peerID)
				if peerErr != nil || peer.State != localstore.PeerActive {
					continue
				}
				sendCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
				err := lanSendEnvelope(sendCtx, rt.identity, peer, address, outbox.MsgID, outbox.Payload, rt.service)
				cancel()
				if err != nil {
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

func (a *DesktopApp) fileTransferAllowed(ctx context.Context, peerID []byte) bool {
	p, err := a.store.GetPeerPermissions(ctx, peerID)
	if err != nil {
		return false
	}
	return p.SendMask.Allows(protocol.ContentTypeFile) && p.RemoteRecvMask.Allows(protocol.ContentTypeFile)
}

// singleLANFileRecipient reports whether there is exactly one remaining
// permitted file recipient and discovery currently has a LAN address for it.
func (a *DesktopApp) singleLANFileRecipient() bool {
	ctx := context.Background()
	rt := a.syncRT.Load()
	if rt == nil {
		return false
	}
	peers, err := a.store.ListPeers(ctx, false)
	if err != nil {
		return false
	}
	count := 0
	var idHex string
	for _, peer := range peers {
		if bytes.Equal(peer.DeviceID, rt.binding.DeviceID) || !a.fileTransferAllowed(ctx, peer.DeviceID) {
			continue
		}
		count++
		idHex = hexID(peer.DeviceID)
	}
	return count == 1 && a.lanAddress(idHex) != ""
}

func shortDeviceIDForLog(id string) string {
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

// sendFilesLANFirst delivers each file per permitted recipient: an existing
// LAN address is tried first, failed or non-LAN recipients are then handed to
// the service with an explicit recipient list. A LAN success for one recipient
// therefore never uploads that recipient's copy to the server.
func (a *DesktopApp) sendFilesLANFirst(rt *desktopSync, paths []string) ([]desktopTransferResult, error) {
	ctx := context.Background()
	peers, err := a.store.ListPeers(ctx, false)
	if err != nil {
		return nil, err
	}
	type target struct {
		peer    localstore.Peer
		address string
	}
	lanTargets := make([]target, 0)
	nonLAN := make([][]byte, 0)
	permitted := 0
	for _, peer := range peers {
		if peer.State != localstore.PeerActive ||
			(!rt.localOnly && bytes.Equal(peer.DeviceID, rt.binding.DeviceID)) {
			continue
		}
		if !a.fileTransferAllowed(ctx, peer.DeviceID) {
			continue
		}
		permitted++
		if address := a.lanAddress(hexID(peer.DeviceID)); address != "" {
			lanTargets = append(lanTargets, target{peer: peer, address: address})
		} else {
			nonLAN = append(nonLAN, append([]byte(nil), peer.DeviceID...))
		}
	}
	if permitted == 0 {
		return nil, errors.New("没有设备允许接收文件。请在设备的内容权限中开启发送和接收。")
	}
	results := make([]desktopTransferResult, 0, len(paths))
	for _, path := range paths {
		path = strings.TrimSpace(path)
		if path == "" {
			continue
		}
		fallback := make([][]byte, len(nonLAN), len(nonLAN)+len(lanTargets))
		copy(fallback, nonLAN)
		var firstID []byte
		var lastErr error
		for _, candidate := range lanTargets {
			id, sendErr := rt.service.SendFileToLAN(ctx, path, candidate.peer.DeviceID, candidate.address)
			if sendErr != nil {
				lastErr = sendErr
				fallback = append(fallback, append([]byte(nil), candidate.peer.DeviceID...))
				continue
			}
			if firstID == nil {
				firstID = append([]byte(nil), id...)
			}
			a.markLanSuccess(hexID(candidate.peer.DeviceID), time.Now().UnixMilli())
		}
		if len(fallback) > 0 {
			id, sendErr := rt.service.SendFileTo(ctx, path, fallback)
			if sendErr != nil {
				lastErr = sendErr
			} else if firstID == nil {
				firstID = append([]byte(nil), id...)
			}
		}
		if firstID == nil {
			if lastErr == nil {
				lastErr = errors.New("没有可用的投递路径")
			}
			a.emit(eventTransferChanged, path)
			return results, fmt.Errorf("发送 %s 失败: %w", filepath.Base(path), lastErr)
		}
		results = append(results, desktopTransferResult{
			Path: path, Name: filepath.Base(path), TransferID: hexID(firstID),
		})
	}
	if len(results) > 0 {
		a.emit(eventTransferChanged, paths)
	}
	return results, nil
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
	for idHex, address := range a.lanAddressSnapshot() {
		if !rt.localOnly && strings.EqualFold(idHex, hexID(rt.binding.DeviceID)) {
			continue
		}
		peerID, err := hex.DecodeString(idHex)
		if err != nil || len(peerID) != 16 {
			continue
		}
		peer, err := a.store.GetPeer(context.Background(), peerID)
		if err != nil || peer.State != localstore.PeerActive ||
			!a.fileTransferAllowed(context.Background(), peer.DeviceID) {
			continue
		}
		targets = append(targets, target{peer: peer, address: address})
	}
	// Every other active peer is also reachable through the server relay when both
	// sides registered a listener. Relay entries are tried after the LAN
	// candidates, preserving the LAN -> direct -> relay preference.
	// A local-only group has no hub, so there is no relay endpoint to use:
	// keep the LAN candidates only.
	if !rt.localOnly {
		if peers, err := a.store.ListPeers(context.Background(), false); err == nil {
			for _, peer := range peers {
				if peer.State != localstore.PeerActive ||
					(!rt.localOnly && bytes.Equal(peer.DeviceID, rt.binding.DeviceID)) ||
					!a.fileTransferAllowed(context.Background(), peer.DeviceID) {
					continue
				}
				targets = append(targets, target{peer: peer, relay: true})
			}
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
		delivered := make(map[string]bool)
		for _, target := range targets {
			peerKey := hexID(target.peer.DeviceID)
			if delivered[peerKey] {
				continue
			}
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
			delivered[peerKey] = true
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

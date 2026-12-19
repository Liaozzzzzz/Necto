//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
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

// lanProbeDial is replaceable in tests; production uses the real QUIC binding.
var lanProbeDial = dialLanPeer

// ProbeLanPeer performs a pinned QUIC handshake against the mDNS candidate and
// then verifies the sealed session with a Ping/Pong. It is an explicit probe:
// no clipboard, file or presence state is exchanged and no route is replaced.
func (a *DesktopApp) ProbeLanPeer(deviceID string) (bool, error) {
	idHex := strings.ToLower(strings.TrimSpace(deviceID))
	if len(idHex) != 32 {
		return false, errors.New("LAN 直连: device_id 必须是 32 位 hex")
	}
	rawID, err := hex.DecodeString(idHex)
	if err != nil {
		return false, errors.New("LAN 直连: device_id 不是合法 hex")
	}
	address := a.lanAddress(idHex)
	if address == "" {
		return false, errors.New("LAN 直连: 没有可用的 mDNS 候选地址")
	}
	peer, err := a.store.GetPeer(context.Background(), rawID)
	if err != nil {
		return false, fmt.Errorf("LAN 直连: 读取设备公钥失败: %w", err)
	}
	if peer.State != localstore.PeerActive {
		return false, errors.New("LAN 直连: 该设备已被撤销")
	}
	rt := a.syncRT
	if rt == nil || rt.identity == nil {
		return false, errors.New("LAN 直连: 当前没有可用的本地身份")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := lanProbeDial(ctx, rt.identity, peer, address); err != nil {
		return false, err
	}
	return true, nil
}

func dialLanPeer(ctx context.Context, id *identity.Identity, peer localstore.Peer, address string) error {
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
		return fmt.Errorf("LAN 直连握手失败: %w", err)
	}
	defer func() { _ = client.Close() }()
	nonce := make([]byte, 8)
	if _, err := rand.Read(nonce); err != nil {
		return fmt.Errorf("LAN 直连: generate ping nonce: %w", err)
	}
	if err := client.SendControl(protocol.MsgPing, map[uint8]any{
		1: nonce, 2: time.Now().UnixMilli(),
	}); err != nil {
		return fmt.Errorf("LAN 直连: send Ping: %w", err)
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(3 * time.Second)
	}
	for {
		if err := client.SetReadDeadline(deadline); err != nil {
			return fmt.Errorf("LAN 直连: set read deadline: %w", err)
		}
		message, err := client.ReadMessage()
		if err != nil {
			return fmt.Errorf("LAN 直连: 等待 Pong 失败: %w", err)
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

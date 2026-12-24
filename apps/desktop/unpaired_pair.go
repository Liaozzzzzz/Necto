//go:build windows || darwin

package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

func (a *DesktopApp) loadDesktopIdentityForPairing(ctx context.Context) (*keystore.Store, *identity.Identity, error) {
	ks, err := keystore.Open(ctx, filepath.Join(a.cfg.Storage.Root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(a.cfg.Storage.Root, "master.key")})
	if err != nil {
		return nil, nil, fmt.Errorf("打开本机密钥库失败: %w", err)
	}
	id, err := ks.LoadIdentity(ctx)
	if err != nil {
		_ = ks.Close()
		return nil, nil, fmt.Errorf("读取本机设备身份失败: %w", err)
	}
	return ks, id, nil
}

// startUnpairedPairServer listens while this desktop has not joined any group.
// A LAN device that clicks this device can ask for a one-time invitation; the
// request creates a local group only when accepted by the clicking user. The
// listener uses the same QUIC identity handshake as a paired peer listener but
// accepts NeedsPairing sessions and only handles MsgPairRequest.
func (a *DesktopApp) startUnpairedPairServer(parent context.Context) {
	if parent == nil {
		return
	}
	a.mu.RLock()
	enabled := a.cfg.Network.MDNS
	revoked := a.revoked
	a.mu.RUnlock()
	if !enabled || revoked || !a.hasSelectedLAN() || a.syncRT.Load() != nil {
		return
	}
	if _, ok, _ := a.store.GetHubBinding(context.Background()); ok {
		return
	}
	a.unpairedMu.Lock()
	if a.unpairedCancel != nil {
		a.unpairedMu.Unlock()
		return
	}
	a.unpairedMu.Unlock()
	ctx, cancel := context.WithCancel(parent)
	ks, id, err := a.loadDesktopIdentityForPairing(ctx)
	if err != nil {
		cancel()
		log.Printf("necto: unpaired LAN pairing identity unavailable: %v", err)
		return
	}
	_ = ks.Close()
	servers, listenPort, err := a.listenOnSelectedLAN(ctx, quictransport.PeerServerConfig{
		Identity:     id,
		Capabilities: uint64(protocol.CapText | protocol.CapFileDrop | protocol.CapContentPolicy),
		GroupID:       make([]byte, 16), KeyEpoch: 0, AllowPairing: true,
		PeerLookup: func([]byte) (ed25519.PublicKey, error) {
			return nil, handshake.ErrUnknownPeer
		},
	})
	if err != nil {
		cancel()
		id.Wipe()
		log.Printf("necto: unpaired LAN pairing listener unavailable: %v", err)
		return
	}
	adv, err := lanAdvertise(discovery.AdvertiseOptions{
		Port: listenPort, DeviceID: id.DeviceID, Fingerprint: id.Fingerprint(),
		Name:       a.cfg.Device.Name,
		Interfaces: a.selectedLANInterfaceObjects(context.Background()),
	})
	if err != nil {
		cancel()
		for _, server := range servers {
			_ = server.Close()
		}
		id.Wipe()
		log.Printf("necto: unpaired LAN pairing advertisement failed: %v", err)
		return
	}
	done := make(chan struct{})
	a.unpairedMu.Lock()
	a.unpairedCancel, a.unpairedDone = cancel, done
	a.unpairedMu.Unlock()
	go func() {
		defer close(done)
		defer adv.Shutdown()
		var wg sync.WaitGroup
		for _, server := range servers {
			wg.Add(1)
			go func(server *quictransport.PeerServer) {
				defer wg.Done()
				defer server.Close()
				a.runUnpairedPairServer(ctx, server)
			}(server)
		}
		wg.Wait()
		id.Wipe()
	}()
}

func (a *DesktopApp) stopUnpairedPairServer() {
	a.unpairedMu.Lock()
	cancel, done := a.unpairedCancel, a.unpairedDone
	a.unpairedCancel, a.unpairedDone = nil, nil
	a.unpairedMu.Unlock()
	if cancel == nil {
		return
	}
	cancel()
	<-done
}

func (a *DesktopApp) runUnpairedPairServer(ctx context.Context, server *quictransport.PeerServer) {
	for {
		client, err := server.Accept(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Printf("necto: unpaired LAN pairing accept failed: %v", err)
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
		go a.handleUnpairedPairRequest(ctx, client)
	}
}

func (a *DesktopApp) handleUnpairedPairRequest(ctx context.Context, client *quictransport.Client) {
	defer func() { _ = client.Close() }()
	if !client.Result().NeedsPairing {
		return
	}
	_ = client.SetReadDeadline(time.Now().Add(5 * time.Second))
	msg, err := client.ReadMessage()
	if err != nil || msg.Kind != frame.SealedControl {
		return
	}
	control, err := frame.DecodeControl(msg.Payload)
	if err != nil {
		return
	}
	if control.Type == protocol.MsgPairOffer {
		uri, err := codec.GetText(control.Msg, 1)
		if err != nil {
			return
		}
		parsed, err := pairing.ParseURI(uri)
		if err != nil || hex.EncodeToString(parsed.InviterDeviceID) != hex.EncodeToString(client.Result().PeerDeviceID) {
			return
		}
		if _, ok, err := a.store.GetHubBinding(ctx); err != nil || ok {
			return
		}
		go func() {
			if _, joinErr := a.JoinHub(uri); joinErr != nil {
				log.Printf("necto: click-pairing offer could not join: %v", joinErr)
			}
		}()
		return
	}
	if control.Type != protocol.MsgPairRequest {
		return
	}
	if _, ok, err := a.store.GetHubBinding(ctx); err != nil {
		return
	} else if ok {
		// The unpaired listener should already be stopped; never let a
		// request through the paired path without the service's own prompt.
		return
	}
	// A remote request is not local consent: an invitation contains the group
	// key. Ask the local user, and create the local group only after an
	// explicit accept.
	requestName, _ := codec.GetText(control.Msg, 1)
	if !a.awaitUnpairedPairRequest(ctx, client.Result().PeerDeviceID, requestName) {
		_ = client.SendControl(protocol.MsgPairReject, map[uint8]any{})
		return
	}
	if _, err := a.CreateLocalGroup(); err != nil {
		log.Printf("necto: click pairing could not create local group: %v", err)
		return
	}
	inv, err := a.CreatePairingInvitation()
	if err != nil {
		log.Printf("necto: click pairing could not create invitation: %v", err)
		return
	}
	_ = client.SetReadDeadline(time.Now().Add(5 * time.Second))
	_ = client.SendControl(protocol.MsgPairOffer, map[uint8]any{1: inv.URI})
	waitForDesktopPairingPeerClose(client, 3*time.Second)
}

// PairLANDiscovered asks a LAN-reachable device for a one-time invitation over
// a NeedsPairing QUIC session, then runs the normal SAS-confirmed JoinHub
// path. It is only offered for an unpaired clicker; an already-grouped device
// adds members through the existing invitation page.
func (a *DesktopApp) PairLANDiscovered(deviceID string) (desktopPairingView, error) {
	var out desktopPairingView
	if _, ok, err := a.store.GetHubBinding(context.Background()); err != nil {
		return out, err
	} else if ok {
		return out, errors.New("这台设备已经加入一个设备组；请使用“生成配对码”邀请新设备。")
	}
	idBytes, err := hex.DecodeString(strings.TrimSpace(deviceID))
	if err != nil || len(idBytes) != 16 {
		return out, errors.New("无效的设备 ID")
	}
	idHex := hex.EncodeToString(idBytes)
	ks, id, err := a.loadDesktopIdentityForPairing(context.Background())
	if err != nil {
		return out, err
	}
	defer id.Wipe()
	defer ks.Close()
	client, err := a.dialUnpairedLAN(idHex, idBytes, id)
	if err != nil {
		return out, err
	}
	defer client.Close()
	if !client.Result().NeedsPairing {
		return out, errors.New("对方已经是同组成员，无需重新配对。")
	}
	a.mu.RLock()
	localName := a.cfg.Device.Name
	a.mu.RUnlock()
	if err := client.SendControl(protocol.MsgPairRequest, map[uint8]any{1: localName}); err != nil {
		return out, err
	}
	// The target now asks its local user before issuing an invitation, so the
	// caller must wait for that decision instead of the old 5-second timeout.
	deadline := time.Now().Add(100 * time.Second)
	for {
		_ = client.SetReadDeadline(deadline)
		msg, err := client.ReadMessage()
		if err != nil {
			return out, errors.New("对方没有确认配对请求，请稍后重试。")
		}
		if msg.Kind != frame.SealedControl {
			continue
		}
		control, err := frame.DecodeControl(msg.Payload)
		if err != nil {
			continue
		}
		if control.Type == protocol.MsgPairReject {
			return out, errors.New("对方拒绝了配对请求。")
		}
		if control.Type != protocol.MsgPairOffer {
			continue
		}
		uri, err := codec.GetText(control.Msg, 1)
		if err != nil {
			continue
		}
		parsed, err := pairing.ParseURI(uri)
		if err != nil || hex.EncodeToString(parsed.InviterDeviceID) != idHex {
			return out, errors.New("对方返回的配对码无效。")
		}
		_ = client.Close()
		// The invitation was served by the target's temporary unpaired
		// listener. Its port changes after it creates the group, so discard the
		// stale cached address and let JoinHub resolve the fresh mDNS record.
		a.lanMu.Lock()
		delete(a.lanAddresses, idHex)
		a.lanMu.Unlock()
		return a.JoinHub(uri)
	}
}

// InviteLANDiscovered adds an unpaired LAN device to the current group. The
// already-paired clicker creates the same one-time invitation as the QR flow,
// sends it over a NeedsPairing QUIC session, and leaves the target to run the
// normal SAS-confirmed JoinHub. The caller must show the returned invitation
// (and its pending SAS) exactly like a manually generated code.
func (a *DesktopApp) InviteLANDiscovered(deviceID string) (desktopInvitation, error) {
	var out desktopInvitation
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return out, errors.New("请先完成配对，再邀请新设备。")
	}
	idBytes, err := hex.DecodeString(strings.TrimSpace(deviceID))
	if err != nil || len(idBytes) != 16 {
		return out, errors.New("无效的设备 ID")
	}
	idHex := hex.EncodeToString(idBytes)
	ks, id, err := a.loadDesktopIdentityForPairing(context.Background())
	if err != nil {
		return out, err
	}
	defer id.Wipe()
	defer ks.Close()
	client, err := a.dialUnpairedLAN(idHex, idBytes, id)
	if err != nil {
		return out, err
	}
	defer client.Close()
	if !client.Result().NeedsPairing {
		return out, errors.New("对方已经加入设备组，无需重复邀请。")
	}
	inv, err := a.CreatePairingInvitation()
	if err != nil {
		return out, err
	}
	if err := client.SendControl(protocol.MsgPairOffer, map[uint8]any{1: inv.URI}); err != nil {
		return out, fmt.Errorf("发送局域网配对邀请失败: %w", err)
	}
	waitForDesktopPairingPeerClose(client, 3*time.Second)
	return inv, nil
}

// waitForDesktopPairingPeerClose keeps a QUIC stream alive long enough for
// the peer to receive its final pairing control frame. Closing immediately
// after SendControl can make the bridge's connection close discard the frame.
// The deadline keeps a dead peer from blocking the caller forever.
func waitForDesktopPairingPeerClose(client *quictransport.Client, timeout time.Duration) {
	if client == nil || timeout <= 0 {
		return
	}
	deadline := time.Now().Add(timeout)
	for {
		if err := client.SetReadDeadline(deadline); err != nil {
			return
		}
		if _, err := client.ReadMessage(); err != nil {
			return
		}
	}
}

// dialUnpairedLAN opens a NeedsPairing QUIC session to a device that has not
// joined a group yet. The mDNS list is only an address hint: if the target's
// temporary listener has moved since the last scan, try its freshly resolved
// address once before giving up. Without this retry a stale port makes the
// invitation fail with the native "context deadline exceeded" error.
func (a *DesktopApp) dialUnpairedLAN(
	idHex string, idBytes []byte, id *identity.Identity,
) (*quictransport.Client, error) {
	dial := func(address string) (*quictransport.Client, error) {
		endpoint := address
		if !strings.Contains(endpoint, "://") {
			endpoint = "quic://" + endpoint
		}
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		return quictransport.Dial(ctx, endpoint, quictransport.ClientConfig{
			Identity: id, AllowUnpaired: true, ExpectedServerID: append([]byte(nil), idBytes...),
			PeerLookup: func([]byte) (ed25519.PublicKey, error) {
				return nil, handshake.ErrUnknownPeer
			},
			HandshakeTimeout: 3 * time.Second, Rand: rand.Reader,
		})
	}

	address := a.lanAddress(idHex)
	if address == "" {
		address = a.resolveLANPairTarget(idHex)
		if address == "" {
			return nil, errors.New("未在局域网找到这台设备，请确认它在同一网络且已打开 Necto。")
		}
	}
	client, err := dial(address)
	if err == nil {
		return client, nil
	}
	log.Printf("necto: LAN pairing dial at cached address failed: %v", err)
	a.lanMu.Lock()
	if a.lanAddresses[idHex] == address {
		delete(a.lanAddresses, idHex)
	}
	a.lanMu.Unlock()
	refreshed := a.resolveLANPairTarget(idHex)
	if refreshed == "" || refreshed == address {
		return nil, errors.New("连接对方设备超时。请确认对方已打开 Necto，并与本机在同一个局域网。")
	}
	client, err = dial(refreshed)
	if err != nil {
		log.Printf("necto: LAN pairing retry failed: %v", err)
		return nil, errors.New("连接对方设备超时。请确认对方已打开 Necto，并与本机在同一个局域网。")
	}
	a.lanMu.Lock()
	if a.lanAddresses != nil {
		a.lanAddresses[idHex] = refreshed
	}
	a.lanMu.Unlock()
	return client, nil
}

// resolveLANPairTarget asks mDNS for a fresh address, ignoring the local cache.
func (a *DesktopApp) resolveLANPairTarget(idHex string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	entry, err := lanResolve(ctx, idHex, 3*time.Second)
	if err != nil {
		return ""
	}
	return entry.Address
}

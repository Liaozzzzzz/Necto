//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

func lanSessionTestEnvelope(t *testing.T, sender, recipient, msgID []byte) []byte {
	t.Helper()
	value := envelope.Envelope{
		Header: envelope.Header{
			Version: envelope.Version, GroupID: bytes.Repeat([]byte{0x42}, 16), Epoch: 1,
			Sender: append([]byte(nil), sender...), MsgID: append([]byte(nil), msgID...),
			SentAtMs: 1, TTLMs: 60_000, Recipients: [][]byte{append([]byte(nil), recipient...)},
			BodyType: protocol.MsgClipPut,
		},
		Nonce: bytes.Repeat([]byte{0x21}, 24),
		Body:  bytes.Repeat([]byte{0x43}, 16),
	}
	payload, err := value.Encode()
	if err != nil {
		t.Fatal(err)
	}
	return payload
}

func TestLanSessionReusesConnectionForMultipleSends(t *testing.T) {
	env := newAppTestEnv(t)
	clientID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	serverID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	server, address, err := quictransport.ListenPeer(quictransport.PeerServerConfig{
		ListenAddr: "127.0.0.1:0", Identity: serverID, Capabilities: 0x1b,
		AllowPairing: true, HandshakeTimeout: 3 * time.Second,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, clientID.DeviceID) {
				return clientID.Ed25519Public, nil
			}
			return nil, handshake.ErrUnknownPeer
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()

	var accepted atomic.Int32
	go func() {
		for {
			client, acceptErr := server.Accept(ctx)
			if acceptErr != nil {
				return
			}
			accepted.Add(1)
			go func() {
				defer client.Close()
				for {
					message, readErr := client.ReadMessage()
					if readErr != nil {
						return
					}
					if message.Kind != frame.SealedEnvelope {
						continue
					}
					env, decodeErr := envelope.Decode(message.Payload)
					if decodeErr != nil {
						continue
					}
					if sendErr := client.SendControl(protocol.MsgEnvelopeAck, map[uint8]any{
						1: env.MsgID, 2: int64(1),
					}); sendErr != nil {
						return
					}
				}
			}()
		}
	}()

	ctxStore := context.Background()
	if err := env.app.store.UpsertPeer(ctxStore, localstore.Peer{
		DeviceID: serverID.DeviceID, GroupID: bytes.Repeat([]byte{0x42}, 16), Name: "Peer",
		Platform: 1, IDPub: serverID.Ed25519Public, XPub: serverID.X25519Public,
		Capabilities: 0x1b, JoinedAtMs: 1,
	}); err != nil {
		t.Fatal(err)
	}
	rt := &desktopSync{identity: clientID}
	env.app.syncRT.Store(rt)
	peer := localstore.Peer{DeviceID: serverID.DeviceID, IDPub: serverID.Ed25519Public}
	peerHex := hex.EncodeToString(serverID.DeviceID)
	env.app.setLanAddresses(map[string]string{peerHex: address})
	t.Cleanup(func() { env.app.lanSessionMgr().closeAll() })

	for i := 0; i < 2; i++ {
		msgID := bytes.Repeat([]byte{byte(0x60 + i)}, 16)
		sendCtx, sendCancel := context.WithTimeout(context.Background(), 3*time.Second)
		err := env.app.sendLanSessionEnvelope(
			sendCtx, clientID, peer, address, msgID,
			lanSessionTestEnvelope(t, clientID.DeviceID, serverID.DeviceID, msgID),
		)
		sendCancel()
		if err != nil {
			t.Fatalf("send %d over reused LAN session: %v", i, err)
		}
	}
	if got := accepted.Load(); got != 1 {
		t.Fatalf("accepted QUIC connections = %d, want 1 reused connection", got)
	}
	manager := env.app.lanSessionMgr()
	if !manager.online(peerHex) {
		t.Fatal("managed outbound session did not mark the peer online")
	}
	devices, err := env.app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, device := range devices {
		if device.DeviceID == peerHex {
			found = true
			if !device.Online || !device.DirectOnline {
				t.Fatalf("managed LAN session did not reach the device read model: %+v", device)
			}
		}
	}
	if !found {
		t.Fatalf("peer %s missing from GetDevices", peerHex)
	}
}

func TestLanSessionFailureBackoffIsExponential(t *testing.T) {
	env := newAppTestEnv(t)
	local, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	peerIdentity, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	peer := localstore.Peer{DeviceID: peerIdentity.DeviceID, IDPub: peerIdentity.Ed25519Public}
	peerHex := hex.EncodeToString(peer.DeviceID)
	const address = "192.0.2.120:4433"

	oldDial := lanDialSession
	oldNow := env.app.now
	t.Cleanup(func() {
		lanDialSession = oldDial
		env.app.now = oldNow
		env.app.lanSessionMgr().closeAll()
	})
	var calls atomic.Int32
	lanDialSession = func(context.Context, *identity.Identity, localstore.Peer, string) (*quictransport.Client, error) {
		calls.Add(1)
		return nil, errors.New("peer offline")
	}
	now := time.Unix(1_800_000_000, 0)
	env.app.now = func() time.Time { return now }
	rt := &desktopSync{identity: local}
	env.app.syncRT.Store(rt)
	manager := env.app.lanSessionMgr()

	if _, err := manager.acquire(context.Background(), rt, peer, address, false); err == nil {
		t.Fatal("offline dial unexpectedly succeeded")
	}
	if got := calls.Load(); got != 1 {
		t.Fatalf("dial calls after first failure = %d, want 1", got)
	}
	_, err = manager.acquire(context.Background(), rt, peer, address, false)
	var pending *lanRetryPendingError
	if !errors.As(err, &pending) {
		t.Fatalf("second acquire error = %v, want lanRetryPendingError", err)
	}
	if got := calls.Load(); got != 1 {
		t.Fatalf("backoff did not suppress a dial: calls = %d", got)
	}

	now = now.Add(3 * time.Second)
	if _, err := manager.acquire(context.Background(), rt, peer, address, false); err == nil {
		t.Fatal("second offline dial unexpectedly succeeded")
	}
	if got := calls.Load(); got != 2 {
		t.Fatalf("dial calls after backoff expiry = %d, want 2", got)
	}
	if wait := manager.backoffUntil(peerHex, address).Sub(now); wait != 2*lanSessionRetryBase {
		t.Fatalf("second backoff = %s, want %s", wait, 2*lanSessionRetryBase)
	}

	// An explicit probe is allowed to bypass the waiting window. It still goes
	// through the same single-flight/backoff recording path.
	if _, err := manager.acquire(context.Background(), rt, peer, address, true); err == nil {
		t.Fatal("forced offline dial unexpectedly succeeded")
	}
	if got := calls.Load(); got != 3 {
		t.Fatalf("forced acquire dial calls = %d, want 3", got)
	}
}

func TestLanSessionAcquireSingleFlightsConcurrentCallers(t *testing.T) {
	env := newAppTestEnv(t)
	local, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	peerIdentity, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	peer := localstore.Peer{DeviceID: peerIdentity.DeviceID, IDPub: peerIdentity.Ed25519Public}

	oldDial := lanDialSession
	t.Cleanup(func() {
		lanDialSession = oldDial
		env.app.lanSessionMgr().closeAll()
	})
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	var calls atomic.Int32
	lanDialSession = func(context.Context, *identity.Identity, localstore.Peer, string) (*quictransport.Client, error) {
		calls.Add(1)
		select {
		case started <- struct{}{}:
		default:
		}
		<-release
		return nil, errors.New("peer offline")
	}
	rt := &desktopSync{identity: local}
	env.app.syncRT.Store(rt)
	manager := env.app.lanSessionMgr()

	results := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() {
			_, acquireErr := manager.acquire(context.Background(), rt, peer, "192.0.2.121:4433", false)
			results <- acquireErr
		}()
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("the first acquire never started its dial")
	}
	time.Sleep(20 * time.Millisecond)
	close(release)
	for i := 0; i < 2; i++ {
		if err := <-results; err == nil {
			t.Fatal("concurrent offline acquire unexpectedly succeeded")
		}
	}
	if got := calls.Load(); got != 1 {
		t.Fatalf("concurrent acquire dial calls = %d, want 1", got)
	}
}

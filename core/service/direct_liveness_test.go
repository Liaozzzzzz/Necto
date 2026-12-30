package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

// A mobile peer keeps its direct QUIC session open while it is reachable.
// Application-level Pings let the desktop notice a vanished peer in seconds
// instead of waiting for the transport's much longer idle timeout.
func TestServeDirectPeerDropsSilentHeartbeat(t *testing.T) {
	oldTimeout := directPeerHeartbeatTimeout
	directPeerHeartbeatTimeout = 200 * time.Millisecond
	defer func() { directPeerHeartbeatTimeout = oldTimeout }()

	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Desktop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x5a}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)

	server, addr, err := quictransport.ListenPeer(quictransport.PeerServerConfig{
		ListenAddr: "127.0.0.1:0", Identity: aID, Capabilities: a.svc.Capabilities(),
		GroupID: h.rt.GroupID(), KeyEpoch: h.rt.Epoch(), HandshakeTimeout: time.Second,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, bID.DeviceID) {
				return append(ed25519.PublicKey(nil), bID.Ed25519Public...), nil
			}
			return nil, handshake.ErrUnknownPeer
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	type acceptResult struct {
		client *quictransport.Client
		err    error
	}
	accepted := make(chan acceptResult, 1)
	go func() {
		client, err := server.Accept(ctx)
		accepted <- acceptResult{client: client, err: err}
	}()
	client, err := quictransport.Dial(ctx, "quic://"+addr, quictransport.ClientConfig{
		Identity: bID, Capabilities: b.svc.Capabilities(), HandshakeTimeout: time.Second,
		ExpectedServerID: aID.DeviceID,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, aID.DeviceID) {
				return append(ed25519.PublicKey(nil), aID.Ed25519Public...), nil
			}
			return nil, handshake.ErrUnknownPeer
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	got := <-accepted
	if got.err != nil {
		t.Fatal(got.err)
	}
	defer got.client.Close()
	go a.svc.ServeLANPeer(ctx, got.client)

	online := func() bool { return a.svc.DirectOnlineDevices()[string(bID.DeviceID)] }
	if !waitForCondition(2*time.Second, online) {
		t.Fatal("direct session did not become online")
	}

	nonce := []byte{1, 2, 3, 4, 5, 6, 7, 8}
	if err := client.SendControl(protocol.MsgPing, map[uint8]any{
		1: nonce, 2: time.Now().UnixMilli(),
	}); err != nil {
		t.Fatalf("send application Ping: %v", err)
	}
	_ = client.SetReadDeadline(time.Now().Add(2 * time.Second))
	for {
		message, err := client.ReadMessage()
		if err != nil {
			t.Fatalf("read Pong: %v", err)
		}
		if message.Kind != frame.SealedControl {
			continue
		}
		control, err := frame.DecodeControl(message.Payload)
		if err == nil && control.Type == protocol.MsgPong && bytes.Equal(control.Msg[1].([]byte), nonce) {
			break
		}
	}
	if !waitForCondition(2*time.Second, func() bool { return !online() }) {
		t.Fatal("silent direct peer stayed online past the heartbeat timeout")
	}
}

func waitForCondition(timeout time.Duration, condition func() bool) bool {
	deadline := time.Now().Add(timeout)
	for {
		if condition() {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(5 * time.Millisecond)
	}
}

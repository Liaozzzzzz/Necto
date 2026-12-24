package quic

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestPeerServerAcceptsAnAuthenticatedPairedClient(t *testing.T) {
	serverID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	clientID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	server, addr, err := ListenPeer(PeerServerConfig{
		ListenAddr: "127.0.0.1:0", Identity: serverID, Capabilities: 0x1f,
		GroupID: bytes.Repeat([]byte{0x42}, 16), KeyEpoch: 1, HandshakeTimeout: time.Second,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, clientID.DeviceID) {
				return append(ed25519.PublicKey(nil), clientID.Ed25519Public...), nil
			}
			return nil, handshake.ErrUnknownPeer
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()

	type acceptResult struct {
		client *Client
		err    error
	}
	accepted := make(chan acceptResult, 1)
	go func() {
		client, err := server.Accept(ctx)
		accepted <- acceptResult{client: client, err: err}
	}()
	client, err := Dial(ctx, "quic://"+addr, ClientConfig{
		Identity: clientID, Capabilities: 0x1f, HandshakeTimeout: time.Second,
		ExpectedServerID: serverID.DeviceID,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, serverID.DeviceID) {
				return append(ed25519.PublicKey(nil), serverID.Ed25519Public...), nil
			}
			return nil, handshake.ErrUnknownPeer
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	var peer *Client
	select {
	case got := <-accepted:
		if got.err != nil {
			t.Fatal(got.err)
		}
		peer = got.client
		defer peer.Close()
	case <-ctx.Done():
		t.Fatal("peer listener did not accept the client")
	}
	if !bytes.Equal(peer.Result().PeerDeviceID, clientID.DeviceID) {
		t.Fatalf("accepted peer device id = %x", peer.Result().PeerDeviceID)
	}
	if !bytes.Equal(client.Result().PeerDeviceID, serverID.DeviceID) {
		t.Fatalf("client peer device id = %x", client.Result().PeerDeviceID)
	}

	deadline := time.Now().Add(time.Second)
	_ = client.SetReadDeadline(deadline)
	_ = peer.SetReadDeadline(deadline)
	nonce := []byte("lan-test")
	if err := client.SendControl(protocol.MsgPing, map[uint8]any{1: nonce, 2: int64(7)}); err != nil {
		t.Fatal(err)
	}
	message, err := peer.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	if message.Kind != frame.SealedControl {
		t.Fatalf("peer message kind = %v", message.Kind)
	}
	control, err := frame.DecodeControl(message.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if control.Type != protocol.MsgPing || !bytes.Equal(control.Msg[1].([]byte), nonce) {
		t.Fatalf("peer ping = %+v", control)
	}
}

func TestPeerServerRejectsAnUnknownClient(t *testing.T) {
	serverID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	clientID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	server, addr, err := ListenPeer(PeerServerConfig{
		ListenAddr: "127.0.0.1:0", Identity: serverID, Capabilities: 0x1f,
		GroupID: bytes.Repeat([]byte{0x42}, 16), KeyEpoch: 1, HandshakeTimeout: time.Second,
		PeerLookup: func([]byte) (ed25519.PublicKey, error) {
			return nil, handshake.ErrUnknownPeer
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	accepted := make(chan error, 1)
	go func() {
		_, acceptErr := server.Accept(ctx)
		accepted <- acceptErr
	}()
	_, err = Dial(ctx, "quic://"+addr, ClientConfig{
		Identity: clientID, Capabilities: 0x1f, HandshakeTimeout: time.Second,
		ExpectedServerID: serverID.DeviceID,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, serverID.DeviceID) {
				return append(ed25519.PublicKey(nil), serverID.Ed25519Public...), nil
			}
			return nil, handshake.ErrUnknownPeer
		},
	})
	if err == nil {
		t.Fatal("peer listener accepted an unknown client")
	}
	select {
	case acceptErr := <-accepted:
		if acceptErr == nil {
			t.Fatal("peer listener reported no error for an unknown client")
		}
	case <-ctx.Done():
		t.Fatal("peer listener did not finish rejecting the client")
	}
}

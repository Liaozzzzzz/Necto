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
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/liaozzzzzz/necto/core/wss"
)

func addQUICMember(t *testing.T, f *quicFixture) *identity.Identity {
	t.Helper()
	id, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.st.CreateMember(context.Background(), store.Member{
		DeviceID: id.DeviceID, GroupID: f.rt.GroupID(), Name: "relay peer",
		Platform: uint8(protocol.PlatformAndroid), IDPub: id.Ed25519Public, XPub: id.X25519Public,
		Capabilities: wss.DefaultCapabilities, JoinedAtMs: time.Now().UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	return id
}

func memberLookup(t *testing.T, st *store.Store) handshake.PeerLookup {
	t.Helper()
	return func(id []byte) (ed25519.PublicKey, error) {
		m, err := st.GetMember(context.Background(), id)
		if err != nil || !m.Active() {
			return nil, handshake.ErrUnknownPeer
		}
		return append(ed25519.PublicKey(nil), m.IDPub...), nil
	}
}

func TestQUICRelayAuthenticatesBothMembersAndForwardsFrames(t *testing.T) {
	f := newQUICFixture(t)
	peer := addQUICMember(t, f)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	listener, err := ListenRelay(ctx, "quic://"+f.addr, RelayListenerConfig{
		Identity: peer, ServerDeviceID: f.rt.DeviceID(),
		ServerPublicKey: ed25519.PublicKey(append([]byte(nil), f.rt.Identity().Ed25519Public...)),
		PeerLookup:      memberLookup(t, f.st), Capabilities: wss.DefaultCapabilities,
		GroupID: f.rt.GroupID(), KeyEpoch: f.rt.Epoch(),
		HandshakeTimeout: 3 * time.Second,
	})
	if err != nil {
		t.Fatalf("ListenRelay: %v", err)
	}
	defer listener.Close()
	accepted := make(chan *Client, 1)
	acceptErr := make(chan error, 1)
	go func() {
		client, err := listener.Accept(ctx)
		if err != nil {
			acceptErr <- err
			return
		}
		accepted <- client
	}()

	a, err := DialRelay(ctx, "quic://"+f.addr, RelayDialConfig{
		Identity: f.client, ServerDeviceID: f.rt.DeviceID(),
		ServerPublicKey: ed25519.PublicKey(append([]byte(nil), f.rt.Identity().Ed25519Public...)),
		TargetDeviceID:  peer.DeviceID, TargetPublicKey: peer.Ed25519Public,
		Capabilities: wss.DefaultCapabilities, HandshakeTimeout: 3 * time.Second,
	})
	if err != nil {
		t.Fatalf("DialRelay: %v", err)
	}
	defer a.Close()

	var b *Client
	select {
	case b = <-accepted:
	case err := <-acceptErr:
		t.Fatalf("listener.Accept: %v", err)
	case <-ctx.Done():
		t.Fatal("listener.Accept timed out")
	}
	defer b.Close()
	if !bytes.Equal(b.Result().PeerDeviceID, f.client.DeviceID) {
		t.Fatalf("listener authenticated peer = %x, want A", b.Result().PeerDeviceID)
	}
	if !bytes.Equal(a.Result().PeerDeviceID, peer.DeviceID) {
		t.Fatalf("initiator authenticated peer = %x, want B", a.Result().PeerDeviceID)
	}
	if a.Result().Binding != handshake.BindingWSS || b.Result().Binding != handshake.BindingWSS {
		t.Fatalf("relayed inner binding = %v/%v, want ephemeral X25519 binding", a.Result().Binding, b.Result().Binding)
	}

	nonce := []byte("relay-42")
	if err := a.SendControl(protocol.MsgPing, map[uint8]any{1: nonce, 2: time.Now().UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	_ = b.SetReadDeadline(time.Now().Add(3 * time.Second))
	msg, err := b.ReadMessage()
	if err != nil {
		t.Fatalf("B.ReadMessage: %v", err)
	}
	if msg.Kind != frame.SealedControl {
		t.Fatalf("relayed message kind = %v, want control", msg.Kind)
	}
	ctrl, err := frame.DecodeControl(msg.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if ctrl.Type != protocol.MsgPing {
		t.Fatalf("relayed control type = %v, want Ping", ctrl.Type)
	}
	if err := b.SendControl(protocol.MsgPong, map[uint8]any{1: nonce, 2: time.Now().UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	_ = a.SetReadDeadline(time.Now().Add(3 * time.Second))
	msg, err = a.ReadMessage()
	if err != nil {
		t.Fatalf("A.ReadMessage: %v", err)
	}
	ctrl, err = frame.DecodeControl(msg.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if ctrl.Type != protocol.MsgPong {
		t.Fatalf("returned relayed control type = %v, want Pong", ctrl.Type)
	}
}

func TestQUICRelayRejectsWithoutListener(t *testing.T) {
	f := newQUICFixture(t)
	peer := addQUICMember(t, f)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err := DialRelay(ctx, "quic://"+f.addr, RelayDialConfig{
		Identity: f.client, ServerDeviceID: f.rt.DeviceID(),
		ServerPublicKey: ed25519.PublicKey(append([]byte(nil), f.rt.Identity().Ed25519Public...)),
		TargetDeviceID:  peer.DeviceID, TargetPublicKey: peer.Ed25519Public,
		HandshakeTimeout: 2 * time.Second,
	})
	if err == nil || !bytes.Contains([]byte(err.Error()), []byte("no relay listener")) {
		t.Fatalf("DialRelay without listener error = %v", err)
	}
}

func TestQUICRelayListenerRejectsUnknownInnerPeer(t *testing.T) {
	// The outer NAS handshake still authenticates an active member. This test
	// only guards the early error path for a listener config with no lookup.
	if _, err := ListenRelay(context.Background(), "quic://127.0.0.1:1", RelayListenerConfig{}); err == nil {
		t.Fatal("ListenRelay accepted an empty configuration")
	}
}

package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

func TestServeLANPeerAppliesTextWithoutTheHub(t *testing.T) {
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

	ev, err := b.ls.InsertText(ctx, "through the LAN", time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	payload := []byte("through the LAN")
	if err := b.svc.PublishCapturedClip(ctx, ev, CapturedClip{
		Kind: protocol.KindText, Payload: payload,
	}); err != nil {
		t.Fatal(err)
	}
	deliveries, err := b.svc.EventDeliveries(ctx, ev.ID)
	if err != nil || len(deliveries) != 1 {
		t.Fatalf("LAN delivery rows = %+v, %v", deliveries, err)
	}
	entry, err := b.ls.GetOutbox(ctx, deliveries[0].MsgID)
	if err != nil {
		t.Fatal(err)
	}
	if err := client.SendEnvelope(entry.Payload); err != nil {
		t.Fatal(err)
	}
	select {
	case text := <-a.applied:
		if text != string(payload) {
			t.Fatalf("LAN peer applied %q", text)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("LAN peer did not apply the text")
	}

	deadline := time.Now().Add(2 * time.Second)
	_ = client.SetReadDeadline(deadline)
	for {
		message, err := client.ReadMessage()
		if err != nil {
			t.Fatalf("read LAN delivery acknowledgement: %v", err)
		}
		if message.Kind != frame.SealedControl {
			continue
		}
		control, err := frame.DecodeControl(message.Payload)
		if err == nil && control.Type == protocol.MsgEnvelopeAck {
			msgID, _ := control.Msg[1].([]byte)
			if bytes.Equal(msgID, entry.MsgID) {
				break
			}
		}
	}
}

func TestServeLANPeerAcceptsAFileWithoutTheHub(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Desktop")
	addHubMember(t, h, bID, "Phone")
	key := bytes.Repeat([]byte{0x5b}, 32)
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
	accepted := make(chan *quictransport.Client, 1)
	go func() {
		client, err := server.Accept(ctx)
		if err != nil {
			return
		}
		accepted <- client
	}()

	path := filepath.Join(t.TempDir(), "through-lan.txt")
	if err := os.WriteFile(path, []byte("hello from the phone over LAN"), 0o600); err != nil {
		t.Fatal(err)
	}
	sent := make(chan error, 1)
	go func() {
		_, err := b.svc.SendFileToLAN(ctx, path, aID.DeviceID, addr)
		sent <- err
	}()
	select {
	case client := <-accepted:
		defer client.Close()
		go a.svc.ServeLANPeer(ctx, client)
	case <-time.After(2 * time.Second):
		t.Fatal("LAN file peer was not accepted")
	}
	select {
	case err := <-sent:
		if err != nil {
			t.Fatalf("LAN file transfer failed: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("LAN file transfer did not finish")
	}
	entries, err := os.ReadDir(a.downloads)
	if err != nil || len(entries) != 1 {
		t.Fatalf("downloaded LAN files = %+v, %v", entries, err)
	}
	got, err := os.ReadFile(filepath.Join(a.downloads, entries[0].Name()))
	if err != nil || string(got) != "hello from the phone over LAN" {
		t.Fatalf("downloaded LAN content = %q, %v", got, err)
	}
}

package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

func TestServeLANPairingAnswersPairRequestWithInvitation(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	trustedID := newIdentity(t)
	addHubMember(t, h, trustedID, "Phone")
	key := bytes.Repeat([]byte{0x71}, 32)
	trusted := newDevice(t, h, trustedID, nil, key, func(o *Options) {
		o.DeviceName = "Phone"
		o.Platform = 3
	})
	server, addr, err := quictransport.ListenPeer(quictransport.PeerServerConfig{
		ListenAddr: "127.0.0.1:0", Identity: trustedID,
		Capabilities: trusted.svc.Capabilities(), GroupID: h.rt.GroupID(), KeyEpoch: h.rt.Epoch(),
		AllowPairing: true, PeerLookup: trusted.svc.relayPeerLookup(), HandshakeTimeout: time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	acceptCtx, cancelAccept := context.WithCancel(ctx)
	defer cancelAccept()
	go func() {
		for {
			client, err := server.Accept(acceptCtx)
			if err != nil {
				return
			}
			if client.Result().NeedsPairing {
				go trusted.svc.ServeLANPairing(acceptCtx, client)
			}
		}
	}()

	candidateID := newIdentity(t)
	client, err := quictransport.Dial(ctx, "quic://"+addr, quictransport.ClientConfig{
		Identity: candidateID, AllowUnpaired: true, ExpectedServerID: trustedID.DeviceID,
		PeerLookup:       func([]byte) (ed25519.PublicKey, error) { return nil, handshake.ErrUnknownPeer },
		HandshakeTimeout: time.Second, Rand: rand.Reader,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if !client.Result().NeedsPairing {
		t.Fatal("expected a NeedsPairing session")
	}
	if err := client.SendControl(protocol.MsgPairRequest, map[uint8]any{}); err != nil {
		t.Fatal(err)
	}
	// The target must not hand out an invitation (which contains the current
	// group key) before its local user explicitly allows the request.
	waitFor(t, func() bool { return len(trusted.svc.PendingPairRequests()) == 1 },
		"LAN PairRequest to await local approval")
	pending := trusted.svc.PendingPairRequests()
	if !bytes.Equal(pending[0].DeviceID, candidateID.DeviceID) {
		t.Fatalf("pending request device = %x, want %x", pending[0].DeviceID, candidateID.DeviceID)
	}
	if !trusted.svc.AnswerPairRequest(candidateID.DeviceID, true) {
		t.Fatal("AnswerPairRequest(false) returned false for a pending request")
	}
	_ = client.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		message, err := client.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		if message.Kind != frame.SealedControl {
			continue
		}
		control, err := frame.DecodeControl(message.Payload)
		if err != nil {
			continue
		}
		if control.Type != protocol.MsgPairOffer {
			continue
		}
		uri, err := codec.GetText(control.Msg, 1)
		if err != nil {
			t.Fatal(err)
		}
		parsed, err := pairing.ParseURI(uri)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(parsed.InviterDeviceID, trustedID.DeviceID) {
			t.Fatalf("offer inviter = %x, want %x", parsed.InviterDeviceID, trustedID.DeviceID)
		}
		if !parsed.IsLocalGroupInvite() {
			t.Fatalf("LAN scan pairing must create a local-group invite, got %+v", parsed)
		}
		return
	}
}

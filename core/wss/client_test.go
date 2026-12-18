package wss

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"errors"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func fixtureServerLookup(f *wssFixture) func([]byte) (ed25519.PublicKey, error) {
	return func(deviceID []byte) (ed25519.PublicKey, error) {
		if bytes.Equal(deviceID, f.rt.DeviceID()) {
			return ed25519.PublicKey(append([]byte(nil), f.rt.Identity().Ed25519Public...)), nil
		}
		return nil, handshake.ErrUnknownPeer
	}
}

func readClientMessageWithoutDevList(t *testing.T, c *Client) frame.Message {
	t.Helper()
	for {
		m, err := c.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		if m.Kind == frame.SealedControl {
			if ctrl, err := frame.DecodeControl(m.Payload); err == nil && ctrl.Type == protocol.MsgDevList {
				continue
			}
		}
		return m
	}
}

func TestClientHandshakeEnvelopeRoundTrip(t *testing.T) {
	f := newWSSFixture(t, nil)
	aID := f.newIdentity()
	bID := f.newIdentity()
	f.addMember(t, aID, "Laptop")
	f.addMember(t, bID, "Phone")
	ctx := context.Background()
	a, err := Dial(ctx, f.wsURL, ClientConfig{Identity: aID, PeerLookup: fixtureServerLookup(f)})
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	if a.Result().NeedsPairing || !bytes.Equal(a.Result().PeerDeviceID, f.rt.DeviceID()) {
		t.Fatalf("client handshake result = %#v", a.Result())
	}
	env, envBytes := f.envelopeFor(t, aID, "hello from client", 1)
	if err := a.SendEnvelope(envBytes); err != nil {
		t.Fatal(err)
	}
	ackMsg := readClientMessageWithoutDevList(t, a)
	if ackMsg.Kind != frame.SealedControl {
		t.Fatalf("ack kind = %s", ackMsg.Kind)
	}
	ack, err := frame.DecodeControl(ackMsg.Payload)
	if err != nil || ack.Type != protocol.MsgEnvelopeAck {
		t.Fatalf("ack control = %#v, %v", ack, err)
	}
	gotID, _ := codec.GetBytes(ack.Msg, 1)
	if !bytes.Equal(gotID, env.MsgID) {
		t.Fatalf("ack msg_id = %x, want %x", gotID, env.MsgID)
	}

	b, err := Dial(ctx, f.wsURL, ClientConfig{Identity: bID, PeerLookup: fixtureServerLookup(f)})
	if err != nil {
		t.Fatal(err)
	}
	defer b.Close()
	m := readClientMessageWithoutDevList(t, b)
	if m.Kind != frame.SealedEnvelope || !bytes.Equal(m.Payload, envBytes) {
		t.Fatalf("B got kind=%s payload_equal=%v", m.Kind, bytes.Equal(m.Payload, envBytes))
	}
	gotEnv, err := envelope.Decode(m.Payload)
	if err != nil || !bytes.Equal(gotEnv.MsgID, env.MsgID) {
		t.Fatalf("B envelope decode: %v", err)
	}
	if err := b.SendDeliveredAck([][]byte{env.MsgID}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		q, err := f.st.ListQueuedEnvelopes(ctx, bID.DeviceID, time.Now().UnixMilli(), 10)
		return err == nil && len(q) == 0
	}, "DeliveredAck from client to update queue")
}

func TestClientNeedsPairingAndUnknownServer(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.AllowPairing = true })
	unknown := f.newIdentity()
	ctx := context.Background()
	c, err := Dial(ctx, f.wsURL, ClientConfig{
		Identity: unknown, PeerLookup: fixtureServerLookup(f), AllowUnpaired: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if !c.Result().NeedsPairing {
		t.Fatal("unknown client was not told needs_pairing")
	}

	// Without AllowUnpaired the client must refuse an unknown hub.
	_, err = Dial(ctx, f.wsURL, ClientConfig{
		Identity: unknown, PeerLookup: func([]byte) (ed25519.PublicKey, error) {
			return nil, handshake.ErrUnknownPeer
		},
	})
	if err == nil {
		t.Fatal("client accepted an unknown hub without AllowUnpaired")
	}
}

func TestClientRejectsUnexpectedServerID(t *testing.T) {
	f := newWSSFixture(t, nil)
	id := f.newIdentity()
	f.addMember(t, id, "Laptop")
	wrong := bytes.Repeat([]byte{0x99}, 16)
	_, err := Dial(context.Background(), f.wsURL, ClientConfig{
		Identity: id, PeerLookup: fixtureServerLookup(f), ExpectedServerID: wrong,
	})
	if err == nil {
		t.Fatal("client accepted a server with the wrong pinned device id")
	}
	if !errors.Is(err, handshake.ErrBadHandshake) {
		t.Fatalf("wrong server id error = %v, want ErrBadHandshake", err)
	}
}

func TestClientControlPingPongAndClose(t *testing.T) {
	f := newWSSFixture(t, nil)
	id := f.newIdentity()
	f.addMember(t, id, "Laptop")
	c, err := Dial(context.Background(), f.wsURL, ClientConfig{
		Identity: id, PeerLookup: fixtureServerLookup(f),
	})
	if err != nil {
		t.Fatal(err)
	}
	nonce := []byte{1, 2, 3, 4, 5, 6, 7, 8}
	if err := c.SendTransportPing(nonce); err != nil {
		t.Fatal(err)
	}
	if err := c.SendControl(protocol.MsgPing, map[uint8]any{1: nonce, 2: int64(4321)}); err != nil {
		t.Fatal(err)
	}
	m := readClientMessageWithoutDevList(t, c)
	if m.Kind != frame.SealedControl {
		t.Fatalf("response kind = %s, want Control", m.Kind)
	}
	ctl, err := frame.DecodeControl(m.Payload)
	if err != nil || ctl.Type != protocol.MsgPong {
		t.Fatalf("ping response = %#v, %v", ctl, err)
	}
	gotNonce, _ := codec.GetBytes(ctl.Msg, 1)
	if !bytes.Equal(gotNonce, nonce) {
		t.Fatalf("pong nonce = %x", gotNonce)
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	if err := c.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if _, err := c.ReadMessage(); err == nil {
		t.Fatal("ReadMessage after Close succeeded")
	}
}

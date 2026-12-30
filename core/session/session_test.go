package session

import (
	"bytes"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func nonceReader(start byte) *bytes.Reader {
	return bytes.NewReader(seq(start, crypto.NonceSize))
}

func TestClientServerMessageRoundTrip(t *testing.T) {
	c2s, s2c := seq(1, 32), seq(2, 32)
	client, err := NewClient(c2s, s2c)
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(c2s, s2c)
	if err != nil {
		t.Fatal(err)
	}
	// Client -> server Envelope message.
	f, err := client.Seal(frame.Message{Kind: frame.SealedEnvelope, Payload: []byte("envelope bytes")}, 0, nonceReader(100))
	if err != nil {
		t.Fatal(err)
	}
	if f.Type != frame.TypeSealed {
		t.Fatalf("sealed frame type = %s", f.Type)
	}
	got, err := server.Open(f)
	if err != nil || got.Kind != frame.SealedEnvelope || !bytes.Equal(got.Payload, []byte("envelope bytes")) {
		t.Fatalf("server.Open = %#v, %v", got, err)
	}
	// Server -> client KeyGrant with ACK_REQ.
	f, err = server.Seal(frame.Message{Kind: frame.SealedKeyGrant, Payload: []byte("grant")}, frame.FlagAckReq, nonceReader(120))
	if err != nil {
		t.Fatal(err)
	}
	got, err = client.Open(f)
	if err != nil || got.Kind != frame.SealedKeyGrant || !bytes.Equal(got.Payload, []byte("grant")) {
		t.Fatalf("client.Open = %#v, %v", got, err)
	}
}

func TestSealOpenControl(t *testing.T) {
	client, _ := NewClient(seq(1, 32), seq(2, 32))
	server, _ := NewServer(seq(1, 32), seq(2, 32))
	ctrl := frame.Control{
		Type: protocol.MsgPing,
		Msg:  map[uint8]any{1: seq(7, 8), 2: int64(-5)},
	}
	f, err := client.SealControl(ctrl, 0, nonceReader(10))
	if err != nil {
		t.Fatal(err)
	}
	got, err := server.OpenControl(f)
	if err != nil {
		t.Fatal(err)
	}
	if got.Type != ctrl.Type {
		t.Fatalf("control type = %d", got.Type)
	}
	if !bytes.Equal(got.Msg[1].([]byte), seq(7, 8)) || got.Msg[2].(int64) != -5 {
		t.Fatalf("control msg = %#v", got.Msg)
	}
	reply := frame.Control{Type: protocol.MsgPong, Msg: map[uint8]any{1: seq(7, 8)}}
	f, err = server.SealControl(reply, 0, nonceReader(20))
	if err != nil {
		t.Fatal(err)
	}
	got, err = client.OpenControl(f)
	if err != nil || got.Type != protocol.MsgPong {
		t.Fatalf("client OpenControl = %#v, %v", got, err)
	}
}

func TestSessionErrors(t *testing.T) {
	if _, err := NewClient(make([]byte, 31), make([]byte, 32)); !errors.Is(err, ErrBadSession) {
		t.Error("short c2s key accepted")
	}
	if _, err := NewServer(make([]byte, 32), nil); !errors.Is(err, ErrBadSession) {
		t.Error("nil s2c key accepted")
	}
	client, _ := NewClient(seq(1, 32), seq(2, 32))
	server, _ := NewServer(seq(1, 32), seq(2, 32))
	f, err := client.Seal(frame.Message{Kind: frame.SealedEnvelope, Payload: []byte("x")}, 0, nonceReader(1))
	if err != nil {
		t.Fatal(err)
	}
	// A client cannot open its own client->server frame (wrong key + direction).
	if _, err := client.Open(f); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("reflection error = %v, want ErrDecrypt", err)
	}
	tampered := f
	tampered.Flags ^= frame.FlagAckReq
	if _, err := server.Open(tampered); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("flags tamper error = %v, want ErrDecrypt", err)
	}
	if _, err := server.Open(frame.Frame{Type: frame.TypePing}); !errors.Is(err, ErrBadSession) {
		t.Error("non-SEALED frame accepted by Open")
	}
	// OpenControl must reject a non-Control message even if the payload is valid CBOR.
	envFrame, err := client.Seal(frame.Message{Kind: frame.SealedEnvelope, Payload: []byte("x")}, 0, nonceReader(2))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := server.OpenControl(envFrame); !errors.Is(err, ErrBadSession) {
		t.Error("OpenControl accepted Envelope message")
	}
	client.Close()
	if _, err := client.Seal(frame.Message{Kind: frame.SealedEnvelope}, 0, nonceReader(3)); !errors.Is(err, ErrBadSession) {
		t.Error("closed session allowed Seal")
	}
	if _, err := client.Open(f); !errors.Is(err, ErrBadSession) {
		t.Error("closed session allowed Open")
	}
}

func controlMessage(t *testing.T, typ protocol.MessageType, msg map[uint8]any) frame.Message {
	t.Helper()
	payload, err := (frame.Control{Type: typ, Msg: msg}).Encode()
	if err != nil {
		t.Fatal(err)
	}
	return frame.Message{Kind: frame.SealedControl, Payload: payload}
}

func TestCheckPairingPolicy(t *testing.T) {
	msg := map[uint8]any{1: []byte("x")}
	for _, typ := range []protocol.MessageType{protocol.MsgPairHello, protocol.MsgPairAccept, protocol.MsgPairConfirm, protocol.MsgPairReject, protocol.MsgDevList} {
		if err := CheckPairingPolicy(controlMessage(t, typ, msg), true); err != nil {
			t.Errorf("allowed pairing control %s rejected: %v", typ, err)
		}
	}
	for _, typ := range []protocol.MessageType{protocol.MsgPing, protocol.MsgKeyAck, protocol.MsgClipPut} {
		if err := CheckPairingPolicy(controlMessage(t, typ, msg), true); !errors.Is(err, ErrPairingRequired) {
			t.Errorf("blocked pairing control %s error = %v", typ, err)
		}
	}
	for _, m := range []frame.Message{
		{Kind: frame.SealedEnvelope, Payload: []byte("x")},
		{Kind: frame.SealedKeyGrant, Payload: []byte("x")},
		{Kind: frame.SealedKind(99), Payload: []byte("x")},
	} {
		if err := CheckPairingPolicy(m, true); !errors.Is(err, ErrPairingRequired) {
			t.Errorf("message kind %s before pairing error = %v", m.Kind, err)
		}
	}
	// After pairing the same messages are allowed.
	if err := CheckPairingPolicy(frame.Message{Kind: frame.SealedEnvelope}, false); err != nil {
		t.Errorf("paired session envelope rejected: %v", err)
	}
	// A Control with malformed payload is a bad session, not a valid allowed message.
	if err := CheckPairingPolicy(frame.Message{Kind: frame.SealedControl, Payload: []byte{0xff}}, true); !errors.Is(err, ErrBadSession) {
		t.Errorf("malformed Control error = %v", err)
	}
}

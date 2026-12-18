package frame

import (
	"bytes"
	"encoding/hex"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestMessageGoldenAndRoundTrip(t *testing.T) {
	m := Message{Kind: SealedEnvelope, Payload: []byte("hi")}
	b, err := m.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(b); got != "a2010102426869" {
		t.Fatalf("Message encoding = %s, want a2010102426869", got)
	}
	got, err := DecodeMessage(b)
	if err != nil || got.Kind != SealedEnvelope || !bytes.Equal(got.Payload, []byte("hi")) {
		t.Fatalf("DecodeMessage = %#v, %v", got, err)
	}
	for _, kind := range []SealedKind{SealedEnvelope, SealedControl, SealedKeyGrant, SealedKind(99)} {
		x := Message{Kind: kind, Payload: []byte("payload")}
		b, err := x.Encode()
		if err != nil {
			t.Fatal(err)
		}
		y, err := DecodeMessage(b)
		if err != nil || y.Kind != kind || !bytes.Equal(y.Payload, x.Payload) {
			t.Fatalf("kind %d round trip = %#v, %v", kind, y, err)
		}
	}
	if SealedEnvelope.String() != "Envelope" || SealedKind(99).String() != "Unknown(99)" {
		t.Error("unexpected SealedKind.String")
	}
}

func TestMessageValidation(t *testing.T) {
	if _, err := (Message{Kind: 0}).Encode(); !errors.Is(err, ErrBadMessage) {
		t.Error("kind 0 accepted")
	}
	if _, err := DecodeMessage([]byte{0xff}); !errors.Is(err, ErrBadMessage) {
		t.Error("garbage message accepted")
	}
	if _, err := (Message{Kind: SealedEnvelope, Payload: make([]byte, MaxMessagePayload+1)}).Encode(); !errors.Is(err, ErrBadMessage) {
		t.Error("oversize message payload accepted")
	}
	if _, err := (Message{Kind: SealedEnvelope, Payload: make([]byte, MaxMessagePayload)}).Encode(); err != nil {
		t.Errorf("max-size message payload rejected: %v", err)
	}
	// A message at the payload limit still fits after sealing (the frame check).
	m := Message{Kind: SealedEnvelope, Payload: make([]byte, MaxMessagePayload)}
	plain, err := m.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if len(plain)+crypto.NonceSize+crypto.TagSize > MaxPayload {
		t.Fatalf("MaxMessagePayload does not fit a SEALED frame: %d", len(plain))
	}
}

func TestControlRoundTrip(t *testing.T) {
	c := Control{
		Type: protocol.MsgPing,
		Msg: map[uint8]any{
			1: seq(3, 8),
			2: int64(-123456789),
		},
	}
	b, err := c.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeControl(b)
	if err != nil {
		t.Fatal(err)
	}
	if got.Type != c.Type || !bytes.Equal(got.Msg[1].([]byte), seq(3, 8)) || got.Msg[2].(int64) != -123456789 {
		t.Fatalf("decoded Control = %#v", got)
	}

	unknown := Control{Type: protocol.MessageType(0x7777), Msg: map[uint8]any{}}
	b, err = unknown.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err = DecodeControl(b)
	if err != nil || got.Type != unknown.Type {
		t.Fatalf("unknown Control round trip = %#v, %v", got, err)
	}
	if _, err := (Control{}).Encode(); !errors.Is(err, ErrBadMessage) {
		t.Error("control type 0 accepted")
	}
	if _, err := (Control{Type: protocol.MsgPing}).Encode(); !errors.Is(err, ErrBadMessage) {
		t.Error("nil control msg accepted")
	}
}

func FuzzDecodeMessageWrappersNoPanic(f *testing.F) {
	seeds := [][]byte{
		{},
		{0xa2, 0x01, 0x01, 0x02, 0x40},
		{0xa2, 0x01, 0x02, 0x02, 0x40},
		{0xff},
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		if m, err := DecodeMessage(data); err == nil {
			if _, err := m.Encode(); err != nil {
				t.Fatalf("decoded Message failed to encode: %v", err)
			}
		}
		if c, err := DecodeControl(data); err == nil {
			if _, err := c.Encode(); err != nil {
				t.Fatalf("decoded Control failed to encode: %v", err)
			}
		}
	})
}

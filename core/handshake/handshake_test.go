package handshake

import (
	"bytes"
	"encoding/hex"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/codec"
	ncrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func unhex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func testHello() Hello {
	return Hello{
		DeviceID:     seq(0x10, 16),
		MinVersion:   1,
		MaxVersion:   1,
		Capabilities: 0x1b,
		Nonce:        seq(0x20, 32),
	}
}

func testHelloAck() HelloAck {
	return HelloAck{
		DeviceID:      seq(0x30, 16),
		ChosenVersion: 1,
		Capabilities:  0x1b,
		Nonce:         seq(0x40, 32),
		ServerTimeMs:  1766000000000,
		NeedsPairing:  false,
		GroupID:        seq(0x50, 16),
	}
}

func TestHelloGoldenVectors(t *testing.T) {
	h := testHello()
	body, err := EncodeBody(KindHello, h)
	if err != nil {
		t.Fatal(err)
	}
	const wantBody = "a70150101112131415161718191a1b1c1d1e1f0201030104181b055820202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f06f607f6"
	if hex.EncodeToString(body) != wantBody {
		t.Fatalf("Hello body = %x\nwant %s", body, wantBody)
	}
	msg, err := EncodeMessage(KindHello, h)
	if err != nil {
		t.Fatal(err)
	}
	const wantMsg = "a20101025841a70150101112131415161718191a1b1c1d1e1f0201030104181b055820202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f06f607f6"
	if hex.EncodeToString(msg) != wantMsg {
		t.Fatalf("Hello message = %x\nwant %s", msg, wantMsg)
	}
	decoded, err := DecodeMessage(msg)
	if err != nil {
		t.Fatal(err)
	}
	if decoded.Kind != KindHello {
		t.Fatalf("kind = %d", decoded.Kind)
	}
	got, ok := decoded.Body.(Hello)
	if !ok {
		t.Fatalf("body type = %T", decoded.Body)
	}
	if !reflect.DeepEqual(got, h) {
		t.Fatalf("decoded Hello = %#v, want %#v", got, h)
	}
	if !bytes.Equal(decoded.BodyBytes(), body) {
		t.Fatal("BodyBytes differs from the encoded body")
	}
	// Mutating the returned copy must not change the message's stored bytes.
	bb := decoded.BodyBytes()
	bb[0] = 0
	if !bytes.Equal(decoded.BodyBytes(), body) {
		t.Fatal("BodyBytes returned an alias")
	}
}

func TestHelloAckGoldenVectors(t *testing.T) {
	a := testHelloAck()
	body, err := EncodeBody(KindHelloAck, a)
	if err != nil {
		t.Fatal(err)
	}
	const wantBody = "a80150303132333435363738393a3b3c3d3e3f020103181b045820404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f051b0000019b2dcd7c0006f40750505152535455565758595a5b5c5d5e5f08f6"
	if hex.EncodeToString(body) != wantBody {
		t.Fatalf("HelloAck body = %x\nwant %s", body, wantBody)
	}
	msg, err := EncodeMessage(KindHelloAck, a)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := DecodeMessage(msg)
	if err != nil {
		t.Fatal(err)
	}
	got, ok := decoded.Body.(HelloAck)
	if !ok || !reflect.DeepEqual(got, a) {
		t.Fatalf("decoded HelloAck = %#v (%T), want %#v", decoded.Body, decoded.Body, a)
	}
}

func TestHelloIdentityKeyFields(t *testing.T) {
	h := testHello()
	h.IDPub = seq(0x90, 32)
	msg, err := EncodeMessage(KindHello, h)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := DecodeMessage(msg)
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := decoded.Body.(Hello); !ok || !bytes.Equal(got.IDPub, h.IDPub) {
		t.Fatalf("Hello id_pub round trip = %#v (%T)", decoded.Body, decoded.Body)
	}
	// The optional key is added without changing the old field layout: a
	// known-member Hello without id_pub still encodes to the v0.11 vector.
	without, _ := EncodeBody(KindHello, testHello())
	const wantWithout = "a70150101112131415161718191a1b1c1d1e1f0201030104181b055820202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f06f607f6"
	if hex.EncodeToString(without) != wantWithout {
		t.Fatalf("Hello without id_pub changed = %x", without)
	}
	ack := testHelloAck()
	ack.NeedsPairing = true
	ack.IDPub = seq(0xa0, 32)
	ackMsg, err := EncodeMessage(KindHelloAck, ack)
	if err != nil {
		t.Fatal(err)
	}
	ad, err := DecodeMessage(ackMsg)
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := ad.Body.(HelloAck); !ok || !got.NeedsPairing || !bytes.Equal(got.IDPub, ack.IDPub) {
		t.Fatalf("HelloAck id_pub round trip = %#v (%T)", ad.Body, ad.Body)
	}
}

func TestOtherMessagesRoundTrip(t *testing.T) {
	retry := uint64(2500)
	tests := []struct {
		kind Kind
		body any
	}{
		{KindAuth, Auth{Sig: seq(0, 64), SigScheme: 0}},
		{KindAuthOk, AuthOk{Sig: seq(1, 64), SessionID: seq(2, 16), KeyEpoch: 7}},
		{KindError, Error{Code: protocol.ErrRevoked, Reason: "device was removed", RetryAfterMs: &retry}},
		{KindError, Error{Code: protocol.ErrBadSig, Reason: "bad signature"}},
	}
	for i, tc := range tests {
		msg, err := EncodeMessage(tc.kind, tc.body)
		if err != nil {
			t.Fatalf("case %d encode: %v", i, err)
		}
		decoded, err := DecodeMessage(msg)
		if err != nil {
			t.Fatalf("case %d decode: %v", i, err)
		}
		if decoded.Kind != tc.kind || !reflect.DeepEqual(decoded.Body, tc.body) {
			t.Fatalf("case %d decoded %#v, want %#v", i, decoded.Body, tc.body)
		}
	}
}

func TestTranscriptAndSessionKeyVectors(t *testing.T) {
	h, a := testHello(), testHelloAck()
	hb, err := EncodeBody(KindHello, h)
	if err != nil {
		t.Fatal(err)
	}
	ab, err := EncodeBody(KindHelloAck, a)
	if err != nil {
		t.Fatal(err)
	}
	tr, err := TranscriptHash(BindingQUIC, hb, ab, seq(0x60, 32))
	if err != nil {
		t.Fatal(err)
	}
	const wantTranscript = "84588d776c74438441874d7df623898d35f62cb1fe128c464891ca1bafd8e218"
	if got := hex.EncodeToString(tr[:]); got != wantTranscript {
		t.Fatalf("transcript = %s, want %s", got, wantTranscript)
	}
	c2s, s2c, err := ncrypto.DeriveSessionKeys(seq(0x70, 32), tr[:], h.Nonce, a.Nonce)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := hex.EncodeToString(c2s), "e4767eaf34462027258d2b50d04ee2f308227757290323a3dcdc4f7756d7f011"; got != want {
		t.Errorf("c2s = %s, want %s", got, want)
	}
	if got, want := hex.EncodeToString(s2c), "2b4cd1b3972e5a8a8ee83a92d61e732f344069eba15a2864e74bd8b3f3d7d58f"; got != want {
		t.Errorf("s2c = %s, want %s", got, want)
	}
}

func TestTranscriptSensitivity(t *testing.T) {
	h, a := testHello(), testHelloAck()
	hb, _ := EncodeBody(KindHello, h)
	ab, _ := EncodeBody(KindHelloAck, a)
	bind := seq(0x60, 32)
	base, err := TranscriptHash(BindingQUIC, hb, ab, bind)
	if err != nil {
		t.Fatal(err)
	}
	change := func(b []byte, at int) []byte {
		x := append([]byte(nil), b...)
		x[at] ^= 1
		return x
	}
	if tr, _ := TranscriptHash(BindingQUIC, change(hb, len(hb)-1), ab, bind); tr == base {
		t.Error("Hello change did not change transcript")
	}
	if tr, _ := TranscriptHash(BindingQUIC, hb, change(ab, 0), bind); tr == base {
		t.Error("HelloAck change did not change transcript")
	}
	if tr, _ := TranscriptHash(BindingQUIC, hb, ab, change(bind, 0)); tr == base {
		t.Error("binding data change did not change transcript")
	}
	if tr, err := TranscriptHash(BindingWSS, hb, ab, BindingDataWSS()); err != nil {
		t.Errorf("WSS zero binding data rejected: %v", err)
	} else if tr == base {
		t.Error("binding method is not in the transcript")
	}
	if _, err := TranscriptHash(BindingMethod(0), hb, ab, bind); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("bad method error = %v", err)
	}
	if _, err := TranscriptHash(BindingQUIC, hb, ab, bind[:31]); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("short binding data error = %v", err)
	}
	if _, err := TranscriptHash(BindingWSS, hb, ab, bind); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("non-zero WSS binding data error = %v", err)
	}
}

func TestValidatePairForBinding(t *testing.T) {
	h, a := testHello(), testHelloAck()
	if err := ValidatePairForBinding(BindingQUIC, h, a); err != nil {
		t.Fatalf("valid QUIC pair rejected: %v", err)
	}
	// WSS requires ephemeral public keys on both sides.
	if err := ValidatePairForBinding(BindingWSS, h, a); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("WSS without eph_pub error = %v", err)
	}
	hw, aw := h, a
	hw.EphPub = seq(0x80, 32)
	aw.EphPub = seq(0x90, 32)
	if err := ValidatePairForBinding(BindingWSS, hw, aw); err != nil {
		t.Fatalf("valid WSS pair rejected: %v", err)
	}
	if err := ValidatePairForBinding(BindingQUIC, hw, aw); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("QUIC with eph_pub error = %v", err)
	}
	// Version mismatch.
	badAck := a
	badAck.ChosenVersion = 2
	if err := ValidatePairForBinding(BindingQUIC, h, badAck); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("chosen version error = %v", err)
	}
	badHello := h
	badHello.MinVersion, badHello.MaxVersion = 2, 3
	if err := ValidatePairForBinding(BindingQUIC, badHello, a); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("no common version error = %v", err)
	}
	badHello = h
	badHello.MaxVersion = 0
	if err := ValidatePairForBinding(BindingQUIC, badHello, a); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("invalid Hello version range error = %v", err)
	}
	if err := ValidatePairForBinding(BindingMethod(9), h, a); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("unknown binding error = %v", err)
	}
}

func TestDecodeSkipsUnknownKeys(t *testing.T) {
	h := testHello()
	body, err := EncodeBody(KindHello, h)
	if err != nil {
		t.Fatal(err)
	}
	v, err := codec.Decode(body)
	if err != nil {
		t.Fatal(err)
	}
	m, _ := codec.AsMap(v)
	m[99] = "field from a future version"
	m[100] = []any{uint64(1), "two"}
	body2, err := codec.Encode(m)
	if err != nil {
		t.Fatal(err)
	}
	wrapped, err := codec.Encode(map[uint8]any{1: uint8(KindHello), 2: body2, 200: "unknown wrapper key"})
	if err != nil {
		t.Fatal(err)
	}
	msg, err := DecodeMessage(wrapped)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(msg.Body, h) {
		t.Fatalf("decoded with unknown keys = %#v", msg.Body)
	}
}

func TestHandshakeValidationAndTypeErrors(t *testing.T) {
	valid := testHello()
	bad := []Hello{
		func() Hello { x := valid; x.DeviceID = x.DeviceID[:15]; return x }(),
		func() Hello { x := valid; x.Nonce = x.Nonce[:31]; return x }(),
		func() Hello { x := valid; x.MinVersion = 0; return x }(),
		func() Hello { x := valid; x.MinVersion, x.MaxVersion = 2, 1; return x }(),
		func() Hello { x := valid; x.EphPub = make([]byte, 31); return x }(),
		func() Hello { x := valid; x.IDPub = make([]byte, 31); return x }(),
	}
	for i, h := range bad {
		if err := h.Validate(); !errors.Is(err, ErrBadHandshake) {
			t.Errorf("bad Hello %d Validate = %v", i, err)
		}
		if _, err := EncodeBody(KindHello, h); !errors.Is(err, ErrBadHandshake) {
			t.Errorf("bad Hello %d EncodeBody = %v", i, err)
		}
	}
	badAck := []HelloAck{
		func() HelloAck { x := testHelloAck(); x.DeviceID = nil; return x }(),
		func() HelloAck { x := testHelloAck(); x.Nonce = nil; return x }(),
		func() HelloAck { x := testHelloAck(); x.ChosenVersion = 0; return x }(),
		func() HelloAck { x := testHelloAck(); x.GroupID = make([]byte, 15); return x }(),
		func() HelloAck { x := testHelloAck(); x.EphPub = make([]byte, 33); return x }(),
		func() HelloAck { x := testHelloAck(); x.IDPub = make([]byte, 31); return x }(),
	}
	for i, a := range badAck {
		if err := a.Validate(); !errors.Is(err, ErrBadHandshake) {
			t.Errorf("bad HelloAck %d Validate = %v", i, err)
		}
	}
	if err := (Auth{Sig: make([]byte, 63)}).Validate(); !errors.Is(err, ErrBadHandshake) {
		t.Error("short Auth.sig accepted")
	}
	if err := (Auth{Sig: make([]byte, 64), SigScheme: 1}).Validate(); !errors.Is(err, ErrBadHandshake) {
		t.Error("unknown sig_scheme accepted")
	}
	if err := (AuthOk{Sig: make([]byte, 64), SessionID: make([]byte, 15)}).Validate(); !errors.Is(err, ErrBadHandshake) {
		t.Error("short AuthOk.session_id accepted")
	}
	if _, err := EncodeBody(KindHello, testHelloAck()); err == nil {
		t.Error("wrong body type accepted")
	}
	// A valid wrapper with a body of the wrong message shape must fail.
	ackBody, _ := EncodeBody(KindHelloAck, testHelloAck())
	wrongShape, _ := codec.Encode(map[uint8]any{1: uint8(KindHello), 2: ackBody})
	if _, err := DecodeMessage(wrongShape); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("wrong body shape error = %v, want ErrBadHandshake", err)
	}
	// Invalid UTF-8 is rejected by the codec before it can reach Reason.
	if _, err := DecodeMessage([]byte{0xff}); !errors.Is(err, ErrBadHandshake) {
		t.Errorf("garbage message error = %v", err)
	}
}

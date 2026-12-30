package envelope

import (
	"bytes"
	"crypto/ed25519"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

type fixture struct {
	priv    ed25519.PrivateKey
	pub     ed25519.PublicKey
	sender  []byte
	header  Header
	groupKey []byte
	nonce   []byte
	msg     map[uint8]any
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	priv := ed25519.NewKeyFromSeed(seq(0, 32))
	pub := priv.Public().(ed25519.PublicKey)
	sender, err := ids.DeviceID(pub)
	if err != nil {
		t.Fatal(err)
	}
	return fixture{
		priv:   priv,
		pub:    pub,
		sender: sender,
		header: Header{
			Version:    1,
			GroupID:     seq(0x10, 16),
			Epoch:      3,
			Sender:     sender,
			MsgID:      seq(0x20, 16),
			SentAtMs:   1766000000000,
			TTLMs:      604800000,
			Recipients: [][]byte{seq(0x30, 16)},
			BodyType:   protocol.MsgClipPut,
		},
		groupKey: seq(0x40, 32),
		nonce:   seq(0x50, 24),
		msg: map[uint8]any{
			1: "hello",
			2: uint64(42),
			3: []any{"a", uint64(1)},
		},
	}
}

func (f fixture) seal(t *testing.T) Envelope {
	t.Helper()
	env, err := Seal(f.header, f.groupKey, f.priv, f.msg, bytes.NewReader(f.nonce))
	if err != nil {
		t.Fatal(err)
	}
	return env
}

func TestSealOpenRoundTrip(t *testing.T) {
	f := newFixture(t)
	env := f.seal(t)
	if env.Version != 1 || env.Epoch != f.header.Epoch {
		t.Fatalf("sealed header not copied: %+v", env.Header)
	}
	if !bytes.Equal(env.Nonce, f.nonce) {
		t.Fatal("Seal did not use the supplied nonce bytes")
	}
	if len(env.Body) < crypto.TagSize {
		t.Fatal("sealed body is too short")
	}
	body, err := env.Open(f.groupKey, f.pub)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(body.Msg, f.msg) {
		t.Fatalf("msg = %#v, want %#v", body.Msg, f.msg)
	}
	wantMsg, _ := codec.Encode(f.msg)
	if !bytes.Equal(body.MsgBytes, wantMsg) {
		t.Fatal("MsgBytes is not canonical_cbor(msg)")
	}
	if len(body.Sig) != ed25519.SignatureSize {
		t.Fatalf("sig length = %d", len(body.Sig))
	}
	if !crypto.VerifyEd25519(f.pub, SignatureInput(mustHeader(t, f.header), f.nonce, wantMsg), body.Sig) {
		t.Fatal("signature does not verify over the documented input")
	}

	// Full envelope encode/decode round trip.
	wire, err := env.Encode()
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(wire)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(decoded, env) {
		t.Fatal("Decode(Encode(env)) changed the envelope")
	}
	again, err := decoded.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(again, wire) {
		t.Fatal("envelope re-encode is not byte-identical")
	}
	body2, err := decoded.Open(f.groupKey, f.pub)
	if err != nil || !reflect.DeepEqual(body2.Msg, f.msg) {
		t.Fatalf("decoded envelope open = %#v, %v", body2, err)
	}
}

func TestThreadIDRoundTripsOutsideAAD(t *testing.T) {
	f := newFixture(t)
	f.header.ThreadID = seq(0x60, 16)
	env := f.seal(t)
	wire, err := env.Encode()
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(wire)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(decoded.ThreadID, f.header.ThreadID) {
		t.Fatalf("thread_id = %x, want %x", decoded.ThreadID, f.header.ThreadID)
	}
	if _, err := decoded.Open(f.groupKey, f.pub); err != nil {
		t.Fatalf("envelope with thread id did not open: %v", err)
	}
	withoutThread := f.header
	withoutThread.ThreadID = nil
	aadWith, _ := f.header.Encode()
	aadWithout, _ := withoutThread.Encode()
	if !bytes.Equal(aadWith, aadWithout) {
		t.Fatal("thread_id must stay outside AAD so older peers keep decrypting")
	}
	bad := f.header
	bad.ThreadID = make([]byte, 15)
	if err := bad.Validate(); !errors.Is(err, ErrBadEnvelope) {
		t.Fatalf("short thread_id error = %v, want ErrBadEnvelope", err)
	}
}

func TestHeaderAADIsCanonicalAndBindsFields(t *testing.T) {
	f := newFixture(t)
	aad, err := f.header.Encode()
	if err != nil {
		t.Fatal(err)
	}
	v, err := codec.Decode(aad)
	if err != nil {
		t.Fatal(err)
	}
	m, _ := codec.AsMap(v)
	if len(m) != 9 {
		t.Fatalf("AAD has %d fields, want 9", len(m))
	}
	if _, ok := m[10]; ok {
		t.Fatal("AAD must not contain nonce")
	}
	if _, ok := m[11]; ok {
		t.Fatal("AAD must not contain body")
	}
	again, _ := codec.Encode(m)
	if !bytes.Equal(aad, again) {
		t.Fatal("header encoding is not canonical")
	}
}

func TestOpenRejectsTampering(t *testing.T) {
	f := newFixture(t)
	env := f.seal(t)

	mutations := []struct {
		name   string
		mutate func(*Envelope)
		want   error
	}{
		{"epoch", func(e *Envelope) { e.Epoch++ }, crypto.ErrDecrypt},
		{"ttl", func(e *Envelope) { e.TTLMs++ }, crypto.ErrDecrypt},
		{"msg id", func(e *Envelope) { e.MsgID = seq(0x21, 16) }, crypto.ErrDecrypt},
		{"body type", func(e *Envelope) { e.BodyType = protocol.MsgClipAck }, crypto.ErrDecrypt},
		{"recipients", func(e *Envelope) { e.Recipients = nil }, crypto.ErrDecrypt},
		{"group id", func(e *Envelope) { e.GroupID = seq(0x11, 16) }, crypto.ErrDecrypt},
		{"ciphertext", func(e *Envelope) { e.Body[0] ^= 1 }, crypto.ErrDecrypt},
		{"tag", func(e *Envelope) { e.Body[len(e.Body)-1] ^= 1 }, crypto.ErrDecrypt},
		{"nonce", func(e *Envelope) { e.Nonce[0] ^= 1 }, crypto.ErrDecrypt},
	}
	for _, tc := range mutations {
		t.Run(tc.name, func(t *testing.T) {
			x := env
			x.Recipients = env.Recipients
			x.Body = append([]byte(nil), env.Body...)
			x.Nonce = append([]byte(nil), env.Nonce...)
			tc.mutate(&x)
			if _, err := x.Open(f.groupKey, f.pub); !errors.Is(err, tc.want) {
				t.Fatalf("Open after %s mutation = %v, want %v", tc.name, err, tc.want)
			}
		})
	}
	if _, err := env.Open(seq(0x41, 32), f.pub); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("wrong group key error = %v, want crypto.ErrDecrypt", err)
	}
}

func TestOpenRejectsWrongSenderAndBadSignature(t *testing.T) {
	f := newFixture(t)
	env := f.seal(t)
	otherPriv := ed25519.NewKeyFromSeed(seq(0x70, 32))
	otherPub := otherPriv.Public().(ed25519.PublicKey)
	if _, err := env.Open(f.groupKey, otherPub); !errors.Is(err, ErrSenderMismatch) {
		t.Fatalf("Open with another pub = %v, want ErrSenderMismatch", err)
	}
	// Seal refuses to sign with a key that does not belong to header.sender.
	badHeader := f.header
	badHeader.Sender, _ = ids.DeviceID(otherPub)
	if _, err := Seal(badHeader, f.groupKey, f.priv, f.msg, bytes.NewReader(f.nonce)); !errors.Is(err, ErrSenderMismatch) {
		t.Fatalf("Seal with mismatched key = %v, want ErrSenderMismatch", err)
	}

	forge := func(sig []byte) Envelope {
		aad, err := f.header.Encode()
		if err != nil {
			t.Fatal(err)
		}
		msgCBOR, _ := codec.Encode(f.msg)
		wrapper, err := codec.Encode(map[uint8]any{1: sig, 2: f.msg})
		if err != nil {
			t.Fatal(err)
		}
		kEnv, err := crypto.DeriveEnvKey(f.groupKey)
		if err != nil {
			t.Fatal(err)
		}
		ct, err := crypto.Seal(kEnv, f.nonce, wrapper, aad)
		if err != nil {
			t.Fatal(err)
		}
		_ = msgCBOR
		return Envelope{Header: f.header, Nonce: f.nonce, Body: ct}
	}
	// Cryptographically valid signature, but by the wrong private key.
	aad, _ := f.header.Encode()
	msgCBOR, _ := codec.Encode(f.msg)
	wrongSig, _ := crypto.SignEd25519(otherPriv, SignatureInput(aad, f.nonce, msgCBOR))
	if _, err := forge(wrongSig).Open(f.groupKey, f.pub); !errors.Is(err, ErrBadSignature) {
		t.Errorf("forged signature error = %v, want ErrBadSignature", err)
	}
	// Structurally invalid signature lengths also fail verification cleanly.
	if _, err := forge(make([]byte, 63)).Open(f.groupKey, f.pub); !errors.Is(err, ErrBadSignature) {
		t.Errorf("short signature error = %v, want ErrBadSignature", err)
	}
	// Flipping a signed message byte without a matching signature must fail.
	origMsg := f.msg
	f.msg = map[uint8]any{1: "hello!"}
	if _, err := forge(wrongSig).Open(f.groupKey, f.pub); !errors.Is(err, ErrBadSignature) {
		t.Errorf("changed message error = %v, want ErrBadSignature", err)
	}
	f.msg = origMsg
}

func TestEnvelopeValidation(t *testing.T) {
	f := newFixture(t)
	env := f.seal(t)
	badHeader := []Header{
		func() Header { h := f.header; h.Version = 2; return h }(),
		func() Header { h := f.header; h.GroupID = nil; return h }(),
		func() Header { h := f.header; h.Sender = make([]byte, 15); return h }(),
		func() Header { h := f.header; h.MsgID = nil; return h }(),
		func() Header { h := f.header; h.BodyType = 0; return h }(),
		func() Header { h := f.header; h.Recipients = [][]byte{{1, 2, 3}}; return h }(),
	}
	for i, h := range badHeader {
		if err := h.Validate(); !errors.Is(err, ErrBadEnvelope) {
			t.Errorf("bad header %d Validate = %v", i, err)
		}
		if _, err := h.Encode(); !errors.Is(err, ErrBadEnvelope) {
			t.Errorf("bad header %d Encode = %v", i, err)
		}
	}
	badEnv := []Envelope{
		func() Envelope { e := env; e.Nonce = e.Nonce[:23]; return e }(),
		func() Envelope { e := env; e.Body = nil; return e }(),
		func() Envelope { e := env; e.Version = 0; return e }(),
	}
	for i, e := range badEnv {
		if err := e.Validate(); !errors.Is(err, ErrBadEnvelope) {
			t.Errorf("bad envelope %d Validate = %v", i, err)
		}
	}
	// Unknown message types are forward-compatible, not rejected.
	h := f.header
	h.BodyType = protocol.MessageType(0x7777)
	if err := h.Validate(); err != nil {
		t.Errorf("unknown body_type rejected: %v", err)
	}
	// Unknown top-level keys are skipped on decode.
	wire, _ := env.Encode()
	v, _ := codec.Decode(wire)
	m, _ := codec.AsMap(v)
	m[99] = "future field"
	fut, _ := codec.Encode(m)
	if _, err := Decode(fut); err != nil {
		t.Errorf("Decode with unknown field: %v", err)
	}
}

func mustHeader(t *testing.T, h Header) []byte {
	t.Helper()
	b, err := h.Encode()
	if err != nil {
		t.Fatal(err)
	}
	return b
}

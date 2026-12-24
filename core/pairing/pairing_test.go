package pairing

import (
	"bytes"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func testIdentities(t *testing.T) (c, s *identity.Identity) {
	t.Helper()
	var err error
	c, err = identity.Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	s, err = identity.Generate(bytes.NewReader(seq(64, 64)))
	if err != nil {
		t.Fatal(err)
	}
	return c, s
}

func TestPairMessagesRoundTrip(t *testing.T) {
	c, s := testIdentities(t)

	hello := PairHello{
		JoinToken: seq(0x40, 32),
		DeviceID:  c.DeviceID,
		IDPub:     c.Ed25519Public,
		XPub:      c.X25519Public,
		Nonce:     seq(0x20, 32),
	}
	helloBytes, err := EncodePairHello(hello)
	if err != nil {
		t.Fatal(err)
	}
	gotHello, err := DecodePairHello(helloBytes)
	if err != nil || !reflect.DeepEqual(gotHello, hello) {
		t.Fatalf("PairHello round trip = %#v, %v", gotHello, err)
	}

	accept := PairAccept{
		IDPub:   s.Ed25519Public,
		XPub:    s.X25519Public,
		Nonce:   seq(0x30, 32),
		Confirm: bytes.Repeat([]byte{0xab}, 64),
		WrapC:   bytes.Repeat([]byte{0xcd}, 56),
	}
	acceptBytes, err := EncodePairAccept(accept)
	if err != nil {
		t.Fatal(err)
	}
	gotAccept, err := DecodePairAccept(acceptBytes)
	if err != nil || !reflect.DeepEqual(gotAccept, accept) {
		t.Fatalf("PairAccept round trip = %#v, %v", gotAccept, err)
	}

	confirm := PairConfirm{Confirm: bytes.Repeat([]byte{0xef}, 64), Ack: true}
	confirmBytes, err := EncodePairConfirm(confirm)
	if err != nil {
		t.Fatal(err)
	}
	gotConfirm, err := DecodePairConfirm(confirmBytes)
	if err != nil || !reflect.DeepEqual(gotConfirm, confirm) {
		t.Fatalf("PairConfirm round trip = %#v, %v", gotConfirm, err)
	}
}

func TestPairMessageValidation(t *testing.T) {
	c, s := testIdentities(t)
	badHello := []PairHello{
		{JoinToken: make([]byte, 31), DeviceID: c.DeviceID, IDPub: c.Ed25519Public, XPub: c.X25519Public, Nonce: seq(1, 32)},
		{JoinToken: seq(1, 32), DeviceID: c.DeviceID, IDPub: c.Ed25519Public[:31], XPub: c.X25519Public, Nonce: seq(1, 32)},
		{JoinToken: seq(1, 32), DeviceID: c.DeviceID, IDPub: c.Ed25519Public, XPub: c.X25519Public[:31], Nonce: seq(1, 32)},
		{JoinToken: seq(1, 32), DeviceID: c.DeviceID, IDPub: c.Ed25519Public, XPub: c.X25519Public, Nonce: make([]byte, 31)},
		{JoinToken: seq(1, 32), DeviceID: s.DeviceID, IDPub: c.Ed25519Public, XPub: c.X25519Public, Nonce: seq(1, 32)},
	}
	for i, p := range badHello {
		if err := p.Validate(); !errors.Is(err, ErrBadPairing) {
			t.Errorf("bad PairHello %d Validate = %v", i, err)
		}
		if _, err := EncodePairHello(p); !errors.Is(err, ErrBadPairing) {
			t.Errorf("bad PairHello %d Encode = %v", i, err)
		}
	}
	validAccept := PairAccept{IDPub: s.Ed25519Public, XPub: s.X25519Public, Nonce: seq(1, 32), Confirm: make([]byte, 64), WrapC: []byte{1}}
	mutations := []func(*PairAccept){
		func(p *PairAccept) { p.IDPub = p.IDPub[:31] },
		func(p *PairAccept) { p.XPub = make([]byte, 31) },
		func(p *PairAccept) { p.Nonce = make([]byte, 31) },
		func(p *PairAccept) { p.Confirm = make([]byte, 63) },
		func(p *PairAccept) { p.WrapC = nil },
	}
	for i, f := range mutations {
		p := validAccept
		f(&p)
		if err := p.Validate(); !errors.Is(err, ErrBadPairing) {
			t.Errorf("bad PairAccept %d Validate = %v", i, err)
		}
	}
	if err := (PairConfirm{Confirm: make([]byte, 64), Ack: false}).Validate(); !errors.Is(err, ErrBadPairing) {
		t.Error("PairConfirm ack=false accepted")
	}
	if err := (PairConfirm{Confirm: make([]byte, 63), Ack: true}).Validate(); !errors.Is(err, ErrBadPairing) {
		t.Error("PairConfirm short confirm accepted")
	}
	if _, err := DecodePairHello([]byte{0xff}); !errors.Is(err, ErrBadPairing) {
		t.Error("garbage PairHello accepted")
	}
}

func testTranscriptInput(t *testing.T) TranscriptInput {
	t.Helper()
	c, s := testIdentities(t)
	tokenHash := JoinTokenHash(seq(0x40, 32))
	return TranscriptInput{
		GroupID:        seq(0x10, 16),
		CDeviceID:     c.DeviceID,
		CIDPub:        c.Ed25519Public,
		CXPub:         c.X25519Public,
		TDeviceID:     s.DeviceID,
		TIDPub:        s.Ed25519Public,
		TXPub:         s.X25519Public,
		NonceC:        seq(0x20, 32),
		NonceS:        seq(0x30, 32),
		JoinTokenHash: tokenHash[:],
	}
}

func TestTranscriptAndConfirm(t *testing.T) {
	in := testTranscriptInput(t)
	got, err := Transcript(in)
	if err != nil {
		t.Fatal(err)
	}
	want := "ceaca03ee68008c20c60dba203fd7e7dfb814fc6b1c21eb3d4ae5738184cabc7"
	if hexOf(got[:]) != want {
		t.Fatalf("transcript = %x, want %s", got, want)
	}
	if sas := SAS(got); sas != "889003" {
		t.Fatalf("SAS = %s, want 889003", sas)
	}
	c, s := testIdentities(t)
	sigC, err := Confirm(c.Ed25519Private, got)
	if err != nil {
		t.Fatal(err)
	}
	if !VerifyConfirm(c.Ed25519Public, got, sigC) {
		t.Fatal("C confirmation did not verify")
	}
	if VerifyConfirm(s.Ed25519Public, got, sigC) {
		t.Fatal("C confirmation verified under T's key")
	}
	sigT, _ := Confirm(s.Ed25519Private, got)
	if !VerifyConfirm(s.Ed25519Public, got, sigT) {
		t.Fatal("T confirmation did not verify")
	}
	if VerifyConfirm(c.Ed25519Public, got, append([]byte{0}, sigC[1:]...)) {
		t.Fatal("tampered confirmation verified")
	}

	// Changing any transcript component changes the transcript.
	mutations := []func(*TranscriptInput){
		func(x *TranscriptInput) { x.GroupID[0] ^= 1 },
		func(x *TranscriptInput) { x.CDeviceID[0] ^= 1 },
		func(x *TranscriptInput) { x.CIDPub[0] ^= 1 },
		func(x *TranscriptInput) { x.CXPub[0] ^= 1 },
		func(x *TranscriptInput) { x.TDeviceID[0] ^= 1 },
		func(x *TranscriptInput) { x.TIDPub[0] ^= 1 },
		func(x *TranscriptInput) { x.TXPub[0] ^= 1 },
		func(x *TranscriptInput) { x.NonceC[0] ^= 1 },
		func(x *TranscriptInput) { x.NonceS[0] ^= 1 },
		func(x *TranscriptInput) { x.JoinTokenHash[0] ^= 1 },
	}
	for i, mutate := range mutations {
		x := testTranscriptInput(t)
		mutate(&x)
		if tr, err := Transcript(x); err == nil && tr == got {
			t.Errorf("mutation %d did not change transcript", i)
		}
	}
}

func TestTranscriptRejectsBadInput(t *testing.T) {
	mutations := []func(*TranscriptInput){
		func(x *TranscriptInput) { x.GroupID = x.GroupID[:15] },
		func(x *TranscriptInput) { x.CDeviceID[0] ^= 1 },
		func(x *TranscriptInput) { x.TDeviceID[0] ^= 1 },
		func(x *TranscriptInput) { x.NonceC = x.NonceC[:31] },
		func(x *TranscriptInput) { x.NonceS = x.NonceS[:31] },
		func(x *TranscriptInput) { x.JoinTokenHash = x.JoinTokenHash[:31] },
		func(x *TranscriptInput) { x.CIDPub = x.CIDPub[:31] },
		func(x *TranscriptInput) { x.CXPub = x.CXPub[:31] },
		func(x *TranscriptInput) { x.TIDPub = x.TIDPub[:31] },
		func(x *TranscriptInput) { x.TXPub = x.TXPub[:31] },
	}
	for i, mutate := range mutations {
		x := testTranscriptInput(t)
		mutate(&x)
		if _, err := Transcript(x); !errors.Is(err, ErrBadPairing) {
			t.Errorf("bad transcript input %d error = %v", i, err)
		}
	}
	if JoinTokenHash(seq(0x40, 32)) == JoinTokenHash(seq(0x41, 32)) {
		t.Error("different tokens produced same hash")
	}
	token, err := NewJoinToken(bytes.NewReader(seq(9, 32)))
	if err != nil || !bytes.Equal(token, seq(9, 32)) {
		t.Fatalf("NewJoinToken = %x, %v", token, err)
	}
	if _, err := NewJoinToken(bytes.NewReader(make([]byte, 31))); err == nil {
		t.Error("short join token entropy must fail")
	}
}

func hexOf(b []byte) string {
	const digits = "0123456789abcdef"
	out := make([]byte, 0, len(b)*2)
	for _, v := range b {
		out = append(out, digits[v>>4], digits[v&0xf])
	}
	return string(out)
}

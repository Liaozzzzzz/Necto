package keygrant

import (
	"bytes"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/identity"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func testRecipient(t *testing.T) *identity.Identity {
	t.Helper()
	id, err := identity.Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func testEntries() []KeyEntry {
	return []KeyEntry{
		{Epoch: 2, Key: seq(0x40, 32)},
		{Epoch: 3, Key: seq(0x60, 32)},
	}
}

func TestAADLayout(t *testing.T) {
	got, err := AAD(seq(0x10, 16), 0x01020304, seq(0x20, 16), seq(0x30, 32))
	if err != nil {
		t.Fatal(err)
	}
	var want []byte
	want = append(want, seq(0x10, 16)...)
	want = append(want, 0x01, 0x02, 0x03, 0x04)
	want = append(want, seq(0x20, 16)...)
	want = append(want, seq(0x30, 32)...)
	if !bytes.Equal(got, want) || len(got) != AADLength {
		t.Fatalf("AAD = %x\nwant %x", got, want)
	}
	if _, err := AAD(make([]byte, 15), 0, make([]byte, 16), make([]byte, 32)); !errors.Is(err, ErrBadGrant) {
		t.Error("short group_id accepted")
	}
}

func TestKeyMaterialRoundTrip(t *testing.T) {
	entries := testEntries()
	b, err := EncodeKeyMaterial(entries)
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeKeyMaterial(b)
	if err != nil || !reflect.DeepEqual(got, entries) {
		t.Fatalf("DecodeKeyMaterial = %#v, %v", got, err)
	}
	if _, err := DecodeKeyMaterial([]byte{0xff}); !errors.Is(err, ErrBadGrant) {
		t.Error("garbage key material accepted")
	}
	if _, err := EncodeKeyMaterial(nil); !errors.Is(err, ErrBadGrant) {
		t.Error("empty key material accepted")
	}
	if _, err := EncodeKeyMaterial([]KeyEntry{{Epoch: 1, Key: make([]byte, 31)}}); !errors.Is(err, ErrBadGrant) {
		t.Error("short key accepted")
	}
	if _, err := EncodeKeyMaterial([]KeyEntry{{Epoch: 1, Key: seq(1, 32)}, {Epoch: 1, Key: seq(2, 32)}}); !errors.Is(err, ErrBadGrant) {
		t.Error("duplicate epoch accepted")
	}
}

func TestSealOpenRoundTrip(t *testing.T) {
	recipient := testRecipient(t)
	entries := testEntries()
	groupID := seq(0x10, 16)
	reader := bytes.NewReader(seq(0x80, 32+24))
	g, err := Seal(reader, groupID, recipient.DeviceID, recipient.X25519Public, 3, entries, 1766000000000)
	if err != nil {
		t.Fatal(err)
	}
	if err := g.Validate(); err != nil {
		t.Fatal(err)
	}
	if len(g.KEM) != 32 || len(g.Nonce) != 24 || len(g.CT) <= crypto.TagSize {
		t.Fatalf("sealed grant has bad field lengths: kem=%d nonce=%d ct=%d", len(g.KEM), len(g.Nonce), len(g.CT))
	}
	if !reflect.DeepEqual(g.KeyEpochs, []uint32{2, 3}) || g.Epoch != 3 {
		t.Fatalf("epochs = %v epoch=%d", g.KeyEpochs, g.Epoch)
	}
	wire, err := g.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := Decode(wire)
	if err != nil || !reflect.DeepEqual(got, g) {
		t.Fatalf("Decode(Encode(grant)) = %#v, %v", got, err)
	}
	back, err := got.Open(recipient.X25519Private)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(back, entries) {
		t.Fatalf("opened entries = %#v, want %#v", back, entries)
	}
	// A deterministic reader must reproduce the same grant.
	g2, err := Seal(bytes.NewReader(seq(0x80, 32+24)), groupID, recipient.DeviceID, recipient.X25519Public, 3, entries, 1766000000000)
	if err != nil || !reflect.DeepEqual(g2, g) {
		t.Fatal("Seal is not deterministic for a fixed reader")
	}
}

func TestOpenRejectsTamperingAndWrongRecipient(t *testing.T) {
	recipient := testRecipient(t)
	entries := testEntries()
	g, err := Seal(bytes.NewReader(seq(0x80, 32+24)), seq(0x10, 16), recipient.DeviceID, recipient.X25519Public, 3, entries, 1)
	if err != nil {
		t.Fatal(err)
	}
	other, err := identity.Generate(bytes.NewReader(seq(64, 64)))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.Open(other.X25519Private); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("wrong recipient error = %v, want ErrDecrypt", err)
	}
	clone := func() Grant {
		x := g
		x.GroupID = append([]byte(nil), g.GroupID...)
		x.GrantTo = append([]byte(nil), g.GrantTo...)
		x.KEM = append([]byte(nil), g.KEM...)
		x.Nonce = append([]byte(nil), g.Nonce...)
		x.CT = append([]byte(nil), g.CT...)
		x.KeyEpochs = append([]uint32(nil), g.KeyEpochs...)
		return x
	}
	mutations := []struct {
		name   string
		mutate func(*Grant)
	}{
		{"group id", func(x *Grant) { x.GroupID[0] ^= 1 }},
		{"grant_to", func(x *Grant) { x.GrantTo[0] ^= 1 }},
		{"kem", func(x *Grant) { x.KEM[0] ^= 1 }},
		{"nonce", func(x *Grant) { x.Nonce[0] ^= 1 }},
		{"ct", func(x *Grant) { x.CT[0] ^= 1 }},
		{"tag", func(x *Grant) { x.CT[len(x.CT)-1] ^= 1 }},
		{"epoch", func(x *Grant) { x.Epoch = 4; x.KeyEpochs = []uint32{2, 3, 4} }},
	}
	for _, tc := range mutations {
		x := clone()
		tc.mutate(&x)
		if _, err := x.Open(recipient.X25519Private); err == nil {
			t.Errorf("%s mutation was not rejected", tc.name)
		}
	}
}

func TestGrantValidation(t *testing.T) {
	recipient := testRecipient(t)
	g, err := Seal(bytes.NewReader(seq(0x80, 56)), seq(0x10, 16), recipient.DeviceID, recipient.X25519Public, 3, testEntries(), 1)
	if err != nil {
		t.Fatal(err)
	}
	bad := []Grant{
		func() Grant { x := g; x.GroupID = x.GroupID[:15]; return x }(),
		func() Grant { x := g; x.GrantTo = x.GrantTo[:15]; return x }(),
		func() Grant { x := g; x.KEM = x.KEM[:31]; return x }(),
		func() Grant { x := g; x.Nonce = x.Nonce[:23]; return x }(),
		func() Grant { x := g; x.CT = x.CT[:15]; return x }(),
		func() Grant { x := g; x.KeyEpochs = nil; return x }(),
		func() Grant { x := g; x.KeyEpochs = []uint32{2}; return x }(),
		func() Grant { x := g; x.KeyEpochs = []uint32{2, 2, 3}; return x }(),
	}
	for i, x := range bad {
		if err := x.Validate(); !errors.Is(err, ErrBadGrant) {
			t.Errorf("bad grant %d Validate = %v", i, err)
		}
	}
	// key_epochs mismatch is detected after decrypting the key material.
	x := g
	x.KeyEpochs = []uint32{2, 3, 4}
	if _, err := x.Open(recipient.X25519Private); !errors.Is(err, ErrBadGrant) {
		t.Errorf("key_epochs/material mismatch error = %v", err)
	}
	if _, err := Seal(bytes.NewReader(seq(0x80, 56)), seq(0x10, 16), recipient.DeviceID, recipient.X25519Public, 9, testEntries(), 1); !errors.Is(err, ErrBadGrant) {
		t.Error("Seal accepted a top-level epoch not in entries")
	}
	if _, err := Seal(nil, seq(0x10, 16), recipient.DeviceID, recipient.X25519Public, 3, testEntries(), 1); !errors.Is(err, ErrBadGrant) {
		t.Error("Seal accepted nil reader")
	}
}

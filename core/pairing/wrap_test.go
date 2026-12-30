package pairing

import (
	"bytes"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keygrant"
)

func testWrapEntries() []keygrant.KeyEntry {
	return []keygrant.KeyEntry{
		{Epoch: 2, Key: seq(0x90, 32)},
		{Epoch: 3, Key: seq(0x80, 32)},
	}
}

func TestWrapAADLayout(t *testing.T) {
	got, err := WrapAAD(seq(0x10, 16), 0x01020304, seq(0x20, 16), seq(0x30, 16))
	if err != nil {
		t.Fatal(err)
	}
	var want []byte
	want = append(want, seq(0x10, 16)...)
	want = append(want, 0x01, 0x02, 0x03, 0x04)
	want = append(want, seq(0x20, 16)...)
	want = append(want, seq(0x30, 16)...)
	if !bytes.Equal(got, want) || len(got) != WrapAADLength {
		t.Fatalf("WrapAAD = %x, want %x", got, want)
	}
	if _, err := WrapAAD(make([]byte, 15), 0, seq(1, 16), seq(2, 16)); !errors.Is(err, ErrBadPairing) {
		t.Error("short group_id accepted")
	}
}

func TestSealWrapOpenRoundTrip(t *testing.T) {
	c, s := testIdentities(t)
	entries := testWrapEntries()
	groupID := seq(0x10, 16)
	reader := bytes.NewReader(seq(0xa0, 24))
	w, err := SealWrap(reader, groupID, c.DeviceID, s.DeviceID, c.X25519Public, s.X25519Private, 3, entries, 1766000000000)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Validate(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(w.KeyEpochs, []uint32{2, 3}) || w.Epoch != 3 {
		t.Fatalf("epochs = %v, epoch=%d", w.KeyEpochs, w.Epoch)
	}
	wire, err := w.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodePairWrap(wire)
	if err != nil || !reflect.DeepEqual(got, w) {
		t.Fatalf("DecodePairWrap(Encode(w)) = %#v, %v", got, err)
	}
	back, err := got.Open(groupID, c.DeviceID, s.DeviceID, c.X25519Private, s.X25519Public)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(back, entries) {
		t.Fatalf("opened entries = %#v, want %#v", back, entries)
	}
	w2, err := SealWrap(bytes.NewReader(seq(0xa0, 24)), groupID, c.DeviceID, s.DeviceID, c.X25519Public, s.X25519Private, 3, entries, 1766000000000)
	if err != nil || !reflect.DeepEqual(w2, w) {
		t.Fatal("SealWrap is not deterministic for a fixed reader")
	}
}

func TestWrapOpenRejectsTamperingAndWrongKeys(t *testing.T) {
	c, s := testIdentities(t)
	other, err := identity.Generate(bytes.NewReader(seq(0x80, 64)))
	if err != nil {
		t.Fatal(err)
	}
	groupID := seq(0x10, 16)
	w, err := SealWrap(bytes.NewReader(seq(0xa0, 24)), groupID, c.DeviceID, s.DeviceID, c.X25519Public, s.X25519Private, 3, testWrapEntries(), 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Open(groupID, c.DeviceID, s.DeviceID, other.X25519Private, s.X25519Public); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("wrong C private key error = %v, want ErrDecrypt", err)
	}
	if _, err := w.Open(groupID, c.DeviceID, s.DeviceID, c.X25519Private, other.X25519Public); !errors.Is(err, crypto.ErrDecrypt) {
		t.Errorf("wrong T public key error = %v, want ErrDecrypt", err)
	}
	clone := func() PairWrap {
		x := w
		x.Nonce = append([]byte(nil), w.Nonce...)
		x.CT = append([]byte(nil), w.CT...)
		x.KeyEpochs = append([]uint32(nil), w.KeyEpochs...)
		return x
	}
	mutations := []struct {
		name   string
		mutate func(*PairWrap)
	}{
		{"nonce", func(x *PairWrap) { x.Nonce[0] ^= 1 }},
		{"ct", func(x *PairWrap) { x.CT[0] ^= 1 }},
		{"tag", func(x *PairWrap) { x.CT[len(x.CT)-1] ^= 1 }},
		{"epoch", func(x *PairWrap) { x.Epoch = 4; x.KeyEpochs = []uint32{2, 3, 4} }},
	}
	for _, tc := range mutations {
		x := clone()
		tc.mutate(&x)
		if _, err := x.Open(groupID, c.DeviceID, s.DeviceID, c.X25519Private, s.X25519Public); err == nil {
			t.Errorf("%s mutation was not rejected", tc.name)
		}
	}
	// Wrong device IDs are part of k_wrap/AAD.
	if _, err := w.Open(groupID, s.DeviceID, s.DeviceID, c.X25519Private, s.X25519Public); err == nil {
		t.Error("wrong C device_id accepted")
	}
	if _, err := w.Open(groupID, c.DeviceID, c.DeviceID, c.X25519Private, s.X25519Public); err == nil {
		t.Error("wrong T device_id accepted")
	}
}

func TestWrapValidation(t *testing.T) {
	c, s := testIdentities(t)
	w, err := SealWrap(bytes.NewReader(seq(0xa0, 24)), seq(0x10, 16), c.DeviceID, s.DeviceID, c.X25519Public, s.X25519Private, 3, testWrapEntries(), 1)
	if err != nil {
		t.Fatal(err)
	}
	bad := []PairWrap{
		func() PairWrap { x := w; x.Nonce = x.Nonce[:23]; return x }(),
		func() PairWrap { x := w; x.CT = x.CT[:15]; return x }(),
		func() PairWrap { x := w; x.KeyEpochs = nil; return x }(),
		func() PairWrap { x := w; x.KeyEpochs = []uint32{2}; return x }(),
		func() PairWrap { x := w; x.KeyEpochs = []uint32{2, 2, 3}; return x }(),
	}
	for i, x := range bad {
		if err := x.Validate(); !errors.Is(err, ErrBadPairing) {
			t.Errorf("bad wrap %d Validate = %v", i, err)
		}
	}
	x := w
	x.KeyEpochs = []uint32{2, 3, 4}
	if _, err := x.Open(seq(0x10, 16), c.DeviceID, s.DeviceID, c.X25519Private, s.X25519Public); !errors.Is(err, ErrBadPairing) {
		t.Errorf("key_epochs/material mismatch error = %v", err)
	}
	if _, err := SealWrap(bytes.NewReader(seq(0xa0, 24)), seq(0x10, 16), c.DeviceID, s.DeviceID, c.X25519Public, s.X25519Private, 9, testWrapEntries(), 1); !errors.Is(err, ErrBadPairing) {
		t.Error("SealWrap accepted a top-level epoch not in entries")
	}
}

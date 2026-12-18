package identity

import (
	"bytes"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/crypto"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func TestGenerateGolden(t *testing.T) {
	id, err := Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	if err := id.Validate(); err != nil {
		t.Fatal(err)
	}
	if got, want := hexOf(id.DeviceID), "85d84f65a5283ea1394da10f357e8742"; got != want {
		t.Errorf("device_id = %s, want %s", got, want)
	}
	if got, want := hexOf(id.Ed25519Public), "03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8"; got != want {
		t.Errorf("Ed25519 pub = %s, want %s", got, want)
	}
	if got, want := hexOf(id.X25519Public), "358072d6365880d1aeea329adf9121383851ed21a28e3b75e965d0d2cd166254"; got != want {
		t.Errorf("X25519 pub = %s, want %s", got, want)
	}
	if got, want := hexOf(id.Fingerprint()), "98ba85304ac639f0"; got != want {
		t.Errorf("fingerprint = %s, want %s", got, want)
	}
	// Same reader bytes always produce the same identity.
	again, err := Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(again.DeviceID, id.DeviceID) ||
		!bytes.Equal(again.X25519Public, id.X25519Public) {
		t.Fatal("Generate is not deterministic for a fixed reader")
	}
}

func TestFromSecretsRoundTrip(t *testing.T) {
	id, err := Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	restored, err := FromSecrets(id.Ed25519Private.Seed(), id.X25519Private)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(restored.DeviceID, id.DeviceID) ||
		!bytes.Equal(restored.Ed25519Private, id.Ed25519Private) ||
		!bytes.Equal(restored.Ed25519Public, id.Ed25519Public) ||
		!bytes.Equal(restored.X25519Private, id.X25519Private) ||
		!bytes.Equal(restored.X25519Public, id.X25519Public) {
		t.Fatal("FromSecrets did not reconstruct the original identity")
	}
	restored.X25519Private[0] ^= 1
	if bytes.Equal(restored.X25519Private, id.X25519Private) {
		t.Fatal("FromSecrets aliased the input X25519 private key")
	}
	if _, err := FromSecrets(make([]byte, 31), id.X25519Private); !errors.Is(err, ErrBadIdentity) {
		t.Errorf("short Ed25519 seed error = %v", err)
	}
	if _, err := FromSecrets(id.Ed25519Private.Seed(), make([]byte, 31)); !errors.Is(err, ErrBadIdentity) {
		t.Errorf("short X25519 private key error = %v", err)
	}
}

func TestPublicValidateAndCopy(t *testing.T) {
	id, err := Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	pub := id.Public()
	if err := pub.Validate(); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(pub.DeviceID, id.DeviceID) || !bytes.Equal(pub.X25519Public, id.X25519Public) {
		t.Fatal("Public() did not copy the fields")
	}
	pub.X25519Public[0] ^= 1
	if bytes.Equal(pub.X25519Public, id.X25519Public) {
		t.Fatal("Public() returned an alias to the identity's slice")
	}
}

func TestSignAndSharedSecret(t *testing.T) {
	id, _ := Generate(bytes.NewReader(seq(0, 64)))
	other, err := Generate(bytes.NewReader(seq(64, 64)))
	if err != nil {
		t.Fatal(err)
	}
	msg := []byte("necto/1/test transcript")
	sig, err := id.Sign(msg)
	if err != nil {
		t.Fatal(err)
	}
	if !crypto.VerifyEd25519(id.Ed25519Public, msg, sig) {
		t.Fatal("identity signature does not verify")
	}
	if crypto.VerifyEd25519(other.Ed25519Public, msg, sig) {
		t.Fatal("identity signature verified under another key")
	}
	sharedA, err := id.SharedSecret(other.X25519Public)
	if err != nil {
		t.Fatal(err)
	}
	sharedB, err := other.SharedSecret(id.X25519Public)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(sharedA, sharedB) {
		t.Fatal("static-static X25519 shared secrets differ")
	}
	if _, err := id.SharedSecret(make([]byte, 31)); err == nil {
		t.Fatal("short peer X25519 key accepted")
	}
}

func TestValidateRejectsTampering(t *testing.T) {
	id, _ := Generate(bytes.NewReader(seq(0, 64)))
	mutate := func(fn func(*Identity)) error {
		x := *id
		x.DeviceID = append([]byte(nil), id.DeviceID...)
		x.Ed25519Private = append([]byte(nil), id.Ed25519Private...)
		x.Ed25519Public = append([]byte(nil), id.Ed25519Public...)
		x.X25519Private = append([]byte(nil), id.X25519Private...)
		x.X25519Public = append([]byte(nil), id.X25519Public...)
		fn(&x)
		return x.Validate()
	}
	cases := []struct {
		name string
		fn   func(*Identity)
	}{
		{"device id", func(i *Identity) { i.DeviceID[0] ^= 1 }},
		{"ed public", func(i *Identity) { i.Ed25519Public[0] ^= 1 }},
		{"ed private", func(i *Identity) { i.Ed25519Private[0] ^= 1 }},
		{"x private", func(i *Identity) { i.X25519Private[1] ^= 1 }},
		{"x public", func(i *Identity) { i.X25519Public[0] ^= 1 }},
		{"short x private", func(i *Identity) { i.X25519Private = i.X25519Private[:31] }},
		{"short device id", func(i *Identity) { i.DeviceID = i.DeviceID[:15] }},
	}
	for _, tc := range cases {
		if err := mutate(tc.fn); !errors.Is(err, ErrBadIdentity) {
			t.Errorf("%s tamper Validate = %v, want ErrBadIdentity", tc.name, err)
		}
	}
	var nilID *Identity
	if err := nilID.Validate(); !errors.Is(err, ErrBadIdentity) {
		t.Error("nil identity Validate should fail")
	}
	badPub := id.Public()
	badPub.X25519Public = make([]byte, 31)
	if err := badPub.Validate(); !errors.Is(err, ErrBadIdentity) {
		t.Error("bad PublicIdentity accepted")
	}
}

func TestGenerateShortReaderAndWipe(t *testing.T) {
	if _, err := Generate(bytes.NewReader(make([]byte, 63))); err == nil {
		t.Error("short entropy must fail")
	}
	if _, err := Generate(nil); err == nil {
		t.Error("nil reader must fail")
	}
	id, _ := Generate(bytes.NewReader(seq(0, 64)))
	id.Wipe()
	if !bytes.Equal(id.Ed25519Private, make([]byte, len(id.Ed25519Private))) {
		t.Error("Ed25519Private not zeroed")
	}
	if !bytes.Equal(id.X25519Private, make([]byte, 32)) {
		t.Error("X25519Private not zeroed")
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

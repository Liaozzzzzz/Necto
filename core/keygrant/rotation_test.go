package keygrant

import (
	"bytes"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
)

func TestNewGroupKey(t *testing.T) {
	key, err := NewGroupKey(bytes.NewReader(seq(0xaa, 32)))
	if err != nil || !bytes.Equal(key, seq(0xaa, 32)) {
		t.Fatalf("NewGroupKey = %x, %v", key, err)
	}
	if _, err := NewGroupKey(bytes.NewReader(make([]byte, 31))); err == nil {
		t.Error("short entropy accepted")
	}
	if _, err := NewGroupKey(nil); err == nil {
		t.Error("nil reader accepted")
	}
}

func TestSealForRecipients(t *testing.T) {
	id1, err := identity.Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	id2, err := identity.Generate(bytes.NewReader(seq(64, 64)))
	if err != nil {
		t.Fatal(err)
	}
	groupID := seq(0x10, 16)
	newKey := seq(0xaa, 32)
	recipients := []Recipient{
		{DeviceID: id1.DeviceID, XPub: id1.X25519Public},
		{DeviceID: id2.DeviceID, XPub: id2.X25519Public},
	}
	grants, err := SealForRecipients(bytes.NewReader(seq(0xc0, 2*56)), groupID, 5, newKey, recipients, 1766000000000)
	if err != nil {
		t.Fatal(err)
	}
	if len(grants) != 2 {
		t.Fatalf("got %d grants", len(grants))
	}
	for i, g := range grants {
		if err := g.Validate(); err != nil {
			t.Fatalf("grant %d invalid: %v", i, err)
		}
		if g.Epoch != 5 || g.KeyEpochs[0] != 5 || g.IssuedAtMs != 1766000000000 {
			t.Fatalf("grant %d fields: %+v", i, g)
		}
	}
	// Each recipient can unwrap the same new epoch key with its own X25519 key.
	for i, g := range grants {
		var xPriv []byte
		switch i {
		case 0:
			xPriv = id1.X25519Private
		case 1:
			xPriv = id2.X25519Private
		}
		entries, err := g.Open(xPriv)
		if err != nil {
			t.Fatalf("recipient %d open: %v", i, err)
		}
		if len(entries) != 1 || entries[0].Epoch != 5 || !bytes.Equal(entries[0].Key, newKey) {
			t.Fatalf("recipient %d entries = %#v", i, entries)
		}
	}
	if bytes.Equal(grants[0].KEM, grants[1].KEM) {
		t.Error("recipients got the same ephemeral KEM key")
	}
	if _, err := SealForRecipients(bytes.NewReader(seq(1, 200)), groupID, 5, newKey[:31], recipients, 1); !errors.Is(err, ErrBadGrant) {
		t.Error("short group key accepted")
	}
	dup := []Recipient{recipients[0], recipients[0]}
	if _, err := SealForRecipients(bytes.NewReader(seq(1, 200)), groupID, 5, newKey, dup, 1); !errors.Is(err, ErrBadGrant) {
		t.Error("duplicate recipient accepted")
	}
	bad := []Recipient{{DeviceID: id1.DeviceID[:15], XPub: id1.X25519Public}}
	if _, err := SealForRecipients(bytes.NewReader(seq(1, 200)), groupID, 5, newKey, bad, 1); !errors.Is(err, ErrBadGrant) {
		t.Error("bad recipient accepted")
	}
}

package keygrant

import (
	"bytes"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/crypto"
)

func testGrant(t *testing.T) Grant {
	t.Helper()
	recipient := testRecipient(t)
	g, err := Seal(bytes.NewReader(seq(0x80, 56)), seq(0x10, 16), recipient.DeviceID, recipient.X25519Public, 3, testEntries(), 1766000000000)
	if err != nil {
		t.Fatal(err)
	}
	return g
}

func TestGrantIDAndAck(t *testing.T) {
	g := testGrant(t)
	wire, err := g.Encode()
	if err != nil {
		t.Fatal(err)
	}
	id, err := g.ID()
	if err != nil {
		t.Fatal(err)
	}
	if len(id) != 16 {
		t.Fatalf("grant_id length = %d", len(id))
	}
	sum := crypto.Hash([]byte(GrantIDDomain), wire)
	if !bytes.Equal(id, sum[:16]) {
		t.Fatal("grant_id does not match BLAKE3(domain || canonical grant)[:16]")
	}
	id2, _ := g.ID()
	if !bytes.Equal(id, id2) {
		t.Fatal("grant_id is not deterministic")
	}
	ack, err := g.Ack()
	if err != nil {
		t.Fatal(err)
	}
	if ack.Epoch != 3 || !bytes.Equal(ack.GrantID, id) {
		t.Fatalf("Ack = %#v", ack)
	}
	b, err := ack.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeKeyAck(b)
	if err != nil || !reflect.DeepEqual(got, ack) {
		t.Fatalf("KeyAck round trip = %#v, %v", got, err)
	}
	// Changing the grant changes its identifier.
	changed := g
	changed.CT = append([]byte(nil), g.CT...)
	changed.CT[0] ^= 1
	changedID, _ := changed.ID()
	if bytes.Equal(changedID, id) {
		t.Fatal("grant_id did not change with the grant body")
	}
}

func TestKeyAckValidation(t *testing.T) {
	if _, err := (KeyAck{GrantID: make([]byte, 15)}).Encode(); !errors.Is(err, ErrBadGrant) {
		t.Error("short grant_id accepted")
	}
	if _, err := DecodeKeyAck([]byte{0xff}); !errors.Is(err, ErrBadGrant) {
		t.Error("garbage KeyAck accepted")
	}
	a := KeyAck{Epoch: 1, GrantID: seq(1, 16)}
	if err := a.Validate(); err != nil {
		t.Fatal(err)
	}
	if _, err := (KeyAck{Epoch: 0, GrantID: nil}).Encode(); !errors.Is(err, ErrBadGrant) {
		t.Error("nil grant_id accepted")
	}
}

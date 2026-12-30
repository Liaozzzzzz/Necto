package itemstate

import (
	"bytes"
	"errors"
	"testing"
)

func TestItemStateCanonicalRoundTrip(t *testing.T) {
	original := ItemState{
		OriginID:     bytes.Repeat([]byte{0x01}, 16),
		OriginDevice: bytes.Repeat([]byte{0x02}, 16),
		Op:           OpUnpin,
		Lamport:      42,
		Actor:        bytes.Repeat([]byte{0x03}, 16),
		ActionID:     bytes.Repeat([]byte{0x04}, 16),
	}
	body, err := original.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := Decode(body)
	if err != nil {
		t.Fatal(err)
	}
	again, err := got.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(again, body) {
		t.Fatalf("round-trip changed the canonical body: %x != %x", again, body)
	}
	if !bytes.Equal(got.OriginID, original.OriginID) ||
		!bytes.Equal(got.OriginDevice, original.OriginDevice) ||
		got.Op != original.Op || got.Lamport != original.Lamport ||
		!bytes.Equal(got.Actor, original.Actor) || !bytes.Equal(got.ActionID, original.ActionID) {
		t.Fatalf("decoded ItemState differs: %+v", got)
	}
}

func TestItemStateRejectsMalformedBody(t *testing.T) {
	bad, err := (ItemState{
		OriginID: bytes.Repeat([]byte{0x01}, 15), OriginDevice: bytes.Repeat([]byte{0x02}, 16),
		Op: OpPin, ActionID: bytes.Repeat([]byte{0x03}, 16),
	}).Encode()
	if !errors.Is(err, ErrBadItemState) || bad != nil {
		t.Fatalf("bad origin_id accepted: %v, %x", err, bad)
	}
	if _, err := Decode([]byte{0xff}); !errors.Is(err, ErrBadItemState) {
		t.Fatalf("malformed CBOR error = %v, want ErrBadItemState", err)
	}
}

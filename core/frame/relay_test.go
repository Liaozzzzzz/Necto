package frame

import (
	"bytes"
	"strings"
	"testing"
)

func TestRelayOpenRoundTrip(t *testing.T) {
	in := RelayOpen{TargetDevice: bytes.Repeat([]byte{0x5a}, 16), StreamID: 42}
	body, err := in.Encode()
	if err != nil {
		t.Fatal(err)
	}
	out, err := DecodeRelayOpen(body)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out.TargetDevice, in.TargetDevice) || out.StreamID != in.StreamID {
		t.Fatalf("RelayOpen round trip = %+v", out)
	}
	if _, err := (RelayOpen{TargetDevice: make([]byte, 15), StreamID: 1}).Encode(); err == nil {
		t.Fatal("bad target length accepted")
	}
}

func TestRelayOpenedRoundTrip(t *testing.T) {
	reason := "no such peer"
	for _, in := range []RelayOpened{{StreamID: 7, OK: true}, {StreamID: 8, OK: false, Reason: &reason}} {
		body, err := in.Encode()
		if err != nil {
			t.Fatal(err)
		}
		out, err := DecodeRelayOpened(body)
		if err != nil {
			t.Fatal(err)
		}
		if out.StreamID != in.StreamID || out.OK != in.OK || (out.Reason == nil) != (in.Reason == nil) {
			t.Fatalf("RelayOpened round trip = %+v", out)
		}
		if in.Reason != nil && !strings.EqualFold(*out.Reason, *in.Reason) {
			t.Fatalf("RelayOpened reason = %q, want %q", *out.Reason, *in.Reason)
		}
	}
	body, err := (RelayOpened{StreamID: 9, OK: false}).Encode()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := DecodeRelayOpened(body); err == nil {
		t.Fatal("rejected RelayOpened without reason accepted")
	}
}

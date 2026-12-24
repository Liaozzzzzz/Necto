package discovery

import (
	"bytes"
	"context"
	"crypto/rand"
	"testing"
	"time"
)

// TestAdvertiseAndResolve exercises the real multicast path. Some CI sandboxes
// cannot join multicast groups; in that case there is nothing useful to assert
// and the test is skipped rather than reporting a false regression.
func TestAdvertiseAndResolve(t *testing.T) {
	id := make([]byte, 16)
	if _, err := rand.Read(id); err != nil {
		t.Fatal(err)
	}
	fp := bytes.Repeat([]byte{0x5a}, 8)
	advertised, err := Advertise(AdvertiseOptions{Port: 45679, DeviceID: id, Fingerprint: fp, Name: "Necto Test"})
	if err != nil {
		t.Skipf("mDNS multicast unavailable in this environment: %v", err)
	}
	defer advertised.Shutdown()
	time.Sleep(250 * time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	entry, err := Resolve(ctx, bytesToHex(id), 4*time.Second)
	if err != nil {
		t.Fatalf("Resolve own advertisement: %v", err)
	}
	if entry.Port != 45679 || entry.DeviceID != bytesToHex(id) || entry.Address == "" || entry.Name != "Necto Test" {
		t.Fatalf("resolved entry = %+v", entry)
	}
}

func bytesToHex(b []byte) string {
	const hex = "0123456789abcdef"
	out := make([]byte, len(b)*2)
	for i, v := range b {
		out[i*2] = hex[v>>4]
		out[i*2+1] = hex[v&0x0f]
	}
	return string(out)
}

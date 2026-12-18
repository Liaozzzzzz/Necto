package discovery

import (
	"net"
	"strings"
	"testing"

	"github.com/grandcat/zeroconf"
)

func TestParseTXTValidatesVersionAndHexHints(t *testing.T) {
	id := strings.Repeat("ab", 16)
	got, err := ParseTXT([]string{"id=" + id, "v=1", "fp=0123456789abcdef", "future=ok"})
	if err != nil || got["id"] != id || got["fp"] != "0123456789abcdef" || got["future"] != "ok" {
		t.Fatalf("ParseTXT = %+v, %v", got, err)
	}
	for _, txt := range [][]string{
		{"id=" + id, "v=2"},
		{"id=short", "v=1"},
		{"id=" + id, "v=1", "fp=short"},
		{"id=" + id, "v=1", "id=" + id},
	} {
		if _, err := ParseTXT(txt); err == nil {
			t.Fatalf("bad TXT accepted: %v", txt)
		}
	}
}

func TestDescriptorFromEntryPicksIPv4AndPort(t *testing.T) {
	id := strings.Repeat("cd", 16)
	entry := &zeroconf.ServiceEntry{
		ServiceRecord: *zeroconf.NewServiceRecord("necto-test", Service, Domain),
		HostName:      "nas.local.",
		Port:          4433,
		Text:          []string{"id=" + id, "v=1", "fp=" + strings.Repeat("12", 8)},
		AddrIPv4:      []net.IP{net.ParseIP("192.168.1.10")},
		AddrIPv6:      []net.IP{net.ParseIP("fd00::10")},
	}
	desc, err := DescriptorFromEntry(entry)
	if err != nil {
		t.Fatal(err)
	}
	if desc.Address != "192.168.1.10:4433" || desc.Port != 4433 || desc.DeviceID != id ||
		desc.Host != "nas.local" || desc.Fingerprint != strings.Repeat("12", 8) {
		t.Fatalf("descriptor = %+v", desc)
	}
	entry.AddrIPv4 = nil
	desc, err = DescriptorFromEntry(entry)
	if err != nil || desc.Address != "[fd00::10]:4433" {
		t.Fatalf("IPv6 fallback = %+v, %v", desc, err)
	}
}

func TestAdvertiseRejectsInvalidArguments(t *testing.T) {
	if _, err := Advertise(AdvertiseOptions{Port: 0, DeviceID: make([]byte, 16), Fingerprint: make([]byte, 8)}); err == nil {
		t.Fatal("port 0 accepted")
	}
	if _, err := Advertise(AdvertiseOptions{Port: 4433, DeviceID: make([]byte, 15), Fingerprint: make([]byte, 8)}); err == nil {
		t.Fatal("short device id accepted")
	}
}

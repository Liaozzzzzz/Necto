package discovery

import (
	"net"
	"strings"
	"testing"

	"github.com/grandcat/zeroconf"
)

func TestParseTXTValidatesVersionAndHexHints(t *testing.T) {
	id := strings.Repeat("ab", 16)
	got, err := ParseTXT([]string{"id=" + id, "v=1", "fp=0123456789abcdef", "name=书房电脑", "future=ok"})
	if err != nil || got["id"] != id || got["fp"] != "0123456789abcdef" ||
		got["name"] != "书房电脑" || got["future"] != "ok" {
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
		Text:          []string{"id=" + id, "v=1", "fp=" + strings.Repeat("12", 8), "name=书房电脑"},
		AddrIPv4:      []net.IP{net.ParseIP("192.168.1.10")},
		AddrIPv6:      []net.IP{net.ParseIP("fd00::10")},
	}
	desc, err := DescriptorFromEntry(entry)
	if err != nil {
		t.Fatal(err)
	}
	if desc.Address != "192.168.1.10:4433" || desc.Port != 4433 || desc.DeviceID != id ||
		desc.Host != "nas.local" || desc.Fingerprint != strings.Repeat("12", 8) ||
		desc.Name != "书房电脑" {
		t.Fatalf("descriptor = %+v", desc)
	}
	if entry := desc.Entity(); entry.Name != "书房电脑" {
		t.Fatalf("entry name = %q", entry.Name)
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

func TestAdvertiseNameSanitizesDisplayName(t *testing.T) {
	if got := advertiseName("  书房\n电脑\t "); got != "书房 电脑" {
		t.Fatalf("advertiseName = %q", got)
	}
	if got := advertiseName(" \n\t "); got != "" {
		t.Fatalf("blank advertiseName = %q", got)
	}
	if got := []rune(advertiseName(strings.Repeat("名", 100))); len(got) != 60 {
		t.Fatalf("long advertiseName = %d runes", len(got))
	}
}

func TestAdvertisedAddressHintsFilterAndDedupeIPv4(t *testing.T) {
	opts := AdvertiseOptions{Addresses: []net.IP{
		net.ParseIP("192.168.31.180"),
		net.ParseIP("10.33.33.1"),
		net.ParseIP("192.168.31.180"),
		net.ParseIP("fe80::1"),
		net.ParseIP("127.0.0.1"),
		net.ParseIP("169.254.1.2"),
	}}
	got := advertisedAddressHints(opts)
	want := []string{"192.168.31.180", "10.33.33.1"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("address hints = %v, want %v", got, want)
	}
	if hints := advertisedAddressHints(AdvertiseOptions{}); len(hints) != 0 {
		t.Fatalf("empty options produced hints %v", hints)
	}
}

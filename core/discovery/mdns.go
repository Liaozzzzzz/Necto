// Package discovery implements LAN discovery for necto/1 using DNS-SD/mDNS.
// This is the P0 zero-config path that lets a desktop find a NAS QUIC endpoint
// (and eventually another desktop) without editing necto.toml.
package discovery

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/grandcat/zeroconf"
)

const (
	// Service is the DNS-SD service type registered by Necto nodes.
	Service = "_necto._udp"
	// Domain is the mDNS local domain.
	Domain = "local."
)

// Descriptor is one validated mDNS result. DeviceID and Fingerprint are
// lowercase hex from TXT; they are only hints, never trust anchors.
type Descriptor struct {
	Instance    string
	Host        string
	Address     string
	Port        int
	DeviceID    string
	Fingerprint string
	Version     string
	// Name is the device's self-declared display name. Like the other mDNS
	// fields it is only a hint: callers must not treat it as a trust anchor.
	Name string
	TXT  map[string]string
}

// Entry is the discoverable QUIC endpoint of one node.
type Entry struct {
	Instance    string
	Host        string
	Address     string
	Port        int
	DeviceID    string
	Fingerprint string
	Version     string
	// Name is the device's self-declared display name, if it advertised one.
	Name string
}

// AdvertiseOptions describes the local Necto QUIC listener.
type AdvertiseOptions struct {
	Port        int
	DeviceID    []byte
	Fingerprint []byte
	// Name is an optional human-readable device name shown to nearby devices
	// that have not paired yet. It is a mDNS hint only, never a credential.
	Name string
	// Interfaces nil advertises on every multicast-capable interface.
	Interfaces []net.Interface
}

// Advertise registers _necto._udp with TXT id/v/fp and an optional display
// name. The caller must call Shutdown on the returned server when the process
// exits.
func Advertise(opts AdvertiseOptions) (*zeroconf.Server, error) {
	if opts.Port <= 0 || opts.Port > 65535 {
		return nil, fmt.Errorf("discovery: invalid port %d", opts.Port)
	}
	if len(opts.DeviceID) != 16 {
		return nil, fmt.Errorf("discovery: device_id must be 16 bytes")
	}
	if len(opts.Fingerprint) != 8 {
		return nil, fmt.Errorf("discovery: fingerprint must be 8 bytes")
	}
	id := hex.EncodeToString(opts.DeviceID)
	instance := "necto-" + id[:12]
	txt := []string{
		"id=" + id,
		"v=1",
		"fp=" + hex.EncodeToString(opts.Fingerprint),
	}
	if name := advertiseName(opts.Name); name != "" {
		txt = append(txt, "name="+name)
	}
	server, err := zeroconf.Register(instance, Service, Domain, opts.Port, txt, opts.Interfaces)
	if err != nil {
		return nil, fmt.Errorf("discovery: register %s: %w", Service, err)
	}
	return server, nil
}

// advertiseName keeps the TXT record well below the 255-byte limit while
// preserving non-ASCII display names. Device names are untrusted input and
// must not be able to inject control characters into nearby UIs.
func advertiseName(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return ""
	}
	clean := make([]rune, 0, len(name))
	for _, r := range name {
		switch {
		case r == '\n' || r == '\r' || r == '\t':
			clean = append(clean, ' ')
		case r < 0x20 || r == 0x7f:
			continue
		default:
			clean = append(clean, r)
		}
	}
	const maxRunes = 60
	if len(clean) > maxRunes {
		clean = clean[:maxRunes]
	}
	return strings.TrimSpace(string(clean))
}

// ParseTXT converts TXT key=value pairs into a map and validates required
// discovery fields. Unknown keys are ignored for forward compatibility.
func ParseTXT(text []string) (map[string]string, error) {
	out := make(map[string]string, len(text))
	for _, raw := range text {
		key, value, ok := strings.Cut(raw, "=")
		if !ok || key == "" {
			continue
		}
		if _, exists := out[key]; exists {
			return nil, fmt.Errorf("discovery: duplicate TXT key %q", key)
		}
		out[key] = value
	}
	if out["v"] != "1" {
		return nil, fmt.Errorf("discovery: unsupported version %q", out["v"])
	}
	if len(out["id"]) != 32 {
		return nil, errors.New("discovery: id must be 32 hex chars")
	}
	if _, err := hex.DecodeString(out["id"]); err != nil {
		return nil, fmt.Errorf("discovery: invalid id: %w", err)
	}
	if out["fp"] != "" {
		if len(out["fp"]) != 16 {
			return nil, errors.New("discovery: fp must be 16 hex chars")
		}
		if _, err := hex.DecodeString(out["fp"]); err != nil {
			return nil, fmt.Errorf("discovery: invalid fp: %w", err)
		}
	}
	return out, nil
}

// DescriptorFromEntry parses one zeroconf result. Host/Address use the first
// usable IPv4 address, then IPv6, and finally the DNS hostname.
func DescriptorFromEntry(entry *zeroconf.ServiceEntry) (Descriptor, error) {
	var out Descriptor
	if entry == nil {
		return out, errors.New("discovery: nil service entry")
	}
	txt, err := ParseTXT(entry.Text)
	if err != nil {
		return out, err
	}
	if entry.Port <= 0 || entry.Port > 65535 {
		return out, fmt.Errorf("discovery: invalid service port %d", entry.Port)
	}
	host := strings.TrimSuffix(entry.HostName, ".")
	address := ""
	if len(entry.AddrIPv4) > 0 && entry.AddrIPv4[0] != nil {
		address = net.JoinHostPort(entry.AddrIPv4[0].String(), strconv.Itoa(entry.Port))
	} else if len(entry.AddrIPv6) > 0 && entry.AddrIPv6[0] != nil {
		address = net.JoinHostPort(entry.AddrIPv6[0].String(), strconv.Itoa(entry.Port))
	}
	if host == "" && address == "" {
		return out, errors.New("discovery: service entry has no address")
	}
	return Descriptor{
		Instance: entry.Instance, Host: host, Address: address, Port: entry.Port,
		DeviceID: txt["id"], Fingerprint: txt["fp"], Version: txt["v"], Name: txt["name"], TXT: txt,
	}, nil
}

// Entity resolves one result into the non-transient entry handed to callers.
func (d Descriptor) Entity() Entry {
	return Entry{
		Instance: d.Instance, Host: d.Host, Address: d.Address, Port: d.Port,
		DeviceID: d.DeviceID, Fingerprint: d.Fingerprint, Version: d.Version, Name: d.Name,
	}
}

// Browse invokes callback for every valid _necto._udp result until ctx ends.
// Discovered metadata is untrusted until the QUIC application handshake pins
// the expected device id. Returned errors only describe browse setup.
func Browse(ctx context.Context, callback func(Entry)) error {
	if callback == nil {
		return errors.New("discovery: nil callback")
	}
	// Browse both address families: IPv6-only networks and link-local peers
	// would otherwise never be discovered.
	resolver, err := zeroconf.NewResolver(zeroconf.SelectIPTraffic(zeroconf.IPv4AndIPv6))
	if err != nil {
		return fmt.Errorf("discovery: create resolver: %w", err)
	}
	entries := make(chan *zeroconf.ServiceEntry, 16)
	if err := resolver.Browse(ctx, Service, Domain, entries); err != nil {
		return fmt.Errorf("discovery: browse %s: %w", Service, err)
	}
	go func() {
		for entry := range entries {
			desc, err := DescriptorFromEntry(entry)
			if err != nil {
				continue
			}
			callback(desc.Entity())
		}
	}()
	return nil
}

// Resolve waits until a service entry with the expected device id appears or
// timeout expires. It is used before a direct connection attempt when neither
// hub.quic_url nor a configured endpoint is available.
func Resolve(ctx context.Context, deviceID string, timeout time.Duration) (Entry, error) {
	var out Entry
	if deviceID == "" {
		return out, errors.New("discovery: empty device id")
	}
	if timeout <= 0 {
		timeout = 2 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	found := make(chan Entry, 1)
	if err := Browse(ctx, func(entry Entry) {
		if strings.EqualFold(entry.DeviceID, deviceID) {
			select {
			case found <- entry:
			default:
			}
		}
	}); err != nil {
		return out, err
	}
	select {
	case entry := <-found:
		return entry, nil
	case <-ctx.Done():
		return out, fmt.Errorf("discovery: no _necto._udp entry for %s before timeout: %w", deviceID, ctx.Err())
	}
}

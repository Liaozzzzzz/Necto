package pairing

import (
	"crypto/subtle"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
)

// ErrBadURI means a necto://pair URI is malformed or missing a required
// parameter. Known parameters with duplicate values are rejected so two
// parsers cannot disagree about which token/device_id to use.
var ErrBadURI = errors.New("pairing: invalid pairing URI")

const (
	// DefaultWebPort is used when a URI omits the optional w= parameter.
	DefaultWebPort uint16 = 8080

	// LegacyLocalGroupURL is the reserved, non-dialable hub URL that older
	// mobile builds put on local-pair invitations. It never identifies a real
	// server: an invitation carrying it is a LAN-only local-group invite.
	LegacyLocalGroupURL = "ws://local-group.invalid:9/ws/v1"
)

var pairBase32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// URI is the parsed necto://pair QR payload. Host/WebPort/Fingerprint are
// optional. Token is the raw one-time join token; it must not be logged or
// persisted by the joining device either.
type URI struct {
	GroupID         []byte
	InviterDeviceID []byte
	Token           []byte
	ExpiresAtMs     int64
	Host            string // optional host:port (for example NAS QUIC address)
	WebPort         uint16 // 0 means omitted; use WebPortOrDefault
	QUICPort        uint16 // optional UDP port of the NAS QUIC binding
	Fingerprint     []byte // optional 8-byte visual fingerprint of the inviter id_pub
	// Optional hub coordinates copied from the inviter's own binding. A
	// candidate that pairs over the LAN (without reaching the NAS) can keep
	// them so it can dial the hub once it becomes reachable again. Older
	// invitations omit all of them; those still join through the hub.
	HubURL           string
	HubQUICURL       string
	HubDeviceID      []byte
	HubEd25519Public []byte
}

// IsLocalGroupInvite reports whether this invitation can only join a local
// pair over the LAN: either it carries no hub identity at all, or it is the
// reserved sentinel URL older mobile builds used for local groups. Both forms
// must never be routed through the server pairing path.
func (u URI) IsLocalGroupInvite() bool {
	if u.HubURL == LegacyLocalGroupURL {
		return true
	}
	return u.HubURL == "" && u.HubQUICURL == "" &&
		len(u.HubDeviceID) == 0 && len(u.HubEd25519Public) == 0
}

// URIOptions are the optional QR fields supplied by the inviter.
type URIOptions struct {
	Host        string
	WebPort     uint16
	QUICPort    uint16
	Fingerprint []byte
	// HubURL/HubQUICURL/HubDeviceID/HubEd25519Public describe the NAS the
	// inviter is registered with. Set all three identity fields to let a
	// LAN-paired candidate persist a usable hub binding (and later admit it).
	HubURL           string
	HubQUICURL       string
	HubDeviceID      []byte
	HubEd25519Public []byte
}

// URI makes the canonical pairing URI for this invitation and raw token. It
// checks that the token actually belongs to this invitation and that the
// invitation has not already been consumed. It does not check the clock; the
// caller should call Eligible separately when generating a fresh QR.
func (i *Invitation) URI(token []byte, opts URIOptions) (string, error) {
	if i == nil {
		return "", fmt.Errorf("%w: nil invitation", ErrBadPairing)
	}
	if len(token) != 32 {
		return "", fmt.Errorf("%w: join_token is %d bytes, want 32", ErrBadPairing, len(token))
	}
	i.mu.Lock()
	used := i.used
	tokenHash := i.tokenHash
	groupID := append([]byte(nil), i.groupID...)
	inviterID := append([]byte(nil), i.inviterID...)
	expiresAt := i.expiresAtMs
	i.mu.Unlock()
	if used {
		return "", ErrInvitationUsed
	}
	h := JoinTokenHash(token)
	if subtle.ConstantTimeCompare(h[:], tokenHash[:]) != 1 {
		return "", ErrBadToken
	}
	u := URI{
		GroupID: groupID, InviterDeviceID: inviterID, Token: append([]byte(nil), token...),
		ExpiresAtMs: expiresAt, Host: opts.Host, WebPort: opts.WebPort, QUICPort: opts.QUICPort,
		Fingerprint: append([]byte(nil), opts.Fingerprint...),
		HubURL:      opts.HubURL, HubQUICURL: opts.HubQUICURL,
		HubDeviceID:      append([]byte(nil), opts.HubDeviceID...),
		HubEd25519Public: append([]byte(nil), opts.HubEd25519Public...),
	}
	return u.Encode()
}

// WebPortOrDefault returns WebPort, or 8080 when the URI omitted w=.
func (u URI) WebPortOrDefault() uint16 {
	if u.WebPort == 0 {
		return DefaultWebPort
	}
	return u.WebPort
}

// Expired reports whether the invitation is no longer valid at now.
func (u URI) Expired(now time.Time) bool { return now.UnixMilli() >= u.ExpiresAtMs }

// Encode returns the necto://pair URI in canonical parameter order. Optional
// parameters are present only when set.
func (u URI) Encode() (string, error) {
	if err := u.Validate(); err != nil {
		return "", err
	}
	q := url.Values{}
	q.Set("v", "1")
	q.Set("knot", encodePairBase32(u.GroupID)) // wire/QR parameter name is frozen by the vectors
	q.Set("inv", encodePairBase32(u.InviterDeviceID))
	q.Set("t", base64.RawURLEncoding.EncodeToString(u.Token))
	q.Set("exp", strconv.FormatInt(u.ExpiresAtMs, 10))
	if u.Host != "" {
		q.Set("h", u.Host)
	}
	if u.WebPort != 0 {
		q.Set("w", strconv.FormatUint(uint64(u.WebPort), 10))
	}
	if u.QUICPort != 0 {
		q.Set("q", strconv.FormatUint(uint64(u.QUICPort), 10))
	}
	if len(u.Fingerprint) != 0 {
		q.Set("fp", hex.EncodeToString(u.Fingerprint))
	}
	if u.HubURL != "" {
		q.Set("hub", u.HubURL)
	}
	if u.HubQUICURL != "" {
		q.Set("hq", u.HubQUICURL)
	}
	if len(u.HubDeviceID) != 0 {
		q.Set("hd", encodePairBase32(u.HubDeviceID))
	}
	if len(u.HubEd25519Public) != 0 {
		q.Set("hp", base64.RawURLEncoding.EncodeToString(u.HubEd25519Public))
	}
	raw := url.URL{Scheme: "necto", Host: "pair", RawQuery: q.Encode()}
	return raw.String(), nil
}

// Validate checks required field lengths, optional ports/hosts and the
// fingerprint size.
func (u URI) Validate() error {
	if len(u.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("%w: group_id is %d bytes, want %d", ErrBadURI, len(u.GroupID), ids.GroupIDSize)
	}
	if len(u.InviterDeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: inviter device_id is %d bytes, want %d", ErrBadURI, len(u.InviterDeviceID), ids.DeviceIDSize)
	}
	if len(u.Token) != 32 {
		return fmt.Errorf("%w: join_token is %d bytes, want 32", ErrBadURI, len(u.Token))
	}
	if u.ExpiresAtMs <= 0 {
		return fmt.Errorf("%w: exp must be a positive Unix millisecond timestamp", ErrBadURI)
	}
	if u.Host != "" {
		if err := validateHostPort(u.Host); err != nil {
			return err
		}
	}
	if len(u.Fingerprint) != 0 && len(u.Fingerprint) != 8 {
		return fmt.Errorf("%w: fingerprint is %d bytes, want 8", ErrBadURI, len(u.Fingerprint))
	}
	hasHubIdentity := len(u.HubDeviceID) != 0 || len(u.HubEd25519Public) != 0
	if hasHubIdentity {
		if len(u.HubDeviceID) != ids.DeviceIDSize || len(u.HubEd25519Public) != 32 {
			return fmt.Errorf("%w: hub device_id/public key have the wrong length", ErrBadURI)
		}
		derived, err := ids.DeviceID(u.HubEd25519Public)
		if err != nil || string(derived) != string(u.HubDeviceID) {
			return fmt.Errorf("%w: hub device_id does not derive from its public key", ErrBadURI)
		}
	}
	if hasHubIdentity && u.HubURL == "" {
		return fmt.Errorf("%w: hub identity needs a hub URL", ErrBadURI)
	}
	if u.HubURL != "" {
		parsed, err := url.Parse(u.HubURL)
		if err != nil || (parsed.Scheme != "ws" && parsed.Scheme != "wss") || parsed.Host == "" {
			return fmt.Errorf("%w: hub must be a ws:// or wss:// URL", ErrBadURI)
		}
	}
	if u.HubQUICURL != "" {
		parsed, err := url.Parse(u.HubQUICURL)
		if err != nil || parsed.Scheme != "quic" || parsed.Host == "" {
			return fmt.Errorf("%w: hq must be a quic://host:port URL", ErrBadURI)
		}
		if _, _, err := net.SplitHostPort(parsed.Host); err != nil {
			return fmt.Errorf("%w: hq must include a port", ErrBadURI)
		}
	}
	return nil
}

// ParseURI parses a necto://pair URI. Unknown parameters are ignored (forward
// compatibility), but a duplicated known parameter, unknown version, missing
// required field or malformed value is rejected. WebPort is 0 when w= is
// absent; use WebPortOrDefault for the protocol default.
func ParseURI(raw string) (URI, error) {
	var out URI
	parsed, err := url.Parse(raw)
	if err != nil {
		return out, fmt.Errorf("%w: %v", ErrBadURI, err)
	}
	if parsed.Scheme != "necto" || !strings.EqualFold(parsed.Host, "pair") ||
		parsed.Opaque != "" || parsed.User != nil || parsed.Fragment != "" ||
		(parsed.Path != "" && parsed.Path != "/") {
		return out, fmt.Errorf("%w: expected necto://pair", ErrBadURI)
	}
	q, err := url.ParseQuery(parsed.RawQuery)
	if err != nil {
		return out, fmt.Errorf("%w: %v", ErrBadURI, err)
	}
	for _, key := range []string{"v", "knot", "inv", "t", "exp", "h", "w", "q", "fp", "hub", "hq", "hd", "hp"} {
		if len(q[key]) > 1 {
			return out, fmt.Errorf("%w: duplicate %s parameter", ErrBadURI, key)
		}
	}
	if q.Get("v") != "1" {
		return out, fmt.Errorf("%w: unsupported version %q", ErrBadURI, q.Get("v"))
	}
	required := []string{"knot", "inv", "t", "exp"}
	for _, key := range required {
		if q.Get(key) == "" {
			return out, fmt.Errorf("%w: missing %s parameter", ErrBadURI, key)
		}
	}
	out.GroupID, err = decodePairBase32(q.Get("knot"), ids.GroupIDSize)
	if err != nil {
		return out, fmt.Errorf("%w: group: %v", ErrBadURI, err)
	}
	out.InviterDeviceID, err = decodePairBase32(q.Get("inv"), ids.DeviceIDSize)
	if err != nil {
		return out, fmt.Errorf("%w: inv: %v", ErrBadURI, err)
	}
	out.Token, err = base64.RawURLEncoding.DecodeString(q.Get("t"))
	if err != nil || len(out.Token) != 32 || base64.RawURLEncoding.EncodeToString(out.Token) != q.Get("t") {
		return out, fmt.Errorf("%w: t is not a canonical 256-bit base64url token", ErrBadURI)
	}
	out.ExpiresAtMs, err = strconv.ParseInt(q.Get("exp"), 10, 64)
	if err != nil || out.ExpiresAtMs <= 0 {
		return out, fmt.Errorf("%w: exp is not a positive Unix millisecond timestamp", ErrBadURI)
	}
	if vals, ok := q["h"]; ok {
		host := vals[0]
		if host == "" {
			return out, fmt.Errorf("%w: h must not be empty", ErrBadURI)
		}
		if err := validateHostPort(host); err != nil {
			return out, err
		}
		out.Host = host
	}
	if vals, ok := q["w"]; ok {
		ws := vals[0]
		if ws == "" {
			return out, fmt.Errorf("%w: w must not be empty", ErrBadURI)
		}
		p, err := strconv.ParseUint(ws, 10, 16)
		if err != nil || p == 0 {
			return out, fmt.Errorf("%w: w is not a valid TCP port", ErrBadURI)
		}
		out.WebPort = uint16(p)
	}
	if vals, ok := q["q"]; ok {
		qs := vals[0]
		if qs == "" {
			return out, fmt.Errorf("%w: q must not be empty", ErrBadURI)
		}
		p, err := strconv.ParseUint(qs, 10, 16)
		if err != nil || p == 0 {
			return out, fmt.Errorf("%w: q is not a valid UDP port", ErrBadURI)
		}
		out.QUICPort = uint16(p)
	}
	if vals, ok := q["fp"]; ok {
		fp := vals[0]
		if fp == "" {
			return out, fmt.Errorf("%w: fp must not be empty", ErrBadURI)
		}
		out.Fingerprint, err = hex.DecodeString(fp)
		if err != nil || len(out.Fingerprint) != 8 {
			return out, fmt.Errorf("%w: fp must be 8 bytes of hex", ErrBadURI)
		}
	}
	if vals, ok := q["hub"]; ok {
		if vals[0] == "" {
			return out, fmt.Errorf("%w: hub must not be empty", ErrBadURI)
		}
		out.HubURL = vals[0]
	}
	if vals, ok := q["hq"]; ok {
		if vals[0] == "" {
			return out, fmt.Errorf("%w: hq must not be empty", ErrBadURI)
		}
		out.HubQUICURL = vals[0]
	}
	if vals, ok := q["hd"]; ok {
		if vals[0] == "" {
			return out, fmt.Errorf("%w: hd must not be empty", ErrBadURI)
		}
		out.HubDeviceID, err = decodePairBase32(vals[0], ids.DeviceIDSize)
		if err != nil {
			return out, fmt.Errorf("%w: hd: %v", ErrBadURI, err)
		}
	}
	if vals, ok := q["hp"]; ok {
		if vals[0] == "" {
			return out, fmt.Errorf("%w: hp must not be empty", ErrBadURI)
		}
		out.HubEd25519Public, err = base64.RawURLEncoding.DecodeString(vals[0])
		if err != nil || len(out.HubEd25519Public) != 32 {
			return out, fmt.Errorf("%w: hp must be a canonical 32-byte base64url key", ErrBadURI)
		}
		if base64.RawURLEncoding.EncodeToString(out.HubEd25519Public) != vals[0] {
			return out, fmt.Errorf("%w: hp must be canonical base64url", ErrBadURI)
		}
	}
	if err := out.Validate(); err != nil {
		return out, err
	}
	return out, nil
}

// NewClient builds the joining ClientConfig from this URI. It does not verify
// expiry; call Expired first if that matters to the caller.
func (u URI) NewClient(identity *identity.Identity, r io.Reader) (*Client, error) {
	return NewClient(ClientConfig{
		Identity: identity, GroupID: u.GroupID, InviterDeviceID: u.InviterDeviceID,
		JoinToken: u.Token, Rand: r,
	})
}

func encodePairBase32(b []byte) string {
	return strings.ToLower(pairBase32.EncodeToString(b))
}

func decodePairBase32(s string, want int) ([]byte, error) {
	b, err := pairBase32.DecodeString(strings.ToUpper(s))
	if err != nil {
		return nil, err
	}
	if len(b) != want {
		return nil, fmt.Errorf("decoded to %d bytes, want %d", len(b), want)
	}
	if encodePairBase32(b) != strings.ToLower(s) {
		return nil, errors.New("non-canonical base32")
	}
	return b, nil
}

func validateHostPort(s string) error {
	host, port, err := net.SplitHostPort(s)
	if err != nil || host == "" {
		return fmt.Errorf("%w: h must be host:port", ErrBadURI)
	}
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || n == 0 {
		return fmt.Errorf("%w: h has an invalid port", ErrBadURI)
	}
	if strings.TrimSpace(s) != s || strings.ContainsAny(host, "\r\n\t") {
		return fmt.Errorf("%w: h contains whitespace", ErrBadURI)
	}
	return nil
}

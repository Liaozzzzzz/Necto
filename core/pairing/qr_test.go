package pairing

import (
	"bytes"
	"errors"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestInvitationURIRoundTrip(t *testing.T) {
	f := newStateFixture(t)
	fp := f.inviter.Fingerprint()
	opts := URIOptions{Host: "nas.example:7443", WebPort: 8443, Fingerprint: fp}
	raw, err := f.invite.URI(f.token, opts)
	if err != nil {
		t.Fatal(err)
	}
	parsedURL, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	if parsedURL.Scheme != "necto" || parsedURL.Host != "pair" {
		t.Fatalf("URI prefix = %s://%s", parsedURL.Scheme, parsedURL.Host)
	}
	q := parsedURL.Query()
	if q.Get("v") != "1" || q.Get("h") != "nas.example:7443" || q.Get("w") != "8443" ||
		q.Get("fp") != strings.ToLower(strings.TrimSpace(hexOf(fp))) ||
		q.Get("exp") != "1766000300000" {
		t.Fatalf("URI query = %v", q)
	}
	got, err := ParseURI(raw)
	if err != nil {
		t.Fatal(err)
	}
	want := URI{
		GroupID: seq(0x10, 16), InviterDeviceID: f.inviter.DeviceID, Token: f.token,
		ExpiresAtMs: f.now.Add(5 * time.Minute).UnixMilli(), Host: "nas.example:7443",
		WebPort: 8443, Fingerprint: fp,
	}
	if !bytes.Equal(got.GroupID, want.GroupID) ||
		!bytes.Equal(got.InviterDeviceID, want.InviterDeviceID) ||
		!bytes.Equal(got.Token, want.Token) ||
		got.ExpiresAtMs != want.ExpiresAtMs || got.Host != want.Host ||
		got.WebPort != want.WebPort || !bytes.Equal(got.Fingerprint, want.Fingerprint) {
		t.Fatalf("ParseURI = %+v, want %+v", got, want)
	}
	if got.WebPortOrDefault() != 8443 {
		t.Fatalf("WebPortOrDefault = %d", got.WebPortOrDefault())
	}
	again, err := got.Encode()
	if err != nil || again != raw {
		t.Fatalf("re-encode = %q (%v), want %q", again, err, raw)
	}
	if got.Expired(f.now) || !got.Expired(f.now.Add(5*time.Minute)) {
		t.Fatal("URI expiry boundary is wrong")
	}

	// Optional fields are absent when not supplied; WebPort 0 means default.
	plain, err := f.invite.URI(f.token, URIOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(plain, "h=") || strings.Contains(plain, "w=") || strings.Contains(plain, "fp=") {
		t.Fatalf("optional fields present in %q", plain)
	}
	plainParsed, err := ParseURI(plain)
	if err != nil {
		t.Fatal(err)
	}
	if plainParsed.WebPort != 0 || plainParsed.WebPortOrDefault() != DefaultWebPort {
		t.Fatalf("omitted web port = %d, default = %d", plainParsed.WebPort, plainParsed.WebPortOrDefault())
	}
	if plainParsed.Host != "" || plainParsed.Fingerprint != nil {
		t.Fatalf("omitted optional fields = %+v", plainParsed)
	}

	// The parsed URI directly builds the joining client state.
	client, err := plainParsed.NewClient(f.client, bytes.NewReader(seq(0x70, 32)))
	if err != nil {
		t.Fatal(err)
	}
	body, err := DecodePairHello(client.Hello())
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(body.DeviceID, f.client.DeviceID) || !bytes.Equal(body.JoinToken, f.token) {
		t.Fatalf("URI client PairHello = %+v", body)
	}
}

func TestInvitationURIRejectsWrongOrUsedToken(t *testing.T) {
	f := newStateFixture(t)
	if _, err := f.invite.URI(seq(0x99, 32), URIOptions{}); !errors.Is(err, ErrBadToken) {
		t.Fatalf("wrong URI token error = %v", err)
	}
	if _, err := f.invite.URI(nil, URIOptions{}); !errors.Is(err, ErrBadPairing) {
		t.Fatalf("nil URI token error = %v", err)
	}
	if _, err := (*Invitation)(nil).URI(f.token, URIOptions{}); !errors.Is(err, ErrBadPairing) {
		t.Fatalf("nil invitation error = %v", err)
	}
	if _, err := f.server.HandleHello(f.joiner.Hello()); err != nil {
		t.Fatal(err)
	}
	if _, err := f.invite.URI(f.token, URIOptions{}); !errors.Is(err, ErrInvitationUsed) {
		t.Fatalf("used invitation URI error = %v", err)
	}
}

func TestParseURIRejectsMalformedInput(t *testing.T) {
	f := newStateFixture(t)
	base, err := f.invite.URI(f.token, URIOptions{Host: "nas.example:7443", WebPort: 8443})
	if err != nil {
		t.Fatal(err)
	}
	change := func(fn func(url.Values)) string {
		u, err := url.Parse(base)
		if err != nil {
			t.Fatal(err)
		}
		q := u.Query()
		fn(q)
		u.RawQuery = q.Encode()
		return u.String()
	}
	bad := []struct {
		name string
		raw  string
	}{
		{"scheme", strings.Replace(base, "necto://", "https://", 1)},
		{"host", strings.Replace(base, "necto://pair", "necto://other", 1)},
		{"path", strings.Replace(base, "necto://pair?", "necto://pair/x?", 1)},
		{"fragment", base + "#x"},
		{"version", change(func(q url.Values) { q.Set("v", "2") })},
		{"missing version", change(func(q url.Values) { q.Del("v") })},
		{"duplicate version", base + "&v=1"},
		{"duplicate group", base + "&knot=x"},
		{"missing group", change(func(q url.Values) { q.Del("knot") })},
		{"missing token", change(func(q url.Values) { q.Del("t") })},
		{"missing expiry", change(func(q url.Values) { q.Del("exp") })},
		{"bad group base32", change(func(q url.Values) { q.Set("knot", "!!!") })},
		{"short group", change(func(q url.Values) { q.Set("knot", "aa") })},
		{"bad token base64", change(func(q url.Values) { q.Set("t", "%%%") })},
		{"short token", change(func(q url.Values) { q.Set("t", "abcd") })},
		{"bad expiry", change(func(q url.Values) { q.Set("exp", "not-a-number") })},
		{"zero expiry", change(func(q url.Values) { q.Set("exp", "0") })},
		{"bad web port", change(func(q url.Values) { q.Set("w", "70000") })},
		{"zero web port", change(func(q url.Values) { q.Set("w", "0") })},
		{"host without port", change(func(q url.Values) { q.Set("h", "nas.example") })},
		{"host with empty name", change(func(q url.Values) { q.Set("h", ":7443") })},
		{"empty host parameter", change(func(q url.Values) { q.Set("h", "") })},
		{"empty web port parameter", change(func(q url.Values) { q.Set("w", "") })},
		{"empty fp parameter", base + "&fp="},
		{"short fp", change(func(q url.Values) { q.Set("fp", "0011") })},
		{"bad fp hex", change(func(q url.Values) { q.Set("fp", "zzzzzzzzzzzzzzzz") })},
	}
	for _, tc := range bad {
		if _, err := ParseURI(tc.raw); !errors.Is(err, ErrBadURI) {
			t.Errorf("%s: error = %v, want ErrBadURI", tc.name, err)
		}
	}

	// Unknown parameters are ignored for forward compatibility.
	withFuture, err := ParseURI(base + "&future=value&extra=2")
	if err != nil {
		t.Fatalf("unknown parameter rejected: %v", err)
	}
	if !bytes.Equal(withFuture.Token, f.token) {
		t.Fatal("unknown parameter changed token")
	}
	// Validate catches values that only callers can construct programmatically.
	valid := withFuture
	valid.Host = "not host"
	if err := valid.Validate(); !errors.Is(err, ErrBadURI) {
		t.Errorf("bad Host Validate = %v", err)
	}
	valid = withFuture
	valid.Fingerprint = make([]byte, 7)
	if err := valid.Validate(); !errors.Is(err, ErrBadURI) {
		t.Errorf("bad fingerprint Validate = %v", err)
	}
}

func TestInvitationURICarriesLANHubCoordinates(t *testing.T) {
	f := newStateFixture(t)
	hub := f.client
	raw, err := f.invite.URI(f.token, URIOptions{
		HubURL: "wss://nas.example/ws/v1", HubQUICURL: "quic://nas.example:4433",
		HubDeviceID: hub.DeviceID, HubEd25519Public: hub.Ed25519Public,
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := ParseURI(raw)
	if err != nil {
		t.Fatal(err)
	}
	if got.HubURL != "wss://nas.example/ws/v1" || got.HubQUICURL != "quic://nas.example:4433" ||
		!bytes.Equal(got.HubDeviceID, hub.DeviceID) || !bytes.Equal(got.HubEd25519Public, hub.Ed25519Public) {
		t.Fatalf("hub coordinates = %+v", got)
	}
	if again, err := got.Encode(); err != nil || again != raw {
		t.Fatalf("re-encode = %q (%v), want %q", again, err, raw)
	}
	bad := got
	bad.HubDeviceID = seq(0xff, 16)
	if err := bad.Validate(); !errors.Is(err, ErrBadURI) {
		t.Fatalf("mismatched hub id error = %v", err)
	}
}

func TestLocalGroupInviteClassification(t *testing.T) {
	f := newStateFixture(t)
	plain, err := f.invite.URI(f.token, URIOptions{})
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParseURI(plain)
	if err != nil {
		t.Fatal(err)
	}
	if !parsed.IsLocalGroupInvite() {
		t.Fatalf("no-hub invitation was not classified as local: %+v", parsed)
	}

	// Older mobile builds carried the reserved sentinel as if it were a hub.
	legacy, err := f.invite.URI(f.token, URIOptions{
		HubURL:      LegacyLocalGroupURL,
		HubDeviceID: f.inviter.DeviceID, HubEd25519Public: f.inviter.Ed25519Public,
	})
	if err != nil {
		t.Fatal(err)
	}
	legacyParsed, err := ParseURI(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if !legacyParsed.IsLocalGroupInvite() {
		t.Fatalf("sentinel invitation was not classified as local: %+v", legacyParsed)
	}

	realHub, err := f.invite.URI(f.token, URIOptions{
		HubURL:      "wss://nas.example/ws/v1",
		HubDeviceID: f.client.DeviceID, HubEd25519Public: f.client.Ed25519Public,
	})
	if err != nil {
		t.Fatal(err)
	}
	realParsed, err := ParseURI(realHub)
	if err != nil {
		t.Fatal(err)
	}
	if realParsed.IsLocalGroupInvite() {
		t.Fatalf("server invitation was classified as local: %+v", realParsed)
	}
}

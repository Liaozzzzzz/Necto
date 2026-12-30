package httpapi

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/liaozzzzzz/necto/core/auth"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/store"
)

type apiFixture struct {
	server *httptest.Server
	store  *store.Store
	auth   *auth.Service
	now    *int64
}

var testArgon = auth.Argon2Params{MemoryKiB: 1024, Time: 1, Threads: 1, SaltBytes: 16, KeyBytes: 32}

func newAPIFixture(t *testing.T, adminMode string, origins []string, authOpts ...auth.Option) *apiFixture {
	t.Helper()
	return newAPIFixtureWithOnline(t, adminMode, origins, nil, authOpts...)
}

func newAPIFixtureWithOnline(t *testing.T, adminMode string, origins []string, online func() map[string]bool, authOpts ...auth.Option) *apiFixture {
	t.Helper()
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	now := int64(1_700_000_000_000)
	opts := []auth.Option{
		auth.WithArgon2Params(testArgon),
		auth.WithClock(func() int64 { return now }),
	}
	opts = append(opts, authOpts...)
	svc, err := auth.New(st, opts...)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.AddAdmin(ctx, "admin", "testing password 123"); err != nil {
		t.Fatal(err)
	}
	var adminFS fs.FS
	if adminMode != "off" {
		adminFS = fstest.MapFS{
			"index.html":         {Data: []byte("<!doctype html><div id=root></div><script type=module src=/assets/app.js></script>")},
			"assets/app.js":      {Data: []byte("console.log('necto')")},
			"favicon.svg":        {Data: []byte("<svg xmlns='http://www.w3.org/2000/svg'></svg>")},
			"assets/missing.txt": {Data: []byte("not an app file")},
		}
	}
	h, err := NewHandler(Options{
		Store: st, Auth: svc, AdminMode: adminMode, AllowedOrigins: origins,
		QuotaBytes: 20 << 30, OnlineTTL: 30 * time.Second, StartedAtMs: now - 10_000,
		OnlineDevices: online,
		Version:       "test-version",
	}, adminFS)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(h)
	t.Cleanup(func() {
		server.Close()
		_ = st.Close()
	})
	return &apiFixture{server: server, store: st, auth: svc, now: &now}
}

func (f *apiFixture) login(t *testing.T, username, password string) (*http.Response, auth.LoginResult) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"username": username, "password": password})
	resp, err := http.Post(f.server.URL+"/api/auth/login", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	resp.Body = io.NopCloser(bytes.NewReader(raw))
	var result auth.LoginResult
	if resp.StatusCode == http.StatusOK {
		if err := json.Unmarshal(raw, &result); err != nil {
			t.Fatal(err)
		}
	}
	return resp, result
}

func (f *apiFixture) do(t *testing.T, method, path, token, origin string, body io.Reader) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, f.server.URL+path, body)
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func readBody(t *testing.T, resp *http.Response) []byte {
	t.Helper()
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func errorCode(t *testing.T, data []byte) string {
	t.Helper()
	var envelope errorEnvelope
	if err := json.Unmarshal(data, &envelope); err != nil {
		t.Fatalf("invalid error JSON %q: %v", data, err)
	}
	return envelope.Error.Code
}

func TestQueueDetailEndpoint(t *testing.T) {
	f := newAPIFixture(t, "embed", nil)
	resp, result := f.login(t, "admin", "testing password 123")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login = %d: %s", resp.StatusCode, readBody(t, resp))
	}
	resp.Body.Close()

	ctx := context.Background()
	memberID := func(v byte) []byte {
		id := make([]byte, 16)
		id[0], id[15] = v, 0xaa
		return id
	}
	memberKey := func(v byte) []byte {
		key := make([]byte, 32)
		for i := range key {
			key[i] = v + byte(i)
		}
		return key
	}
	group := memberID(1)
	sender := memberID(2)
	recipient := memberID(3)
	for i, id := range [][]byte{sender, recipient} {
		name := "Sender Laptop"
		if i == 1 {
			name = "Recipient Phone"
		}
		if err := f.store.CreateMember(ctx, store.Member{
			DeviceID: id, GroupID: group, Name: name, Platform: uint8(i + 1),
			IDPub: memberKey(byte(0x10 + i*0x10)), XPub: memberKey(byte(0x18 + i*0x10)),
			JoinedAtMs: *f.now,
		}); err != nil {
			t.Fatal(err)
		}
	}
	env := envelope.Envelope{
		Header: envelope.Header{
			Version: envelope.Version, GroupID: group, Epoch: 1, Sender: sender,
			MsgID: memberID(0x77), SentAtMs: *f.now, TTLMs: 60_000,
			BodyType: protocol.MsgClipPut,
		},
		Nonce: make([]byte, 24),
		Body:  bytes.Repeat([]byte{0x42}, 24),
	}
	enqueued, err := f.store.EnqueueEnvelope(ctx, env, *f.now, 0)
	if err != nil {
		t.Fatal(err)
	}

	resp = f.do(t, http.MethodGet, "/api/queue/"+strconv.FormatInt(enqueued.EnvelopeID, 10),
		result.Token, "", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("queue detail = %d: %s", resp.StatusCode, readBody(t, resp))
	}
	var detail store.QueueDetail
	if err := json.NewDecoder(resp.Body).Decode(&detail); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if detail.Envelope.EnvelopeID != enqueued.EnvelopeID ||
		detail.Envelope.SenderName != "Sender Laptop" ||
		len(detail.Recipients) != 1 || detail.Recipients[0].Name != "Recipient Phone" ||
		len(detail.Events) != 1 || detail.Events[0].Kind != "queued" {
		t.Fatalf("queue detail payload = %+v", detail)
	}

	resp = f.do(t, http.MethodGet, "/api/queue/not-a-number", result.Token, "", nil)
	if resp.StatusCode != http.StatusBadRequest || errorCode(t, readBody(t, resp)) != "invalid_request" {
		t.Fatalf("invalid queue detail id status = %d", resp.StatusCode)
	}
	resp = f.do(t, http.MethodGet, "/api/queue/999999", result.Token, "", nil)
	if resp.StatusCode != http.StatusNotFound || errorCode(t, readBody(t, resp)) != "not_found" {
		t.Fatalf("missing queue detail status = %d", resp.StatusCode)
	}
}

func TestLoginBearerNoCookieAndLogout(t *testing.T) {
	f := newAPIFixture(t, "embed", nil)

	resp := f.do(t, http.MethodGet, "/api/status", "", "", nil)
	if resp.StatusCode != http.StatusUnauthorized || len(resp.Header.Values("Set-Cookie")) != 0 {
		t.Fatalf("unauthenticated status = %d, cookies=%v", resp.StatusCode, resp.Header.Values("Set-Cookie"))
	}
	if code := errorCode(t, readBody(t, resp)); code != "unauthorized" {
		t.Fatalf("unauthenticated code = %q", code)
	}

	resp, _ = f.login(t, "admin", "wrong password 123")
	if resp.StatusCode != http.StatusUnauthorized || len(resp.Header.Values("Set-Cookie")) != 0 {
		t.Fatalf("bad login = %d, cookies=%v", resp.StatusCode, resp.Header.Values("Set-Cookie"))
	}
	if code := errorCode(t, readBody(t, resp)); code != "invalid_credentials" {
		t.Fatalf("bad login code = %q", code)
	}

	resp, result := f.login(t, "admin", "testing password 123")
	if resp.StatusCode != http.StatusOK || len(resp.Header.Values("Set-Cookie")) != 0 {
		t.Fatalf("good login = %d, cookies=%v", resp.StatusCode, resp.Header.Values("Set-Cookie"))
	}
	if len(result.Token) != 43 || result.Username != "admin" || result.ExpiresAtMs != *f.now+auth.DefaultSessionTTL.Milliseconds() {
		t.Fatalf("unexpected login result: %+v", result)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("login content type = %q", ct)
	}
	resp.Body.Close()

	// A cookie with the same secret must not be treated as authentication.
	req, _ := http.NewRequest(http.MethodGet, f.server.URL+"/api/status", nil)
	req.Header.Set("Cookie", "necto_admin_session="+result.Token)
	cookieResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if cookieResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("cookie-only status = %d", cookieResp.StatusCode)
	}
	cookieResp.Body.Close()

	resp = f.do(t, http.MethodGet, "/api/status", result.Token, "", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("bearer status = %d: %s", resp.StatusCode, readBody(t, resp))
	}
	if len(resp.Header.Values("Set-Cookie")) != 0 || resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected status headers: %v", resp.Header)
	}
	if resp.Header.Get("X-Session-Expires-At") == "" {
		t.Fatal("missing sliding session expiry header")
	}
	var status statusResponse
	if err := json.NewDecoder(resp.Body).Decode(&status); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if status.Version != "test-version" || status.NowMs != *f.now || status.UptimeMs != 10_000 ||
		status.Storage.QuotaBytes != 20<<30 || status.Devices.Total != 0 || status.Queue.Pending != 0 {
		t.Fatalf("unexpected status payload: %+v", status)
	}

	resp = f.do(t, http.MethodGet, "/api/devices", result.Token, "", nil)
	var devices struct {
		Devices    []store.Device `json:"devices"`
		SnapshotMs int64          `json:"snapshot_ms"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&devices); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 || devices.Devices == nil || devices.SnapshotMs != *f.now {
		t.Fatalf("unexpected devices response: %+v", devices)
	}

	resp = f.do(t, http.MethodGet, "/api/queue?limit=1", result.Token, "", nil)
	var queue store.QueuePage
	if err := json.NewDecoder(resp.Body).Decode(&queue); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 || queue.Items == nil {
		t.Fatalf("unexpected queue response: %+v", queue)
	}

	resp = f.do(t, http.MethodGet, "/api/audit?action=admin.login.ok", result.Token, "", nil)
	var audit store.AuditPage
	if err := json.NewDecoder(resp.Body).Decode(&audit); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 || len(audit.Items) != 1 || audit.Items[0].Action != "admin.login.ok" {
		t.Fatalf("unexpected audit response: %+v", audit)
	}

	resp = f.do(t, http.MethodPost, "/api/auth/logout", result.Token, "", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("logout = %d", resp.StatusCode)
	}
	resp.Body.Close()
	resp = f.do(t, http.MethodGet, "/api/status", result.Token, "", nil)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("status after logout = %d", resp.StatusCode)
	}
	resp.Body.Close()
}

func TestLoginRequestErrorsAndHTTPRateLimit(t *testing.T) {
	f := newAPIFixture(t, "embed", nil, auth.WithBackoff(3, 30*time.Second, 5*time.Minute))

	for _, body := range []string{
		`{"username":"admin"}`,
		`{"username":"admin","password":"x","extra":true}`,
		`not json`,
		`{"username":"admin","password":"x"} {"again":true}`,
	} {
		resp := f.do(t, http.MethodPost, "/api/auth/login", "", "", strings.NewReader(body))
		if resp.StatusCode != http.StatusBadRequest || errorCode(t, readBody(t, resp)) != "invalid_request" {
			t.Fatalf("malformed login %q -> %d", body, resp.StatusCode)
		}
	}

	// Unknown account and wrong password share one generic response.
	bodyA, _ := json.Marshal(map[string]string{"username": "nobody", "password": "wrong password 123"})
	respA := f.do(t, http.MethodPost, "/api/auth/login", "", "", bytes.NewReader(bodyA))
	dataA := readBody(t, respA)
	bodyB, _ := json.Marshal(map[string]string{"username": "admin", "password": "wrong password 456"})
	respB := f.do(t, http.MethodPost, "/api/auth/login", "", "", bytes.NewReader(bodyB))
	dataB := readBody(t, respB)
	if respA.StatusCode != 401 || respB.StatusCode != 401 || string(dataA) != string(dataB) {
		t.Fatalf("credential failures are distinguishable: %d %d %s %s", respA.StatusCode, respB.StatusCode, dataA, dataB)
	}

	for i := 0; i < 2; i++ {
		resp := f.do(t, http.MethodPost, "/api/auth/login", "", "", bytes.NewReader(bodyB))
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("failure %d status = %d", i, resp.StatusCode)
		}
		resp.Body.Close()
	}
	good, _ := json.Marshal(map[string]string{"username": "admin", "password": "testing password 123"})
	resp := f.do(t, http.MethodPost, "/api/auth/login", "", "", bytes.NewReader(good))
	data := readBody(t, resp)
	if resp.StatusCode != http.StatusTooManyRequests || errorCode(t, data) != "too_many_attempts" {
		t.Fatalf("rate limit response = %d %s", resp.StatusCode, data)
	}
	if resp.Header.Get("Retry-After") != "30" || len(resp.Header.Values("Set-Cookie")) != 0 {
		t.Fatalf("rate limit headers: %v", resp.Header)
	}
}

func TestCORSExactAllowlistAndPreflight(t *testing.T) {
	const allowed = "https://admin.example.com"
	f := newAPIFixture(t, "embed", []string{allowed})

	req, _ := http.NewRequest(http.MethodOptions, f.server.URL+"/api/status", nil)
	req.Header.Set("Origin", allowed)
	req.Header.Set("Access-Control-Request-Method", "GET")
	req.Header.Set("Access-Control-Request-Headers", "authorization, content-type")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent || resp.Header.Get("Access-Control-Allow-Origin") != allowed {
		t.Fatalf("allowed preflight status=%d headers=%v", resp.StatusCode, resp.Header)
	}
	if !strings.Contains(resp.Header.Get("Access-Control-Allow-Headers"), "Authorization") ||
		!strings.Contains(resp.Header.Get("Access-Control-Allow-Methods"), "POST") {
		t.Fatalf("missing allowed headers/methods: %v", resp.Header)
	}
	if resp.Header.Get("Access-Control-Allow-Credentials") != "" {
		t.Fatal("CORS must not allow credentials")
	}

	req, _ = http.NewRequest(http.MethodOptions, f.server.URL+"/api/status", nil)
	req.Header.Set("Origin", "https://evil.example")
	req.Header.Set("Access-Control-Request-Method", "GET")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden || resp.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("disallowed preflight status=%d headers=%v", resp.StatusCode, resp.Header)
	}

	resp = f.do(t, http.MethodGet, "/api/status", "", allowed, nil)
	if resp.Header.Get("Access-Control-Allow-Origin") != allowed {
		t.Fatalf("actual response missing CORS header: %v", resp.Header)
	}
	resp.Body.Close()
	resp = f.do(t, http.MethodGet, "/api/status", "", "https://evil.example", nil)
	if resp.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("unexpected allow-origin for disallowed origin: %v", resp.Header)
	}
	resp.Body.Close()
}

func TestStaticSPAHeadersAndFallback(t *testing.T) {
	f := newAPIFixture(t, "embed", nil)

	resp := f.do(t, http.MethodGet, "/", "", "", nil)
	index := string(readBody(t, resp))
	if resp.StatusCode != 200 || !strings.Contains(index, "<div id=root>") {
		t.Fatalf("index response = %d %q", resp.StatusCode, index)
	}
	if csp := resp.Header.Get("Content-Security-Policy"); !strings.Contains(csp, "script-src 'self'") ||
		strings.Contains(csp, "unsafe-inline") || !strings.Contains(csp, "frame-ancestors 'none'") {
		t.Fatalf("unexpected CSP: %q", csp)
	}
	if resp.Header.Get("X-Content-Type-Options") != "nosniff" || resp.Header.Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing security headers: %v", resp.Header)
	}
	if resp.Header.Get("Cache-Control") != "no-cache" {
		t.Fatalf("index cache control = %q", resp.Header.Get("Cache-Control"))
	}

	resp = f.do(t, http.MethodGet, "/assets/app.js", "", "", nil)
	if resp.StatusCode != 200 || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/javascript") ||
		!strings.Contains(resp.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("asset headers = %d %v", resp.StatusCode, resp.Header)
	}
	resp.Body.Close()

	resp = f.do(t, http.MethodGet, "/devices", "", "", nil)
	fallback := string(readBody(t, resp))
	if resp.StatusCode != 200 || !strings.Contains(fallback, "<div id=root>") {
		t.Fatalf("SPA fallback = %d %q", resp.StatusCode, fallback)
	}

	resp = f.do(t, http.MethodGet, "/assets/missing.js", "", "", nil)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("missing asset status = %d", resp.StatusCode)
	}
	resp.Body.Close()

	resp = f.do(t, http.MethodGet, "/api/does-not-exist", "", "", nil)
	data := readBody(t, resp)
	if resp.StatusCode != http.StatusNotFound || errorCode(t, data) != "not_found" {
		t.Fatalf("unknown API = %d %s", resp.StatusCode, data)
	}

	resp = f.do(t, http.MethodGet, "/ws/v1", "", "", nil)
	data = readBody(t, resp)
	if resp.StatusCode != http.StatusNotImplemented || errorCode(t, data) != "not_implemented" {
		t.Fatalf("reserved WS route = %d %s", resp.StatusCode, data)
	}
}

func TestAdminOffStillServesAPIAndHealth(t *testing.T) {
	f := newAPIFixture(t, "off", nil)

	resp := f.do(t, http.MethodGet, "/healthz", "", "", nil)
	if resp.StatusCode != 200 || !strings.Contains(string(readBody(t, resp)), `"ok":true`) {
		t.Fatalf("healthz failed: %d", resp.StatusCode)
	}
	resp = f.do(t, http.MethodGet, "/", "", "", nil)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("admin-off root status = %d", resp.StatusCode)
	}
	resp.Body.Close()
	_, result := f.login(t, "admin", "testing password 123")
	resp = f.do(t, http.MethodGet, "/api/status", result.Token, "", nil)
	if resp.StatusCode != 200 {
		t.Fatalf("API unavailable when admin=off: %d", resp.StatusCode)
	}
	resp.Body.Close()
}

func TestWebSocketRouteDelegatesWhenHandlerExists(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	svc, err := auth.New(st)
	if err != nil {
		t.Fatal(err)
	}
	called := false
	h, err := NewHandler(Options{
		Store: st, Auth: svc, AdminMode: "off",
		WebSocket: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			called = true
			if r.URL.Path != "/ws/v1" {
				t.Errorf("WebSocket handler path = %q", r.URL.Path)
			}
			w.WriteHeader(http.StatusNoContent)
		}),
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/ws/v1", nil)
	h.ServeHTTP(rec, req)
	if !called || rec.Code != http.StatusNoContent {
		t.Fatalf("WebSocket delegation: called=%v status=%d", called, rec.Code)
	}
}

func TestDeviceOnlineUsesLiveConnectionSource(t *testing.T) {
	online := map[string]bool{}
	f := newAPIFixtureWithOnline(t, "embed", nil, func() map[string]bool { return online })
	ctx := context.Background()
	now := *f.now
	staleSeen := now - 10*60*1000
	freshSeen := now - 1000
	connectedID := bytes.Repeat([]byte{0x11}, 16)
	disconnectedID := bytes.Repeat([]byte{0x22}, 16)
	for i, m := range []store.Member{
		{
			DeviceID: connectedID, GroupID: bytes.Repeat([]byte{0x44}, 16), Name: "已连接设备",
			Platform: 1, IDPub: bytes.Repeat([]byte{0x11}, 32), XPub: bytes.Repeat([]byte{0x12}, 32),
			Capabilities: 0x1b, JoinedAtMs: now - 100_000, LastSeenMs: &staleSeen,
		},
		{
			DeviceID: disconnectedID, GroupID: bytes.Repeat([]byte{0x44}, 16), Name: "已断开设备",
			Platform: 2, IDPub: bytes.Repeat([]byte{0x22}, 32), XPub: bytes.Repeat([]byte{0x23}, 32),
			Capabilities: 0x1b, JoinedAtMs: now - 100_000, LastSeenMs: &freshSeen,
		},
	} {
		if err := f.store.CreateMember(ctx, m); err != nil {
			t.Fatalf("create member %d: %v", i, err)
		}
	}

	online[hex.EncodeToString(connectedID)] = true
	_, result := f.login(t, "admin", "testing password 123")
	resp := f.do(t, http.MethodGet, "/api/devices", result.Token, "", nil)
	var devices struct {
		Devices []store.Device `json:"devices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&devices); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	byID := map[string]store.Device{}
	for _, d := range devices.Devices {
		byID[d.DeviceID] = d
	}
	if !byID[hex.EncodeToString(connectedID)].Online {
		t.Fatal("live connected member with stale last_seen must be online")
	}
	if byID[hex.EncodeToString(disconnectedID)].Online {
		t.Fatal("member without a live connection must be offline even with fresh last_seen")
	}

	resp = f.do(t, http.MethodGet, "/api/status", result.Token, "", nil)
	var status statusResponse
	if err := json.NewDecoder(resp.Body).Decode(&status); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if status.Devices.Online != 1 || status.Devices.Active != 2 {
		t.Fatalf("status device counts = %+v, want active=2 online=1", status.Devices)
	}

	delete(online, hex.EncodeToString(connectedID))
	resp = f.do(t, http.MethodGet, "/api/status", result.Token, "", nil)
	if err := json.NewDecoder(resp.Body).Decode(&status); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if status.Devices.Online != 0 {
		t.Fatalf("status online after disconnect = %d, want 0", status.Devices.Online)
	}
}

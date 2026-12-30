package auth

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/store"
)

func testParams() Argon2Params {
	return Argon2Params{MemoryKiB: 1024, Time: 1, Threads: 1, SaltBytes: 16, KeyBytes: 32}
}

type authFixture struct {
	store   *store.Store
	service *Service
	now     *int64
}

func newAuthFixture(t *testing.T, opts ...func(*options)) *authFixture {
	t.Helper()
	st, err := store.Open(context.Background(), t.TempDir()+"/hub.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	now := int64(1_700_000_000_000)
	all := []Option{WithArgon2Params(testParams()), WithClock(func() int64 { return now })}
	for _, opt := range opts {
		fn := opt
		all = append(all, func(o *options) { fn(o) })
	}
	svc, err := New(st, all...)
	if err != nil {
		t.Fatal(err)
	}
	return &authFixture{store: st, service: svc, now: &now}
}

func TestPasswordHashRoundTrip(t *testing.T) {
	p := testParams()
	encoded, err := HashPassword("a sufficiently long password", p)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(encoded, "$argon2id$v=19$m=1024,t=1,p=1$") {
		t.Fatalf("unexpected PHC prefix: %s", encoded)
	}
	if strings.Contains(encoded, "a sufficiently long password") {
		t.Fatal("PHC string contains the plaintext password")
	}
	ok, _, err := VerifyPassword("a sufficiently long password", encoded, p)
	if err != nil || !ok {
		t.Fatalf("correct password did not verify: ok=%v err=%v", ok, err)
	}
	ok, _, err = VerifyPassword("a sufficiently long passwore", encoded, p)
	if err != nil || ok {
		t.Fatalf("wrong password result: ok=%v err=%v", ok, err)
	}
	if _, _, err := VerifyPassword("x", "not-a-phc-string", p); err == nil {
		t.Fatal("malformed PHC string was accepted")
	}
}

func TestDefaultArgon2Parameters(t *testing.T) {
	encoded, err := HashPassword("long-enough-password", DefaultParams)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(encoded, "$argon2id$v=19$m=65536,t=3,p=2$") {
		t.Fatalf("defaults differ from the documented Argon2id parameters: %s", encoded)
	}
	ok, _, err := VerifyPassword("long-enough-password", encoded, DefaultParams)
	if err != nil || !ok {
		t.Fatalf("default hash does not verify: %v %v", ok, err)
	}
}

func TestValidation(t *testing.T) {
	for _, name := range []string{"admin", "安全.管理员", "a_b-c@example.com"} {
		if err := ValidateUsername(name); err != nil {
			t.Errorf("ValidateUsername(%q) = %v", name, err)
		}
	}
	for _, name := range []string{"", " admin", "admin ", "a/b", "a b", strings.Repeat("a", 65), "-admin"} {
		if err := ValidateUsername(name); err == nil {
			t.Errorf("ValidateUsername(%q) unexpectedly succeeded", name)
		}
	}
	if err := ValidatePassword("short"); err == nil {
		t.Error("short password accepted")
	}
	if err := ValidatePassword("1234567890"); err != nil {
		t.Errorf("10-character password rejected: %v", err)
	}
	if err := ValidatePassword(strings.Repeat("x", MaxPasswordBytes+1)); err == nil {
		t.Error("oversized password accepted")
	}
}

func TestLoginAndLogout(t *testing.T) {
	f := newAuthFixture(t)
	ctx := context.Background()
	if err := f.service.AddAdmin(ctx, "admin", "testing password 123"); err != nil {
		t.Fatal(err)
	}
	if err := f.service.AddAdmin(ctx, "admin", "testing password 123"); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("duplicate admin error = %v", err)
	}
	if _, err := f.service.Login(ctx, "admin", "wrong password 123", "192.0.2.1"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("wrong password error = %v", err)
	}
	result, err := f.service.Login(ctx, "admin", "testing password 123", "192.0.2.1")
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Token) != 43 || result.Username != "admin" || result.ExpiresAtMs != *f.now+DefaultSessionTTL.Milliseconds() {
		t.Fatalf("unexpected login result: %+v", result)
	}
	principal, err := f.service.Authenticate(ctx, result.Token)
	if err != nil {
		t.Fatal(err)
	}
	if principal.Username != "admin" || len(principal.TokenHash) != 32 {
		t.Fatalf("unexpected principal: %+v", principal)
	}
	if err := f.service.Logout(ctx, principal); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.Authenticate(ctx, result.Token); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("logged-out token error = %v", err)
	}
	entries, err := f.store.ListAudit(ctx, 20, 0, "")
	if err != nil {
		t.Fatal(err)
	}
	foundOK, foundFail := false, false
	for _, e := range entries.Items {
		if e.Action == "admin.login.ok" {
			foundOK = true
		}
		if e.Action == "admin.login.fail" {
			foundFail = true
		}
		for _, forbidden := range []string{"testing password 123", result.Token} {
			if strings.Contains(e.Detail+e.Target+e.Result, forbidden) {
				t.Fatal("audit entry leaked password or token")
			}
		}
	}
	if !foundOK || !foundFail {
		t.Fatalf("missing login audit entries: ok=%v fail=%v", foundOK, foundFail)
	}
}

func TestSessionSlidingAndAbsoluteExpiry(t *testing.T) {
	f := newAuthFixture(t, WithSessionTTLs(time.Minute, 2*time.Minute))
	ctx := context.Background()
	if err := f.service.AddAdmin(ctx, "admin", "testing password 123"); err != nil {
		t.Fatal(err)
	}
	result, err := f.service.Login(ctx, "admin", "testing password 123", "192.0.2.1")
	if err != nil {
		t.Fatal(err)
	}
	t0 := *f.now

	*f.now = t0 + 30_000
	p, err := f.service.Authenticate(ctx, result.Token)
	if err != nil {
		t.Fatal(err)
	}
	if p.ExpiresAtMs != t0+90_000 {
		t.Fatalf("sliding expiry = %d, want %d", p.ExpiresAtMs, t0+90_000)
	}

	*f.now = t0 + 80_000
	p, err = f.service.Authenticate(ctx, result.Token)
	if err != nil {
		t.Fatal(err)
	}
	if p.ExpiresAtMs != t0+120_000 {
		t.Fatalf("absolute cap expiry = %d, want %d", p.ExpiresAtMs, t0+120_000)
	}

	*f.now = t0 + 119_999
	if _, err := f.service.Authenticate(ctx, result.Token); err != nil {
		t.Fatalf("session should still be valid one ms before cap: %v", err)
	}
	*f.now = t0 + 120_000
	if _, err := f.service.Authenticate(ctx, result.Token); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expired session error = %v", err)
	}
}

func TestIdleExpiryAndCleanup(t *testing.T) {
	f := newAuthFixture(t, WithSessionTTLs(time.Minute, time.Hour))
	ctx := context.Background()
	if err := f.service.AddAdmin(ctx, "admin", "testing password 123"); err != nil {
		t.Fatal(err)
	}
	result, err := f.service.Login(ctx, "admin", "testing password 123", "192.0.2.1")
	if err != nil {
		t.Fatal(err)
	}
	*f.now += 60_001
	if _, err := f.service.Authenticate(ctx, result.Token); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("idle-expired session error = %v", err)
	}
	if n, err := f.service.CleanupSessions(ctx); err != nil || n != 1 {
		t.Fatalf("cleanup = %d, %v; want 1, nil", n, err)
	}
}

func TestLoginBackoffAndResetPerIdentity(t *testing.T) {
	f := newAuthFixture(t, WithBackoff(3, 30*time.Second, 5*time.Minute))
	ctx := context.Background()
	if err := f.service.AddAdmin(ctx, "admin", "testing password 123"); err != nil {
		t.Fatal(err)
	}
	ip := "192.0.2.9"
	for i := 0; i < 3; i++ {
		if _, err := f.service.Login(ctx, "admin", "wrong password 123", ip); !errors.Is(err, ErrInvalidCredentials) {
			t.Fatalf("attempt %d error = %v", i, err)
		}
	}
	var limited *RateLimitedError
	if _, err := f.service.Login(ctx, "admin", "testing password 123", ip); !errors.As(err, &limited) {
		t.Fatalf("blocked login error = %v", err)
	} else if limited.RetryAfterMs != 30_000 {
		t.Fatalf("first backoff = %d, want 30000", limited.RetryAfterMs)
	}
	// A different remote address is an independent throttle bucket.
	if _, err := f.service.Login(ctx, "admin", "testing password 123", "192.0.2.10"); err != nil {
		t.Fatalf("other IP blocked unexpectedly: %v", err)
	}
	*f.now += 30_000
	if _, err := f.service.Login(ctx, "admin", "wrong password 123", ip); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("post-backoff failure error = %v", err)
	}
	if _, err := f.service.Login(ctx, "admin", "wrong password 123", ip); !errors.As(err, &limited) || limited.RetryAfterMs != 60_000 {
		t.Fatalf("second backoff error = %v", err)
	}
	*f.now += 60_000
	if _, err := f.service.Login(ctx, "admin", "testing password 123", ip); err != nil {
		t.Fatalf("login after backoff failed: %v", err)
	}
	if _, err := f.service.Login(ctx, "admin", "wrong password 123", ip); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("successful login did not reset throttle: %v", err)
	}
}

func TestPasswordChangeAndDisableRevokeSessions(t *testing.T) {
	f := newAuthFixture(t)
	ctx := context.Background()
	if err := f.service.AddAdmin(ctx, "admin", "testing password 123"); err != nil {
		t.Fatal(err)
	}
	first, err := f.service.Login(ctx, "admin", "testing password 123", "192.0.2.1")
	if err != nil {
		t.Fatal(err)
	}
	second, err := f.service.Login(ctx, "admin", "testing password 123", "192.0.2.2")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.service.SetPassword(ctx, "admin", "another testing password"); err != nil {
		t.Fatal(err)
	}
	for _, token := range []string{first.Token, second.Token} {
		if _, err := f.service.Authenticate(ctx, token); !errors.Is(err, ErrUnauthorized) {
			t.Fatalf("session survived password change: %v", err)
		}
	}
	if _, err := f.service.Login(ctx, "admin", "testing password 123", "192.0.2.1"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("old password still works: %v", err)
	}
	third, err := f.service.Login(ctx, "admin", "another testing password", "192.0.2.1")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.service.DisableAdmin(ctx, "admin"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.Authenticate(ctx, third.Token); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("session survived disable: %v", err)
	}
	if _, err := f.service.Login(ctx, "admin", "another testing password", "192.0.2.1"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("disabled account login error = %v", err)
	}
	if err := f.service.EnableAdmin(ctx, "admin"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.Login(ctx, "admin", "another testing password", "192.0.2.1"); err != nil {
		t.Fatalf("enabled account login failed: %v", err)
	}
}

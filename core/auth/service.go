package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/store"
)

const (
	DefaultSessionTTL         = 30 * time.Minute
	DefaultSessionAbsoluteTTL = 12 * time.Hour
	DefaultMaxFailures        = 5
	DefaultBackoffBase        = 30 * time.Second
	DefaultBackoffMax         = 5 * time.Minute
)

var (
	ErrInvalidCredentials = errors.New("auth: invalid credentials")
	ErrUnauthorized       = errors.New("auth: unauthorized")
	ErrNotFound           = store.ErrNotFound
	ErrAlreadyExists      = store.ErrAlreadyExists
)

// RateLimitedError tells the caller how long to wait before another attempt.
type RateLimitedError struct {
	RetryAfterMs int64
}

func (e *RateLimitedError) Error() string {
	return fmt.Sprintf("auth: too many attempts, retry after %dms", e.RetryAfterMs)
}

// Principal is an authenticated admin-console session.
type Principal struct {
	Username    string
	TokenHash   [32]byte
	ExpiresAtMs int64
}

type LoginResult struct {
	Token       string `json:"token"`
	Username    string `json:"username"`
	ExpiresAtMs int64  `json:"expires_at_ms"`
}

type failureState struct {
	failures     int
	blockedUntil int64
	lastFailure  int64
}

type options struct {
	params             Argon2Params
	now                func() int64
	sessionTTL         time.Duration
	sessionAbsoluteTTL time.Duration
	maxFailures        int
	backoffBase        time.Duration
	backoffMax         time.Duration
}

// Option customizes a Service. Options exist primarily for deterministic tests.
type Option func(*options)

func WithClock(now func() int64) Option { return func(o *options) { o.now = now } }
func WithArgon2Params(p Argon2Params) Option {
	return func(o *options) { o.params = p }
}
func WithSessionTTLs(sliding, absolute time.Duration) Option {
	return func(o *options) { o.sessionTTL, o.sessionAbsoluteTTL = sliding, absolute }
}
func WithBackoff(maxFailures int, base, max time.Duration) Option {
	return func(o *options) {
		o.maxFailures, o.backoffBase, o.backoffMax = maxFailures, base, max
	}
}

// Service contains admin-account and session logic. Login throttling is
// intentionally in memory (per process); sessions and audit survive restarts.
type Service struct {
	store       *store.Store
	params      Argon2Params
	now         func() int64
	sessionTTL  time.Duration
	absoluteTTL time.Duration
	maxFailures int
	backoffBase time.Duration
	backoffMax  time.Duration
	dummyHash   string

	mu        sync.Mutex
	failures  map[string]failureState
	lastPrune int64
}

// New creates the auth service and a dummy hash so unknown usernames take the
// same expensive path as real ones.
func New(st *store.Store, opts ...Option) (*Service, error) {
	o := options{
		params: DefaultParams, now: func() int64 { return time.Now().UnixMilli() },
		sessionTTL: DefaultSessionTTL, sessionAbsoluteTTL: DefaultSessionAbsoluteTTL,
		maxFailures: DefaultMaxFailures, backoffBase: DefaultBackoffBase, backoffMax: DefaultBackoffMax,
	}
	for _, opt := range opts {
		opt(&o)
	}
	if o.maxFailures <= 0 || o.sessionTTL <= 0 || o.sessionAbsoluteTTL < o.sessionTTL {
		return nil, errors.New("auth: invalid service options")
	}
	dummy, err := HashPassword("necto-dummy-password-not-used", o.params)
	if err != nil {
		return nil, err
	}
	return &Service{
		store: st, params: o.params, now: o.now,
		sessionTTL: o.sessionTTL, absoluteTTL: o.sessionAbsoluteTTL,
		maxFailures: o.maxFailures, backoffBase: o.backoffBase, backoffMax: o.backoffMax,
		dummyHash: dummy, failures: make(map[string]failureState),
	}, nil
}

// NowMs is the service's clock.
func (s *Service) NowMs() int64 { return s.now() }

// HashPassword hashes with the service's current parameters.
func (s *Service) HashPassword(password string) (string, error) {
	return HashPassword(password, s.params)
}

func attemptKey(username, ip string) string {
	return strings.ToLower(username) + "\x00" + ip
}

func (s *Service) checkAllowed(key string, now int64) *RateLimitedError {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.failures[key]
	if st.blockedUntil > now {
		return &RateLimitedError{RetryAfterMs: st.blockedUntil - now}
	}
	return nil
}

func (s *Service) recordFailure(key string, now int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.failures[key]
	st.failures++
	st.lastFailure = now
	if st.failures >= s.maxFailures {
		exponent := st.failures - s.maxFailures
		if exponent > 10 {
			exponent = 10
		}
		delay := s.backoffBase * time.Duration(1<<exponent)
		if delay > s.backoffMax {
			delay = s.backoffMax
		}
		st.blockedUntil = now + delay.Milliseconds()
	}
	s.failures[key] = st
	if now-s.lastPrune > 10*60*1000 || len(s.failures) > 4096 {
		s.pruneLocked(now)
	}
}

func (s *Service) clearFailures(key string) {
	s.mu.Lock()
	delete(s.failures, key)
	s.mu.Unlock()
}

func (s *Service) pruneLocked(now int64) {
	for key, st := range s.failures {
		if st.blockedUntil <= now && now-st.lastFailure > 60*60*1000 {
			delete(s.failures, key)
		}
	}
	s.lastPrune = now
}

// Login verifies a password and returns a new opaque Bearer token. The token is
// never stored: only SHA-256(token) is persisted.
func (s *Service) Login(ctx context.Context, username, password, ip string) (LoginResult, error) {
	now := s.now()
	key := attemptKey(username, ip)
	if limited := s.checkAllowed(key, now); limited != nil {
		return LoginResult{}, limited
	}

	var admin store.Admin
	adminErr := store.ErrNotFound
	if len(username) <= 128 {
		admin, adminErr = s.store.GetAdmin(ctx, username)
	}
	if adminErr != nil && !errors.Is(adminErr, store.ErrNotFound) {
		return LoginResult{}, adminErr
	}
	exists := adminErr == nil

	encoded := s.dummyHash
	disabled := false
	if exists {
		encoded = admin.PasswordHash
		disabled = admin.Disabled
	}
	ok, _, verifyErr := VerifyPassword(password, encoded, s.params)
	if verifyErr != nil {
		// A corrupt hash is an operator problem, not a credential oracle.
		s.recordFailure(key, now)
		return LoginResult{}, ErrInvalidCredentials
	}
	if !exists || disabled || !ok {
		s.recordFailure(key, now)
		_ = s.store.AppendAudit(ctx, now, nil, "admin.login.fail", auditTarget(username), "invalid_credentials", "")
		return LoginResult{}, ErrInvalidCredentials
	}
	s.clearFailures(key)

	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return LoginResult{}, fmt.Errorf("auth: generate session token: %w", err)
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	clear(raw)
	tokenHash := sha256.Sum256([]byte(token))
	expiresAt := now + s.sessionTTL.Milliseconds()
	if err := s.store.CreateAdminSession(ctx, tokenHash[:], username, now, expiresAt); err != nil {
		return LoginResult{}, err
	}
	if err := s.store.MarkAdminLogin(ctx, username, now); err != nil {
		_ = s.store.RevokeAdminSession(ctx, tokenHash[:], now)
		return LoginResult{}, err
	}
	if err := s.store.AppendAudit(ctx, now, nil, "admin.login.ok", username, "ok", ""); err != nil {
		_ = s.store.RevokeAdminSession(ctx, tokenHash[:], now)
		return LoginResult{}, err
	}
	return LoginResult{Token: token, Username: username, ExpiresAtMs: expiresAt}, nil
}

// Authenticate validates a Bearer token, slides expiry, and enforces the
// absolute session lifetime cap. Cookie values are never accepted here.
func (s *Service) Authenticate(ctx context.Context, token string) (Principal, error) {
	if len(token) < 20 || len(token) > 256 {
		return Principal{}, ErrUnauthorized
	}
	now := s.now()
	hash := sha256.Sum256([]byte(token))
	session, err := s.store.GetAdminSession(ctx, hash[:])
	if errors.Is(err, store.ErrNotFound) {
		return Principal{}, ErrUnauthorized
	}
	if err != nil {
		return Principal{}, err
	}
	if session.RevokedAtMs != nil || session.Disabled || session.ExpiresAtMs <= now {
		return Principal{}, ErrUnauthorized
	}
	newExpires := now + s.sessionTTL.Milliseconds()
	absoluteEnd := session.CreatedAtMs + s.absoluteTTL.Milliseconds()
	if newExpires > absoluteEnd {
		newExpires = absoluteEnd
	}
	if newExpires <= now {
		return Principal{}, ErrUnauthorized
	}
	if err := s.store.TouchAdminSession(ctx, hash[:], now, newExpires); err != nil {
		return Principal{}, err
	}
	return Principal{Username: session.Username, TokenHash: hash, ExpiresAtMs: newExpires}, nil
}

// Logout revokes the current session and records a redacted audit entry.
func (s *Service) Logout(ctx context.Context, principal Principal) error {
	now := s.now()
	if err := s.store.RevokeAdminSession(ctx, principal.TokenHash[:], now); err != nil {
		return err
	}
	return s.store.AppendAudit(ctx, now, nil, "admin.logout", principal.Username, "ok", "")
}

// AddAdmin is a local-only operation used by `necto admin add`.
func (s *Service) AddAdmin(ctx context.Context, username, password string) error {
	if err := ValidateUsername(username); err != nil {
		return err
	}
	if err := ValidatePassword(password); err != nil {
		return err
	}
	hash, err := s.HashPassword(password)
	if err != nil {
		return err
	}
	now := s.now()
	if err := s.store.CreateAdmin(ctx, username, hash, now); err != nil {
		return err
	}
	return s.store.AppendAudit(ctx, now, nil, "admin.account.add", username, "ok", "")
}

// SetPassword resets an account password and revokes all its sessions. It is
// local-only; successful reauthentication is not required for a NAS operator.
func (s *Service) SetPassword(ctx context.Context, username, password string) error {
	if err := ValidatePassword(password); err != nil {
		return err
	}
	hash, err := s.HashPassword(password)
	if err != nil {
		return err
	}
	now := s.now()
	if err := s.store.UpdateAdminPassword(ctx, username, hash, now); err != nil {
		return err
	}
	return s.store.AppendAudit(ctx, now, nil, "admin.passwd.change", username, "ok", "")
}

// DisableAdmin disables an account and revokes all sessions.
func (s *Service) DisableAdmin(ctx context.Context, username string) error {
	now := s.now()
	if err := s.store.SetAdminDisabled(ctx, username, true, now); err != nil {
		return err
	}
	return s.store.AppendAudit(ctx, now, nil, "admin.account.disable", username, "ok", "")
}

// EnableAdmin re-enables a locally disabled account without creating sessions.
func (s *Service) EnableAdmin(ctx context.Context, username string) error {
	now := s.now()
	if err := s.store.SetAdminDisabled(ctx, username, false, now); err != nil {
		return err
	}
	return s.store.AppendAudit(ctx, now, nil, "admin.account.enable", username, "ok", "")
}

// ListAdmins is used by the local operator CLI.
func (s *Service) ListAdmins(ctx context.Context) ([]store.Admin, error) {
	return s.store.ListAdmins(ctx)
}

// CleanupSessions deletes expired/revoked session rows. Call at startup and
// hourly.
func (s *Service) CleanupSessions(ctx context.Context) (int64, error) {
	return s.store.CleanupAdminSessions(ctx, s.now())
}

func auditTarget(username string) string {
	username = strings.TrimSpace(username)
	if r := []rune(username); len(r) > 64 {
		username = string(r[:64])
	}
	username = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, username)
	return username
}

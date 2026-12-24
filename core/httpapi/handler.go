// Package httpapi serves the NAS HTTP API, the embedded admin SPA, and the
// reserved necto/1 WebSocket endpoint.
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"math"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/auth"
	"github.com/liaozzzzzz/necto/core/store"
)

// Options configures a Handler. Admin assets are required unless AdminMode is "off".
type Options struct {
	Store          *store.Store
	Auth           *auth.Service
	AdminMode      string
	AllowedOrigins []string
	QuotaBytes     int64
	OnlineTTL      time.Duration
	// OnlineDevices, when non-nil, returns the device_ids (lowercase hex) with
	// a live authenticated hub connection. It is the source of truth for the
	// online flag; OnlineTTL is only the fallback when it is nil.
	OnlineDevices func() map[string]bool
	StartedAtMs   int64
	Version       string
	Logger        *slog.Logger
	// WebSocket, when non-nil, serves GET /ws/v1 (necto/1 WSS binding).
	// Without it the route keeps returning 501 not_implemented.
	WebSocket http.Handler
	// Settings, when non-nil, exposes GET/POST /api/settings for the queue
	// retention limits shown in the admin console.
	Settings *SettingsHooks
	// BindGroup, when non-nil, allows an administrator-generated one-time token
	// to import a client-created local group into an otherwise empty server.
	BindGroup BindGroupFunc
	// GroupInfo exposes only the server's public group identity so an already
	// admitted local-group member can attach by server URL without a token.
	GroupInfo func(context.Context) (GroupInfoResult, error)
}

// Handler owns routing, CORS, authentication middleware, and static serving.
type Handler struct {
	store          *store.Store
	auth           *auth.Service
	allowedOrigins map[string]struct{}
	quotaBytes     int64
	onlineTTLMs    int64
	onlineDevices  func() map[string]bool
	startedAtMs    int64
	version        string
	logger         *slog.Logger
	webSocket      http.Handler
	settings       *SettingsHooks
	bindGroup      BindGroupFunc
	groupInfo      func(context.Context) (GroupInfoResult, error)
	mux            *http.ServeMux
	static         *staticSite
}

type principalContextKey struct{}

// NewHandler builds a handler. adminFS is an fs.FS rooted at the admin dist
// directory; it may be nil when AdminMode is "off".
func NewHandler(opts Options, adminFS fs.FS) (*Handler, error) {
	return newHandler(opts, adminFS)
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.securityHeaders(w)
	if h.handleCORS(w, r) {
		return
	}
	h.mux.ServeHTTP(w, r)
}

func (h *Handler) securityHeaders(w http.ResponseWriter) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
}

// handleCORS applies an exact origin allowlist, never emits credentials, and
// returns true when it has completely handled a preflight request.
func (h *Handler) handleCORS(w http.ResponseWriter, r *http.Request) bool {
	origin := r.Header.Get("Origin")
	w.Header().Add("Vary", "Origin")
	allowed := false
	if origin != "" {
		_, allowed = h.allowedOrigins[origin]
	}
	if allowed {
		w.Header().Set("Access-Control-Allow-Origin", origin)
	}
	if r.Method != http.MethodOptions {
		return false
	}
	// Only cross-origin API preflights are meaningful. An OPTIONS request for
	// the SPA is rejected as a method error, not silently accepted.
	if !strings.HasPrefix(r.URL.Path, "/api/") {
		return false
	}
	if !allowed {
		writeError(w, http.StatusForbidden, "origin_not_allowed", "Origin is not allowed.")
		return true
	}
	requestedMethod := strings.ToUpper(r.Header.Get("Access-Control-Request-Method"))
	if requestedMethod != http.MethodGet && requestedMethod != http.MethodPost {
		writeError(w, http.StatusForbidden, "method_not_allowed", "Requested method is not allowed.")
		return true
	}
	if r.Header.Get("Access-Control-Request-Headers") != "" {
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
	}
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	w.Header().Set("Access-Control-Max-Age", "600")
	w.WriteHeader(http.StatusNoContent)
	return true
}

func (h *Handler) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		values := r.Header.Values("Authorization")
		if len(values) != 1 {
			writeError(w, http.StatusUnauthorized, "unauthorized", "A Bearer token is required.")
			return
		}
		fields := strings.Fields(values[0])
		if len(fields) != 2 || !strings.EqualFold(fields[0], "Bearer") || fields[1] == "" {
			writeError(w, http.StatusUnauthorized, "unauthorized", "A Bearer token is required.")
			return
		}
		principal, err := h.auth.Authenticate(r.Context(), fields[1])
		if errors.Is(err, auth.ErrUnauthorized) {
			writeError(w, http.StatusUnauthorized, "unauthorized", "The session is missing, expired, or revoked.")
			return
		}
		if err != nil {
			h.internalError(w, r, "authenticate session", err)
			return
		}
		w.Header().Set("X-Session-Expires-At", strconv.FormatInt(principal.ExpiresAtMs, 10))
		w.Header().Set("Cache-Control", "no-store")
		ctx := context.WithValue(r.Context(), principalContextKey{}, principal)
		next(w, r.WithContext(ctx))
	}
}

func principalFromContext(ctx context.Context) (auth.Principal, bool) {
	p, ok := ctx.Value(principalContextKey{}).(auth.Principal)
	return p, ok
}

func (h *Handler) writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		h.logger.Debug("write JSON response failed", "error", err)
	}
}

type errorEnvelope struct {
	Error errorBody `json:"error"`
}

type errorBody struct {
	Code         string `json:"code"`
	Message      string `json:"message"`
	RetryAfterMs int64  `json:"retry_after_ms,omitempty"`
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(errorEnvelope{Error: errorBody{Code: code, Message: message}})
}

func writeRateLimit(w http.ResponseWriter, ms int64) {
	if ms < 1 {
		ms = 1
	}
	seconds := int64(math.Ceil(float64(ms) / 1000))
	if seconds < 1 {
		seconds = 1
	}
	w.Header().Set("Retry-After", strconv.FormatInt(seconds, 10))
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusTooManyRequests)
	_ = json.NewEncoder(w).Encode(errorEnvelope{Error: errorBody{
		Code: "too_many_attempts", Message: "Too many login attempts. Try again later.", RetryAfterMs: ms,
	}})
}

func (h *Handler) internalError(w http.ResponseWriter, r *http.Request, op string, err error) {
	h.logger.Error("request failed", "op", op, "method", r.Method, "path", r.URL.Path, "error", err)
	writeError(w, http.StatusInternalServerError, "internal_error", "The server could not complete the request.")
}

func decodeLoginRequest(w http.ResponseWriter, r *http.Request) (username, password string, err error) {
	body := http.MaxBytesReader(w, r.Body, 8<<10)
	defer body.Close()
	dec := json.NewDecoder(body)
	dec.DisallowUnknownFields()
	var req struct {
		Username *string `json:"username"`
		Password *string `json:"password"`
	}
	if err := dec.Decode(&req); err != nil {
		return "", "", errors.New("invalid JSON body")
	}
	var extra any
	if err := dec.Decode(&extra); !errors.Is(err, io.EOF) {
		return "", "", errors.New("body must contain one JSON object")
	}
	if req.Username == nil || req.Password == nil {
		return "", "", errors.New("username and password are required")
	}
	return *req.Username, *req.Password, nil
}

func remoteIP(remoteAddr string) string {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err == nil {
		return host
	}
	return remoteAddr
}

func parseLimit(r *http.Request, def, max int) (int, error) {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return def, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > max {
		return 0, fmt.Errorf("limit must be between 1 and %d", max)
	}
	return n, nil
}

func parseBeforeID(r *http.Request) (int64, error) {
	raw := r.URL.Query().Get("before_id")
	if raw == "" {
		return 0, nil
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n < 1 {
		return 0, errors.New("before_id must be a positive integer")
	}
	return n, nil
}

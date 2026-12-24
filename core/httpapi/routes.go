package httpapi

import (
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/liaozzzzzz/necto/core/auth"
	"github.com/liaozzzzzz/necto/core/store"
)

func newHandler(opts Options, adminFS fs.FS) (*Handler, error) {
	if opts.Store == nil || opts.Auth == nil {
		return nil, errors.New("httpapi: store and auth are required")
	}
	if opts.OnlineTTL <= 0 {
		opts.OnlineTTL = 30 * time.Second
	}
	if opts.StartedAtMs == 0 {
		opts.StartedAtMs = time.Now().UnixMilli()
	}
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	h := &Handler{
		store: opts.Store, auth: opts.Auth,
		allowedOrigins: make(map[string]struct{}, len(opts.AllowedOrigins)),
		quotaBytes:     opts.QuotaBytes, onlineTTLMs: opts.OnlineTTL.Milliseconds(),
		onlineDevices: opts.OnlineDevices,
		startedAtMs:   opts.StartedAtMs, version: opts.Version, logger: opts.Logger,
		webSocket: opts.WebSocket, settings: opts.Settings, bindGroup: opts.BindGroup, groupInfo: opts.GroupInfo,
		mux: http.NewServeMux(),
	}
	for _, origin := range opts.AllowedOrigins {
		h.allowedOrigins[origin] = struct{}{}
	}

	adminMode := opts.AdminMode
	if adminMode == "" {
		adminMode = "embed"
	}
	if adminMode != "off" {
		if adminFS == nil {
			return nil, errors.New("httpapi: admin assets are required when web.admin is not off")
		}
		site, err := newStaticSite(adminFS)
		if err != nil {
			return nil, err
		}
		h.static = site
	}

	h.mux.HandleFunc("GET /healthz", h.handleHealth)
	h.mux.HandleFunc("POST /api/auth/login", h.handleLogin)
	h.mux.HandleFunc("GET /api/auth/me", h.requireAuth(h.handleMe))
	h.mux.HandleFunc("POST /api/auth/logout", h.requireAuth(h.handleLogout))
	h.mux.HandleFunc("GET /api/status", h.requireAuth(h.handleStatus))
	h.mux.HandleFunc("GET /api/devices", h.requireAuth(h.handleDevices))
	h.mux.HandleFunc("GET /api/queue", h.requireAuth(h.handleQueue))
	h.mux.HandleFunc("GET /api/queue/{id}", h.requireAuth(h.handleQueueDetail))
	h.mux.HandleFunc("GET /api/audit", h.requireAuth(h.handleAudit))
	h.mux.HandleFunc("GET /api/settings", h.requireAuth(h.handleSettings))
	h.mux.HandleFunc("POST /api/settings", h.requireAuth(h.handleUpdateSettings))
	if opts.BindGroup != nil {
		h.mux.HandleFunc("POST /api/group/bind", h.handleGroupBind)
	}
	if opts.GroupInfo != nil {
		h.mux.HandleFunc("GET /api/group/info", h.handleGroupInfo)
	}
	h.mux.HandleFunc("/ws/v1", h.handleWebSocket)
	h.mux.HandleFunc("/", h.handleStaticOrNotFound)
	return h, nil
}

func (h *Handler) handleHealth(w http.ResponseWriter, _ *http.Request) {
	h.writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": h.version})
}

func (h *Handler) handleLogin(w http.ResponseWriter, r *http.Request) {
	username, password, err := decodeLoginRequest(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "Body must be a JSON object with username and password.")
		return
	}
	result, err := h.auth.Login(r.Context(), username, password, remoteIP(r.RemoteAddr))
	var limited *auth.RateLimitedError
	switch {
	case err == nil:
		h.writeJSON(w, http.StatusOK, result)
	case errors.As(err, &limited):
		writeRateLimit(w, limited.RetryAfterMs)
	case errors.Is(err, auth.ErrInvalidCredentials):
		writeError(w, http.StatusUnauthorized, "invalid_credentials", "Invalid username or password.")
	default:
		h.internalError(w, r, "admin login", err)
	}
}

func (h *Handler) handleMe(w http.ResponseWriter, r *http.Request) {
	p, ok := principalFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Not authenticated.")
		return
	}
	h.writeJSON(w, http.StatusOK, map[string]any{"username": p.Username, "expires_at_ms": p.ExpiresAtMs})
}

func (h *Handler) handleLogout(w http.ResponseWriter, r *http.Request) {
	p, ok := principalFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Not authenticated.")
		return
	}
	if err := h.auth.Logout(r.Context(), p); err != nil {
		h.internalError(w, r, "admin logout", err)
		return
	}
	h.writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type statusResponse struct {
	Version     string               `json:"version"`
	NowMs       int64                `json:"now_ms"`
	StartedAtMs int64                `json:"started_at_ms"`
	UptimeMs    int64                `json:"uptime_ms"`
	Queue       store.QueueSummary   `json:"queue"`
	Storage     store.StorageSummary `json:"storage"`
	Devices     store.DeviceSummary  `json:"devices"`
	Audit       store.AuditSummary   `json:"audit"`
}

func (h *Handler) handleStatus(w http.ResponseWriter, r *http.Request) {
	now := h.auth.NowMs()
	overview, err := h.store.Overview(r.Context(), now, now-h.onlineTTLMs, h.quotaBytes)
	if err != nil {
		h.internalError(w, r, "status overview", err)
		return
	}
	if h.onlineDevices != nil {
		devices, err := h.listDevices(r.Context(), now)
		if err != nil {
			h.internalError(w, r, "status devices", err)
			return
		}
		online := int64(0)
		for _, device := range devices {
			if device.Online {
				online++
			}
		}
		overview.Devices.Online = online
	}
	uptime := now - h.startedAtMs
	if uptime < 0 {
		uptime = 0
	}
	h.writeJSON(w, http.StatusOK, statusResponse{
		Version: h.version, NowMs: now, StartedAtMs: h.startedAtMs, UptimeMs: uptime,
		Queue: overview.Queue, Storage: overview.Storage, Devices: overview.Devices, Audit: overview.Audit,
	})
}

func (h *Handler) handleDevices(w http.ResponseWriter, r *http.Request) {
	now := h.auth.NowMs()
	devices, err := h.listDevices(r.Context(), now)
	if err != nil {
		h.internalError(w, r, "list devices", err)
		return
	}
	h.writeJSON(w, http.StatusOK, map[string]any{"devices": devices, "snapshot_ms": now})
}

// listDevices reads the member table and applies the live authenticated
// connection set when available. The TTL from last_seen_ms remains as a
// fallback for callers without a hub connection source.
func (h *Handler) listDevices(ctx context.Context, nowMs int64) ([]store.Device, error) {
	devices, err := h.store.ListDevices(ctx, nowMs-h.onlineTTLMs)
	if err != nil {
		return nil, err
	}
	if h.onlineDevices == nil {
		return devices, nil
	}
	online := h.onlineDevices()
	for i := range devices {
		devices[i].Online = devices[i].State == 0 && online[devices[i].DeviceID]
	}
	return devices, nil
}

func (h *Handler) handleQueue(w http.ResponseWriter, r *http.Request) {
	limit, err := parseLimit(r, 50, 200)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	before, err := parseBeforeID(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	page, err := h.store.ListQueue(r.Context(), limit, before)
	if err != nil {
		h.internalError(w, r, "list queue", err)
		return
	}
	h.writeJSON(w, http.StatusOK, page)
}

func (h *Handler) handleQueueDetail(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "invalid_request", "envelope_id must be a positive integer")
		return
	}
	detail, err := h.store.GetQueueDetail(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Envelope not found.")
		return
	}
	if err != nil {
		h.internalError(w, r, "queue detail", err)
		return
	}
	h.writeJSON(w, http.StatusOK, detail)
}

func (h *Handler) handleAudit(w http.ResponseWriter, r *http.Request) {
	limit, err := parseLimit(r, 100, 200)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	before, err := parseBeforeID(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	action := r.URL.Query().Get("action")
	if len(action) > 100 {
		writeError(w, http.StatusBadRequest, "invalid_request", "action must be at most 100 bytes")
		return
	}
	page, err := h.store.ListAudit(r.Context(), limit, before, action)
	if err != nil {
		h.internalError(w, r, "list audit", err)
		return
	}
	h.writeJSON(w, http.StatusOK, page)
}

func (h *Handler) handleWebSocket(w http.ResponseWriter, r *http.Request) {
	if h.webSocket != nil {
		h.webSocket.ServeHTTP(w, r)
		return
	}
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Use GET with a WebSocket upgrade.")
		return
	}
	writeError(w, http.StatusNotImplemented, "not_implemented",
		"The necto/1 WebSocket endpoint is not available in this milestone.")
}

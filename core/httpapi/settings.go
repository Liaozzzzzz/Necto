package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
)

// ErrInvalidSettings marks a rejected settings update so the HTTP handler can
// tell validation failures (400) apart from persistence/IO failures (500).
var ErrInvalidSettings = errors.New("invalid settings")

// QueueSettings is the editable subset of [queue] exposed by the admin API.
type QueueSettings struct {
	EnvelopeTTLHours      int `json:"envelope_ttl_hours"`
	MaxEnvelopesPerDevice int `json:"max_envelopes_per_device"`
	EnvelopeBatch         int `json:"envelope_batch"`
}

// Settings is the admin-editable server configuration snapshot.
type Settings struct {
	Queue QueueSettings `json:"queue"`
}

// SettingsHooks connects the HTTP surface to the daemon's live settings and
// necto.toml persistence. Update receives the complete submitted snapshot.
type SettingsHooks struct {
	Get    func() Settings
	Update func(Settings) (Settings, error)
}

func (h *Handler) handleSettings(w http.ResponseWriter, r *http.Request) {
	if h.settings == nil || h.settings.Get == nil {
		writeError(w, http.StatusNotImplemented, "not_implemented", "Queue settings are not available.")
		return
	}
	h.writeJSON(w, http.StatusOK, h.settings.Get())
}

func (h *Handler) handleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	if h.settings == nil || h.settings.Update == nil {
		writeError(w, http.StatusNotImplemented, "not_implemented", "Queue settings are not available.")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	var input Settings
	if err := decoder.Decode(&input); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "Body must be a JSON object with queue settings.")
		return
	}
	updated, err := h.settings.Update(input)
	if err != nil {
		if errors.Is(err, ErrInvalidSettings) {
			writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
		h.internalError(w, r, "update settings", err)
		return
	}
	h.writeJSON(w, http.StatusOK, updated)
}

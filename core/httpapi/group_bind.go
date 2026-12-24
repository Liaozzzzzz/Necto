package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/liaozzzzzz/necto/core/hub"
)

// BindGroupMember is the public membership record sent by a server-independent
// local group. It contains no group key material.
type BindGroupMember struct {
	DeviceID     []byte `json:"device_id"`
	Name         string `json:"name"`
	Platform     uint8  `json:"platform"`
	IDPub        []byte `json:"id_pub"`
	XPub         []byte `json:"x_pub"`
	Capabilities uint64 `json:"capabilities"`
	JoinedAtMs   int64  `json:"joined_at_ms"`
}

type BindGroupRequest struct {
	Token   string            `json:"token"`
	GroupID  []byte            `json:"group_id"`
	Epoch   uint32            `json:"epoch"`
	Members []BindGroupMember `json:"members"`
}

type BindGroupResult struct {
	DeviceID      []byte `json:"device_id"`
	Ed25519Public []byte `json:"ed25519_public"`
}

// BindGroupFunc lets the daemon import a client-created group using the hub
// runtime while keeping httpapi independent from transport setup.
type BindGroupFunc func(context.Context, BindGroupRequest) (BindGroupResult, error)

func (h *Handler) handleGroupBind(w http.ResponseWriter, r *http.Request) {
	if h.bindGroup == nil {
		writeError(w, http.StatusNotImplemented, "bind_unavailable", "Group binding is unavailable on this server.")
		return
	}
	body := http.MaxBytesReader(w, r.Body, 1<<20)
	var req BindGroupRequest
	decoder := json.NewDecoder(body)
	if err := decoder.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "Body must be a JSON group binding request.")
		return
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid_request", "Body must contain one JSON object.")
		return
	}
	nowMs := h.auth.NowMs()
	valid, err := h.store.ConsumeGroupBindToken(r.Context(), req.Token, nowMs)
	if err != nil {
		h.internalError(w, r, "consume group bind token", err)
		return
	}
	if !valid {
		writeError(w, http.StatusForbidden, "invalid_bind_token", "The one-time bind token is invalid or expired.")
		return
	}
	result, err := h.bindGroup(r.Context(), req)
	if err != nil {
		if errors.Is(err, hub.ErrGroupNotEmpty) {
			writeError(w, http.StatusConflict, "group_exists", "The server already has a device group; local groups are not merged automatically.")
			return
		}
		writeError(w, http.StatusBadRequest, "bind_rejected", err.Error())
		return
	}
	h.writeJSON(w, http.StatusOK, result)
}

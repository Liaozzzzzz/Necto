package httpapi

import (
	"net/http"
)

type GroupInfoResult struct {
	GroupID        []byte `json:"group_id"`
	DeviceID      []byte `json:"device_id"`
	Ed25519Public []byte `json:"ed25519_public"`
}

func (h *Handler) handleGroupInfo(w http.ResponseWriter, r *http.Request) {
	if h.groupInfo == nil {
		writeError(w, http.StatusNotImplemented, "group_info_unavailable", "Group information is unavailable on this server.")
		return
	}
	info, err := h.groupInfo(r.Context())
	if err != nil {
		h.internalError(w, r, "read group info", err)
		return
	}
	h.writeJSON(w, http.StatusOK, info)
}

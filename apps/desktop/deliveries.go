//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"strings"

	"github.com/liaozzzzzz/necto/core/localstore"
)

// desktopDelivery is one recipient row of a clipboard event's delivery ledger.
// It is read-only UI state: the signed envelope and retry state stay in the
// local store and the service owns all state transitions.
type desktopDelivery struct {
	PeerID      string `json:"peer_id"`
	PeerName    string `json:"peer_name"`
	State       string `json:"state"`
	StateCode   int    `json:"state_code"`
	Attempts    int    `json:"attempts"`
	NextTryMs   int64  `json:"next_try_ms"`
	AckedAtMs   int64  `json:"acked_at_ms"`
	Reason      string `json:"reason,omitempty"`
	LastError   string `json:"last_error,omitempty"`
	ExpiresAtMs int64  `json:"expires_at_ms"`
}

func deliveryStateName(state localstore.DeliveryState) string {
	switch state {
	case localstore.DeliveryQueued:
		return "queued"
	case localstore.DeliverySent:
		return "sent"
	case localstore.DeliveryAcked:
		return "acked"
	case localstore.DeliverySkipped:
		return "skipped"
	case localstore.DeliveryFailed:
		return "failed"
	case localstore.DeliveryStored:
		return "stored"
	case localstore.DeliveryRejected:
		return "rejected"
	default:
		return "unknown"
	}
}

// GetEventDeliveries returns the per-recipient ClipAck ledger for one local
// clipboard event so the history detail can show queued/sent/acked/skipped/
// failed/stored state. It returns an empty list when sync has no active service.
func (a *DesktopApp) GetEventDeliveries(eventID string) ([]desktopDelivery, error) {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return []desktopDelivery{}, nil
	}
	ctx := context.Background()
	rows, err := rt.service.EventDeliveries(ctx, eventID)
	if err != nil {
		return nil, err
	}
	out := make([]desktopDelivery, 0, len(rows))
	for _, row := range rows {
		name := ""
		if peer, peerErr := a.store.GetPeer(ctx, row.PeerID); peerErr == nil {
			name = peer.Name
		}
		out = append(out, desktopDelivery{
			PeerID: hexID(row.PeerID), PeerName: name,
			State: deliveryStateName(row.State), StateCode: int(row.State),
			Attempts: row.Attempts, NextTryMs: row.NextTryMs,
			AckedAtMs: row.AckedAtMs, Reason: row.Reason, LastError: row.LastError,
			ExpiresAtMs: row.ExpiresAtMs,
		})
	}
	return out, nil
}

// RetryEventDelivery resets one recipient's application-level delivery state
// and immediately enqueues the original signed envelope to the hub again.
func (a *DesktopApp) RetryEventDelivery(eventID, peerID string) error {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return errors.New("尚未配对，无法重试投递")
	}
	peer, err := hex.DecodeString(peerID)
	if err != nil || len(peer) != 16 {
		return errors.New("无效的收件设备 ID")
	}
	if err := rt.service.RetryDelivery(context.Background(), eventID, peer); err != nil {
		return err
	}
	// RetryDelivery only re-offers the envelope to the hub. Wake the LAN
	// fallback too so a recipient reachable only on the local network is
	// retried right away rather than waiting for the next hub tick.
	a.kickLanFallback()
	return nil
}

// GetHistorySentTo returns recent local events that have a delivery row for
// one recipient. It powers the history recipient filter; the service's ledger
// is the source of truth (a broadcast event appears for every recipient).
func (a *DesktopApp) GetHistorySentTo(peerID string, limit int) ([]HistoryEvent, error) {
	raw, err := hex.DecodeString(strings.TrimSpace(peerID))
	if err != nil || len(raw) != 16 {
		return nil, errors.New("无效的收件设备 ID")
	}
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return []HistoryEvent{}, nil
	}
	events, err := rt.service.HistorySentTo(context.Background(), raw, limit)
	if err != nil {
		return nil, err
	}
	out := make([]HistoryEvent, 0, len(events))
	for _, event := range events {
		out = append(out, toHistoryEvent(event))
	}
	return out, nil
}

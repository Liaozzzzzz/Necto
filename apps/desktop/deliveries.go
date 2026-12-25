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
	case localstore.DeliveryExpired:
		return "expired"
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
	byPeer := make(map[string][]localstore.Delivery)
	order := make([]string, 0)
	for _, row := range rows {
		key := string(row.PeerID)
		if _, ok := byPeer[key]; !ok {
			order = append(order, key)
		}
		byPeer[key] = append(byPeer[key], row)
	}
	for _, key := range order {
		group := byPeer[key]
		name := ""
		if peer, peerErr := a.store.GetPeer(ctx, group[0].PeerID); peerErr == nil {
			name = peer.Name
		}
		out = append(out, aggregateDeliveryCopies(hexID(group[0].PeerID), name, group))
	}
	return out, nil
}

// aggregateDeliveryCopies folds the independent group copies for one device
// into the device-level delivery state required by appendix A.3: the device is
// terminal only when every copy is terminal, and a mix of expired and
// successful copies is reported as partially expired.
func aggregateDeliveryCopies(peerID, peerName string, rows []localstore.Delivery) desktopDelivery {
	out := desktopDelivery{PeerID: peerID, PeerName: peerName}
	var queued, sent, expired, failed, rejected, acked, stored, skipped bool
	expiredRows := 0
	for _, row := range rows {
		switch row.State {
		case localstore.DeliveryQueued:
			queued = true
		case localstore.DeliverySent:
			sent = true
		case localstore.DeliveryAcked:
			acked = true
		case localstore.DeliveryStored:
			stored = true
		case localstore.DeliverySkipped:
			skipped = true
		case localstore.DeliveryRejected:
			rejected = true
		case localstore.DeliveryExpired:
			expired = true
			expiredRows++
		case localstore.DeliveryFailed:
			if strings.Contains(strings.ToLower(row.LastError), "expired") {
				expired = true
				expiredRows++
			} else {
				failed = true
			}
		}
		if row.Attempts > out.Attempts {
			out.Attempts = row.Attempts
		}
		if row.NextTryMs > 0 && (out.NextTryMs == 0 || row.NextTryMs < out.NextTryMs) {
			out.NextTryMs = row.NextTryMs
		}
		if row.AckedAtMs > out.AckedAtMs {
			out.AckedAtMs = row.AckedAtMs
		}
		if row.ExpiresAtMs > out.ExpiresAtMs {
			out.ExpiresAtMs = row.ExpiresAtMs
		}
		if out.Reason == "" && row.Reason != "" {
			out.Reason = row.Reason
		}
		if out.LastError == "" && row.LastError != "" {
			out.LastError = row.LastError
		}
	}
	switch {
	case queued:
		out.State = "queued"
	case sent:
		out.State = "sent"
	case expired && expiredRows < len(rows):
		out.State = "partial_expired"
		out.Reason = "部分副本已过期"
	case expired:
		out.State = "expired"
	case failed:
		out.State = "failed"
	case rejected:
		out.State = "rejected"
	case acked:
		out.State = "acked"
	case stored:
		out.State = "stored"
	case skipped:
		out.State = "skipped"
	default:
		out.State = "unknown"
	}
	return out
}

// RetryEventDelivery resets only retryable group copies for one recipient and
// immediately offers the original signed envelope(s) to the hub again.
func (a *DesktopApp) RetryEventDelivery(eventID, peerID string) error {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return errors.New("尚未配对，无法重试投递")
	}
	peer, err := hex.DecodeString(peerID)
	if err != nil || len(peer) != 16 {
		return errors.New("无效的收件设备 ID")
	}
	if err := rt.service.RetryRetryableDelivery(context.Background(), eventID, peer); err != nil {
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

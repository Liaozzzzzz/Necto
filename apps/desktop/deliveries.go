//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"strings"

	"github.com/google/uuid"
	"github.com/liaozzzzzz/necto/core/localstore"
)

// desktopDelivery is one recipient row of a clipboard event's delivery ledger.
// It is read-only UI state: the signed envelope and retry state stay in the
// local store and the service owns all state transitions.
type desktopDelivery struct {
	PeerID   string `json:"peer_id"`
	PeerName string `json:"peer_name"`
	// State uses the same DeliveryOutcome vocabulary and aggregation rules as
	// the Android app's HistoryEntry.deliveryPeers.
	State       string `json:"state"`
	Reason      string `json:"reason,omitempty"`
	UpdatedAtMs int64  `json:"updated_at_ms"`
	RetryCount  int    `json:"retry_count,omitempty"`
	NextTryMs   int64  `json:"next_try_ms,omitempty"`
	AckedAtMs   int64  `json:"acked_at_ms,omitempty"`
	LastError   string `json:"last_error,omitempty"`
	ExpiresAtMs int64  `json:"expires_at_ms,omitempty"`
	// RouteTransport/RouteState are the current best route for this recipient,
	// not a claim that an already-acked envelope must have used it.
	RouteTransport string `json:"route_transport,omitempty"`
	RouteState     string `json:"route_state,omitempty"`
	// LastRouteTransport is the route that most recently produced a valid
	// ClipAck in this session (lan|server); empty before an ack or after restart.
	LastRouteTransport string `json:"last_route_transport,omitempty"`
	// Copies exposes the per-group-copy detail the Android app keeps in
	// deliveryPeers[peer].copies. Both use the same state strings.
	Copies map[string]DesktopDeliveryCopy `json:"copies,omitempty"`
}

// GetEventDeliveries returns the per-recipient ClipAck ledger for one local
// clipboard event so the history detail can show queued/sent/acked/skipped/
// failed/stored state. It returns an empty list when sync has no active service.
func (a *DesktopApp) GetEventDeliveries(eventID string) ([]desktopDelivery, error) {
	rt := a.syncRT.Load()
	ctx := context.Background()
	var rows []localstore.Delivery
	var err error
	if rt != nil && rt.service != nil {
		rows, err = rt.service.EventDeliveries(ctx, eventID)
	} else {
		// Paused isn't the same as no sync state: the durable ledger is still
		// readable, matching the Android app which keeps showing per-peer
		// delivery state while sync is paused.
		u, parseErr := uuid.Parse(eventID)
		if parseErr != nil {
			return nil, parseErr
		}
		rows, err = a.store.DeliveriesForEvent(ctx, u[:])
	}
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
	if devices, devErr := a.GetDevices(); devErr == nil {
		routes := make(map[string][2]string, len(devices))
		for _, device := range devices {
			if device.Local {
				continue
			}
			if transport, state := chooseDeliveryRoute(device.Routes); transport != "" {
				routes[device.DeviceID] = [2]string{transport, state}
			}
		}
		for i := range out {
			if route, ok := routes[out[i].PeerID]; ok {
				out[i].RouteTransport, out[i].RouteState = route[0], route[1]
			}
		}
	}
	if rt != nil && rt.service != nil {
		lastRoutes := rt.service.DeliveryRoutes(eventID)
		for i := range out {
			out[i].LastRouteTransport = lastRoutes[out[i].PeerID]
		}
	}
	return out, nil
}

// clipboardDeliverySummary computes the list-view summary for one clipboard
// event without shipping its full per-peer ledger. The same logical-recipient
// rules are used by the Android projection.
func (a *DesktopApp) clipboardDeliverySummary(
	ctx context.Context,
	eventID string,
) (deliveryListSummary, bool) {
	u, err := uuid.Parse(eventID)
	if err != nil {
		return deliveryListSummary{}, false
	}
	rows, err := a.store.DeliveriesForEvent(ctx, u[:])
	if err != nil || len(rows) == 0 {
		return deliveryListSummary{}, false
	}
	byPeer := make(map[string][]localstore.Delivery)
	for _, row := range rows {
		key := string(row.PeerID)
		byPeer[key] = append(byPeer[key], row)
	}
	peers := make(map[string]DesktopDeliveryPeer, len(byPeer))
	for key, group := range byPeer {
		peer := aggregateDeliveryCopies(hexID(group[0].PeerID), "", group)
		peers[key] = DesktopDeliveryPeer{
			State: peer.State, Reason: peer.Reason,
			UpdatedAtMs: peer.UpdatedAtMs, RetryCount: peer.RetryCount,
			Copies: peer.Copies,
		}
	}
	return aggregateDeliveryPeerSummary(peers), true
}

// historyEventViews adds the lightweight list-view delivery summary to
// clipboard events. Only events with delivery rows pay for an extra query.
func (a *DesktopApp) historyEventViews(
	ctx context.Context,
	events []localstore.Event,
) []HistoryEvent {
	out := make([]HistoryEvent, 0, len(events))
	for _, event := range events {
		view := toHistoryEvent(event)
		if event.SentToDevice {
			if summary, ok := a.clipboardDeliverySummary(ctx, event.ID); ok {
				view.DeliveryState = summary.State
				view.DeliveryReason = summary.Reason
				view.DeliveryTotal = summary.Total
				view.DeliveryDelivered = summary.Delivered
			}
		}
		out = append(out, view)
	}
	return out
}

// chooseDeliveryRoute exposes the best currently-known route for a recipient.
// Connected LAN is preferred over connected server relay, then LAN discovery.
func chooseDeliveryRoute(routes []desktopDeviceRoute) (string, string) {
	for _, route := range routes {
		if route.Transport == "lan" && route.State == "connected" {
			return "lan", "connected"
		}
	}
	for _, route := range routes {
		if route.Transport == "server" && route.State == "connected" {
			return "server", "connected"
		}
	}
	for _, route := range routes {
		if route.Transport == "lan" && route.State == "discovered" {
			return "lan", "discovered"
		}
	}
	return "", ""
}

// aggregateDeliveryCopies folds the independent group copies for one device
// into the device-level delivery state required by appendix A.3: the device is
// terminal only when every copy is terminal, and a mix of expired and
// successful copies is reported as partially expired.
func aggregateDeliveryCopies(peerID, peerName string, rows []localstore.Delivery) desktopDelivery {
	out := desktopDelivery{PeerID: peerID, PeerName: peerName}
	copies := make(map[string]DesktopDeliveryCopy, len(rows))
	for _, row := range rows {
		if row.Attempts > out.RetryCount {
			out.RetryCount = row.Attempts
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
		if row.UpdatedAtMs > out.UpdatedAtMs {
			out.UpdatedAtMs = row.UpdatedAtMs
		}
		copies[hex.EncodeToString(row.GroupID)] = DesktopDeliveryCopy{
			State:       deliveryOutcomeForLocalState(row.State, row.Reason, row.LastError),
			Reason:      row.Reason,
			UpdatedAtMs: row.UpdatedAtMs,
			RetryCount:  row.Attempts,
		}
	}
	out.Copies = copies
	if len(copies) > 0 {
		state, reason := aggregateDeliveryCopyStates(copies)
		out.State = state
		if reason != "" {
			out.Reason = reason
		}
	} else {
		out.State = "skipped"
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
	var events []localstore.Event
	if rt != nil && rt.service != nil {
		events, err = rt.service.HistorySentTo(context.Background(), raw, limit)
	} else {
		ctx := context.Background()
		events, err = a.store.ListEventsSentTo(ctx, raw, limit)
	}
	if err != nil {
		return nil, err
	}
	return a.historyEventViews(context.Background(), events), nil
}

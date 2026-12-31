//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/liaozzzzzz/necto/core/localstore"
)

func (a *DesktopApp) eventDeliveryPeers(eventID string) map[string]DesktopDeliveryPeer {
	u, err := uuid.Parse(eventID)
	if err != nil {
		return nil
	}
	rows, err := a.store.DeliveriesForEvent(context.Background(), u[:])
	if err != nil {
		return nil
	}
	return deliveryPeerViewFromRows(rows)
}

// deliveryOutcomeForLocalState maps the durable local delivery ledger onto the
// Android app's DeliveryOutcome vocabulary. DeliverySent means the hub queue
// accepted the envelope; DeliveryAcked is written only by a verified
// application-level ClipAck (AckApplied), and DeliveryStored by AckStored.
// Both of the latter mean the receiver has the content and match the mobile
// app's `delivered` state.
func deliveryOutcomeForLocalState(state localstore.DeliveryState, reason, lastError string) string {
	switch state {
	case localstore.DeliveryQueued:
		return "pending"
	case localstore.DeliverySent:
		return "sending"
	case localstore.DeliveryAcked, localstore.DeliveryStored:
		return "delivered"
	case localstore.DeliverySkipped:
		return "skipped"
	case localstore.DeliveryExpired:
		return "expired"
	case localstore.DeliveryRejected:
		switch reason {
		case "recipient_declined":
			return "declined"
		case "cancelled":
			return "cancelled"
		}
		return "rejected"
	case localstore.DeliveryFailed:
		if strings.Contains(strings.ToLower(lastError), "expired") {
			return "expired"
		}
		return "failed"
	default:
		return "failed"
	}
}

func fileTargetOutcome(state localstore.FileTargetState, reason string) string {
	normalized := strings.ToLower(strings.TrimSpace(reason))
	switch state {
	case localstore.FileTargetPending:
		return "pending"
	case localstore.FileTargetSending:
		return "sending"
	case localstore.FileTargetDelivered:
		return "delivered"
	case localstore.FileTargetRejected:
		// Same reason normalization as the mobile app's
		// deliveryStateFromReason: a peer cancellation/checksum failure is not
		// a plain rejection even if an older row stored it as one.
		switch {
		case strings.Contains(normalized, "declin"):
			return "declined"
		case normalized == "cancelled" || normalized == "recipient_cancelled":
			return "cancelled"
		case normalized == "checksum_mismatch" || normalized == "storage_full" || normalized == "timeout":
			return "failed"
		}
		return "rejected"
	case localstore.FileTargetCancelled:
		if normalized == "checksum_mismatch" || normalized == "storage_full" || normalized == "timeout" {
			return "failed"
		}
		return "cancelled"
	case localstore.FileTargetFailed:
		// Older rows recorded an explicit FileAccept refusal as failed with
		// prose. Treat it like the current rejected/declined vocabulary.
		if strings.Contains(normalized, "file offer rejected") || strings.Contains(normalized, "receiver rejected") {
			if strings.Contains(normalized, "declin") {
				return "declined"
			}
			return "rejected"
		}
		return "failed"
	default:
		return "failed"
	}
}

// aggregateDeliveryCopyStates uses the same precedence as the mobile app:
// pending, sending, partial/expired, failed, declined, cancelled, rejected,
// all-skipped, delivered, then skipped.
func aggregateDeliveryCopyStates(copies map[string]DesktopDeliveryCopy) (string, string) {
	if len(copies) == 0 {
		return "skipped", ""
	}
	keys := make([]string, 0, len(copies))
	for key := range copies {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	var states []DesktopDeliveryCopy
	for _, key := range keys {
		states = append(states, copies[key])
	}
	var sending, failed, declined, cancelled, rejected, skipped, delivered bool
	expired := 0
	var failedReason, declinedReason, cancelledReason, rejectedReason string
	for _, copy := range states {
		switch copy.State {
		case "", "pending":
			return "pending", ""
		case "sending":
			sending = true
		case "expired":
			expired++
		case "failed":
			failed = true
			if failedReason == "" {
				failedReason = copy.Reason
			}
		case "declined":
			declined = true
			if declinedReason == "" {
				declinedReason = copy.Reason
			}
		case "cancelled":
			cancelled = true
			if cancelledReason == "" {
				cancelledReason = copy.Reason
			}
		case "rejected":
			rejected = true
			if rejectedReason == "" {
				rejectedReason = copy.Reason
			}
		case "skipped":
			skipped = true
		case "delivered":
			delivered = true
		}
	}
	if sending {
		return "sending", ""
	}
	if expired > 0 && expired < len(states) {
		return "partial_expired", "partial_expired"
	}
	if expired > 0 {
		return "expired", "delivery_expired"
	}
	if failed {
		return "failed", failedReason
	}
	if declined {
		return "declined", declinedReason
	}
	if cancelled {
		return "cancelled", cancelledReason
	}
	if rejected {
		return "rejected", rejectedReason
	}
	if skipped && !delivered {
		return "skipped", ""
	}
	if delivered {
		return "delivered", ""
	}
	return "skipped", ""
}

func finishDeliveryPeerAggregate(peer DesktopDeliveryPeer) DesktopDeliveryPeer {
	state, reason := aggregateDeliveryCopyStates(peer.Copies)
	peer.State, peer.Reason = state, reason
	for _, copyState := range peer.Copies {
		if copyState.RetryCount > peer.RetryCount {
			peer.RetryCount = copyState.RetryCount
		}
		if copyState.UpdatedAtMs > peer.UpdatedAtMs {
			peer.UpdatedAtMs = copyState.UpdatedAtMs
		}
	}
	return peer
}

// aggregateFileDeliveryCopyStates applies the file-specific recipient rule:
// copies in different groups are redundant fallback routes, not independent
// deliverables. Any delivered copy wins; otherwise active work stays active.
func aggregateFileDeliveryCopyStates(copies map[string]DesktopDeliveryCopy) (string, string) {
	if len(copies) == 0 {
		return "skipped", ""
	}
	keys := make([]string, 0, len(copies))
	for key := range copies {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	sending := false
	for _, key := range keys {
		switch copies[key].State {
		case "delivered":
			return "delivered", ""
		case "sending":
			sending = true
		}
	}
	if sending {
		return "sending", ""
	}
	return aggregateDeliveryCopyStates(copies)
}

func finishFileDeliveryPeerAggregate(peer DesktopDeliveryPeer) DesktopDeliveryPeer {
	peer.State, peer.Reason = aggregateFileDeliveryCopyStates(peer.Copies)
	for _, copyState := range peer.Copies {
		if copyState.RetryCount > peer.RetryCount {
			peer.RetryCount = copyState.RetryCount
		}
		if copyState.UpdatedAtMs > peer.UpdatedAtMs {
			peer.UpdatedAtMs = copyState.UpdatedAtMs
		}
	}
	return peer
}

// aggregateFileDeliveryTargets is the item-level outgoing summary. Targets
// are already one per logical recipient (never one per group copy).
func aggregateFileDeliveryTargets(targets []DesktopFileTarget) (string, string) {
	if len(targets) == 0 {
		return "", ""
	}
	copies := make(map[string]DesktopDeliveryCopy, len(targets))
	delivered, sending, pending := 0, 0, 0
	for index, target := range targets {
		key := target.PeerID
		if key == "" {
			key = hex.EncodeToString([]byte{byte(index)})
		}
		copies[key] = DesktopDeliveryCopy{State: target.State, Reason: target.Reason}
		switch target.State {
		case "delivered":
			delivered++
		case "sending":
			sending++
		case "pending":
			pending++
		}
	}
	if sending > 0 {
		return "sending", ""
	}
	if pending > 0 {
		return "pending", ""
	}
	if delivered == len(targets) {
		return "delivered", ""
	}
	if delivered > 0 {
		return "partial_delivered", ""
	}
	return aggregateDeliveryCopyStates(copies)
}

// aggregateDeliveryPeersState mirrors the mobile app's aggregateDelivery:
// flatten every peer's group copies, then apply the shared precedence.
func aggregateDeliveryPeersState(peers map[string]DesktopDeliveryPeer) (string, string) {
	if len(peers) == 0 {
		return "", ""
	}
	flattened := make(map[string]DesktopDeliveryCopy)
	for peerKey, peer := range peers {
		if len(peer.Copies) > 0 {
			for groupKey, copyState := range peer.Copies {
				flattened[peerKey+":"+groupKey] = copyState
			}
		} else {
			flattened[peerKey] = DesktopDeliveryCopy{
				State: peer.State, Reason: peer.Reason,
				UpdatedAtMs: peer.UpdatedAtMs, RetryCount: peer.RetryCount,
			}
		}
	}
	return aggregateDeliveryCopyStates(flattened)
}

func deliveryPeerViewFromRows(rows []localstore.Delivery) map[string]DesktopDeliveryPeer {
	out := make(map[string]DesktopDeliveryPeer)
	for _, row := range rows {
		peerKey := hex.EncodeToString(row.PeerID)
		entry := out[peerKey]
		if entry.Copies == nil {
			entry.Copies = make(map[string]DesktopDeliveryCopy)
		}
		entry.Copies[hex.EncodeToString(row.GroupID)] = DesktopDeliveryCopy{
			State:       deliveryOutcomeForLocalState(row.State, row.Reason, row.LastError),
			Reason:      row.Reason,
			UpdatedAtMs: row.UpdatedAtMs,
			RetryCount:  row.Attempts,
		}
		out[peerKey] = entry
	}
	for key, entry := range out {
		out[key] = finishDeliveryPeerAggregate(entry)
	}
	return out
}

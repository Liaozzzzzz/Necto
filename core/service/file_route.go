package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"time"

	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

type lanAttemptResult uint8

const (
	// lanAttemptNeedsHub means the target may be offered on the shared hub
	// queue now. A local-only group never uses this result.
	lanAttemptNeedsHub lanAttemptResult = iota
	// lanAttemptDone means the target is terminal (delivered/rejected/failed)
	// or intentionally waiting for a later LAN retry; no hub offer is needed.
	lanAttemptDone
)

// scheduleLocalLANWait wakes a local-pair target again when discovery has no
// LAN address yet. Local groups have no hub route; without a positive
// next_try_ms the due-only ticker would skip the pending row forever.
func (s *Service) scheduleLocalLANWait(ctx context.Context, target localstore.FileTarget, nowMs int64) bool {
	interval := s.fileRetry.Milliseconds()
	if interval <= 0 {
		interval = 2000
	}
	_, _ = s.store.SetFileTargetRoute(ctx, target.TransferID, target.PeerID, target.Route,
		target.RouteEpoch+1, nowMs+interval, "lan_candidate_missing", nowMs)
	return true
}

// tryPreparedFileLAN tries the identity-pinned direct route for each target
// that currently has a discovered LAN candidate. Only targets that still
// need the hub are returned.
func (s *Service) tryPreparedFileLAN(ctx context.Context, keyID string, gc *GroupContext,
	out *outgoingFile, recipients [][]byte) [][]byte {
	if out == nil || s.lanFileEndpoint == nil {
		return recipients
	}
	remaining := make([][]byte, 0, len(recipients))
	for _, peerID := range recipients {
		endpoint := s.lanFileEndpoint(peerID)
		if endpoint == "" {
			remaining = append(remaining, append([]byte(nil), peerID...))
			continue
		}
		if s.sendPreparedFileLAN(ctx, keyID, gc, out, peerID, endpoint) == lanAttemptNeedsHub {
			remaining = append(remaining, append([]byte(nil), peerID...))
		}
	}
	return remaining
}

// sendPreparedFileLAN attempts one target over the already authenticated
// direct QUIC path. The transfer id, manifest, file key and chunk ciphertext
// are the same ones the hub route would use. Any recoverable failure records
// the retry budget and marks the target for shared-group hub fallback.
func (s *Service) sendPreparedFileLAN(ctx context.Context, keyID string, gc *GroupContext,
	out *outgoingFile, peerID []byte, endpoint string) lanAttemptResult {
	transferID := out.record.TransferID
	target, err := s.store.GetFileTarget(ctx, transferID, peerID)
	if err != nil || target.State.Terminal() {
		return lanAttemptDone
	}
	attemptCtx, cancelAttempt := context.WithCancel(ctx)
	attempt := s.registerLANAttemptCancel(keyID, peerID, cancelAttempt)
	defer func() {
		s.unregisterLANAttemptCancel(keyID, peerID, attempt)
		cancelAttempt()
	}()
	nowMs := s.now().UnixMilli()
	routeEpoch := target.RouteEpoch + 1
	changed, err := s.store.SetFileTargetRoute(ctx, transferID, peerID, "lan", routeEpoch, 0, "", nowMs)
	if err != nil || !changed {
		return lanAttemptDone
	}
	target.Route, target.RouteEpoch = "lan", routeEpoch
	target.State = localstore.FileTargetSending
	s.setOutgoingFileTarget(ctx, keyID, peerID, localstore.FileTargetSending, "")
	shared := gc.Kind == localstore.GroupShared
	failRecoverable := func(reason string) lanAttemptResult {
		if current, getErr := s.store.GetFileTarget(ctx, transferID, peerID); getErr == nil && current.State.Terminal() {
			return lanAttemptDone
		}
		return s.recoverFailedLANAttempt(ctx, keyID, transferID, peerID, gc, target, reason, shared)
	}
	failTerminal := func(reason string) lanAttemptResult {
		if current, getErr := s.store.GetFileTarget(ctx, transferID, peerID); getErr == nil && current.State.Terminal() {
			return lanAttemptDone
		}
		s.setOutgoingFileTarget(ctx, keyID, peerID, localstore.FileTargetFailed, reason)
		s.settleOutgoingFileTargets(ctx, keyID)
		return lanAttemptDone
	}

	peer, err := s.store.GetPeer(ctx, peerID)
	if err != nil || peer.State != localstore.PeerActive {
		return failRecoverable("lan_peer_unavailable")
	}
	epoch := out.prepared.Manifest.Epoch
	key, err := s.keys.GroupKey(gc.ID, epoch)
	if err != nil {
		// A rotated epoch invalidates the old group envelope authorization.
		// Never silently fall back with stale control keys.
		return failTerminal("epoch_rotated")
	}
	defer corecrypto.Wipe(key)

	dialCtx, cancelDial := context.WithTimeout(attemptCtx, 2*time.Second)
	client, err := dialLANFileClient(dialCtx, s.identity, peer, endpoint)
	cancelDial()
	if err != nil {
		return failRecoverable("lan_unreachable")
	}
	defer func() { _ = client.Close() }()

	offerBody, err := out.prepared.Offer.Encode()
	if err != nil {
		return failTerminal("invalid_offer")
	}
	if err := s.lanSendFileEnvelope(attemptCtx, client, peer, gc.ID, epoch, key,
		protocol.MsgFileOffer, offerBody, transferID); err != nil {
		return failRecoverable("lan_send_failed")
	}
	// Read control replies concurrently with streaming: the receiver may send
	// FileCancel(Rejected) (the App user declining) while we are still writing
	// chunks, and that terminal decision must stop the attempt immediately.
	inbox := newLANFileInbox(client, peer, key, transferID)
	accept, err := inbox.waitAccept(attemptCtx, 5*time.Second)
	if err != nil {
		if result, ok := s.handleLANPeerCancel(ctx, keyID, peerID, err); ok {
			return result
		}
		return failRecoverable("lan_accept_timeout")
	}
	if accept.NeedManifest {
		follow, ferr := out.prepared.ManifestOffer()
		if ferr != nil {
			return failTerminal("invalid_manifest")
		}
		body, ferr := follow.Encode()
		if ferr != nil {
			return failTerminal("invalid_manifest")
		}
		if err := s.lanSendFileEnvelope(attemptCtx, client, peer, gc.ID, epoch, key,
			protocol.MsgFileOffer, body, transferID); err != nil {
			return failRecoverable("lan_send_failed")
		}
		accept, err = inbox.waitAccept(attemptCtx, 5*time.Second)
		if err != nil {
			if result, ok := s.handleLANPeerCancel(ctx, keyID, peerID, err); ok {
				return result
			}
			return failRecoverable("lan_accept_timeout")
		}
		if accept.NeedManifest {
			return failRecoverable("lan_manifest_loop")
		}
	}
	if !accept.Accept {
		reasonText := "rejected"
		if accept.Reason != nil && *accept.Reason != "" {
			reasonText = *accept.Reason
		}
		targetState, reason := fileAcceptRejectionOutcome(reasonText)
		s.setOutgoingFileTarget(ctx, keyID, peerID, targetState, reason)
		s.settleOutgoingFileTargets(ctx, keyID)
		// A deliberate FileAccept(false) is terminal and must never fall
		// through to hub.
		return lanAttemptDone
	}

	nowMs = s.now().UnixMilli()
	s.filesMu.Lock()
	if out.record.AcceptedAtMs == 0 {
		out.record.AcceptedAtMs = nowMs
		out.record.UpdatedAtMs = nowMs
	}
	record := out.record
	s.filesMu.Unlock()
	if err := s.saveTransfer(ctx, record); err != nil {
		return failRecoverable("ledger_error")
	}

	have := make(map[string]struct{}, len(accept.Have))
	for _, id := range accept.Have {
		have[string(id)] = struct{}{}
	}
	var haveBytes int64
	for _, ref := range out.prepared.Manifest.Chunks {
		if _, ok := have[string(ref.ChunkID)]; ok {
			haveBytes += int64(ref.PlainLen)
		}
	}
	targetSentBytes := target.BytesDone
	maxBytes := int64(out.record.Size)
	if maxBytes > 0 && targetSentBytes > maxBytes {
		targetSentBytes = maxBytes
	}
	if haveBytes > targetSentBytes {
		targetSentBytes = haveBytes
		if maxBytes > 0 && targetSentBytes > maxBytes {
			targetSentBytes = maxBytes
		}
		if err := s.setOutgoingFileTargetProgress(ctx, transferID, peerID, targetSentBytes); err != nil {
			return failRecoverable("ledger_error")
		}
	}
	sentBytes := out.record.BytesDone
	if maxBytes > 0 && sentBytes > maxBytes {
		sentBytes = maxBytes
	}
	if haveBytes > sentBytes {
		sentBytes = haveBytes
		if err := s.setOutgoingProgress(ctx, keyID, out, sentBytes); err != nil {
			return failRecoverable("ledger_error")
		}
	}
	for i, ref := range out.prepared.Manifest.Chunks {
		if pollErr := inbox.poll(); pollErr != nil {
			if result, ok := s.handleLANPeerCancel(ctx, keyID, peerID, pollErr); ok {
				return result
			}
			return failRecoverable("lan_stream_interrupted")
		}
		if current, getErr := s.store.GetFileTarget(ctx, transferID, peerID); getErr == nil && current.State.Terminal() {
			return lanAttemptDone
		}
		if _, ok := have[string(ref.ChunkID)]; ok {
			continue
		}
		ciphertext, err := s.chunks.Get(ref.ChunkID)
		if err != nil {
			return failTerminal("source_missing")
		}
		cf := transfer.ChunkFrame{
			TransferID: bytes.Clone(transferID), Index: uint32(i),
			Offset: ref.Offset, ChunkLen: uint32(len(ciphertext)), Chunk: ciphertext,
		}
		body, err := cf.Encode()
		if err != nil {
			return failTerminal("invalid_chunk")
		}
		if err := sendLANChunkWithProgress(attemptCtx, client, body); err != nil {
			if pollErr := inbox.poll(); pollErr != nil {
				if result, ok := s.handleLANPeerCancel(ctx, keyID, peerID, pollErr); ok {
					return result
				}
			}
			return failRecoverable("lan_stream_interrupted")
		}
		sentBytes += int64(ref.PlainLen)
		if maxBytes := int64(out.record.Size); sentBytes > maxBytes {
			sentBytes = maxBytes
		}
		if err := s.setOutgoingProgress(ctx, keyID, out, sentBytes); err != nil {
			return failRecoverable("ledger_error")
		}
		targetSentBytes += int64(ref.PlainLen)
		if maxBytes > 0 && targetSentBytes > maxBytes {
			targetSentBytes = maxBytes
		}
		if err := s.setOutgoingFileTargetProgress(ctx, transferID, peerID, targetSentBytes); err != nil {
			return failRecoverable("ledger_error")
		}
		_ = s.store.TouchChunkRefs(ctx, transferID, [][]byte{ref.ChunkID}, s.now().UnixMilli())
	}
	done, err := inbox.waitDone(attemptCtx, 15*time.Second)
	if err != nil {
		if result, ok := s.handleLANPeerCancel(ctx, keyID, peerID, err); ok {
			return result
		}
		return failRecoverable("lan_stream_interrupted")
	}
	if !done.OK {
		reason := "receiver_failed"
		if done.Reason != nil && *done.Reason != "" {
			reason = *done.Reason
		}
		return failTerminal(reason)
	}
	if err := s.setOutgoingFileTargetProgress(ctx, transferID, peerID, int64(out.record.Size)); err != nil {
		return failRecoverable("ledger_error")
	}
	s.setOutgoingFileTarget(ctx, keyID, peerID, localstore.FileTargetDelivered, "")
	s.settleOutgoingFileTargets(ctx, keyID)
	return lanAttemptDone
}

// handleLANPeerCancel maps a peer FileCancel read on the LAN file session to
// the terminal per-recipient outcome. A FileCancel(Rejected) is a deliberate
// decline; it must not be retried or fall back to the hub.
func (s *Service) handleLANPeerCancel(ctx context.Context, keyID string, peerID []byte, err error) (lanAttemptResult, bool) {
	var cancelErr *lanFileCancelError
	if !errors.As(err, &cancelErr) {
		return lanAttemptDone, false
	}
	targetState, reason := fileCancelTargetOutcome(cancelErr.Reason)
	s.setOutgoingFileTarget(ctx, keyID, peerID, targetState, reason)
	s.settleOutgoingFileTargets(ctx, keyID)
	return lanAttemptDone, true
}

// sendLANChunkWithProgress bounds a blocked QUIC write by the unified
// 15-second no-progress budget. The receiver sends FileDone only after the
// complete file; there is no per-chunk application ack on this path.
func sendLANChunkWithProgress(ctx context.Context, client lanFileClient, body []byte) error {
	done := make(chan error, 1)
	go func() { done <- client.SendChunkFrame(body) }()
	timer := time.NewTimer(15 * time.Second)
	defer timer.Stop()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		_ = client.Close()
		return errors.New("service: LAN file chunk made no progress for 15s")
	}
}

type lanAttemptHandle struct {
	cancel context.CancelFunc
}

func (s *Service) registerLANAttemptCancel(keyID string, peerID []byte, cancel context.CancelFunc) *lanAttemptHandle {
	handle := &lanAttemptHandle{cancel: cancel}
	s.filesMu.Lock()
	if out := s.outgoingFiles[keyID]; out != nil {
		if out.lanCancels == nil {
			out.lanCancels = make(map[string]*lanAttemptHandle)
		}
		out.lanCancels[string(peerID)] = handle
	}
	s.filesMu.Unlock()
	return handle
}

func (s *Service) unregisterLANAttemptCancel(keyID string, peerID []byte, handle *lanAttemptHandle) {
	s.filesMu.Lock()
	if out := s.outgoingFiles[keyID]; out != nil && out.lanCancels[string(peerID)] == handle {
		delete(out.lanCancels, string(peerID))
	}
	s.filesMu.Unlock()
}

// cancelLANAttempt stops the active coordinated LAN upload for one target.
// A terminal FileCancel must prevent further chunks being written; the
// attempt goroutine still returns through its normal cleanup path.
func (s *Service) cancelLANAttempt(keyID string, peerID []byte) {
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	var handle *lanAttemptHandle
	if out != nil {
		handle = out.lanCancels[string(peerID)]
	}
	s.filesMu.Unlock()
	if handle != nil {
		handle.cancel()
	}
}

// retryDuePreparedFileTargets resumes non-terminal targets from the durable
// ledger. dueOnly=false is used on reconnect/startup and includes immediately
// eligible rows; the periodic ticker passes true so it only wakes rows whose
// next_try_ms has arrived.
func (s *Service) retryDuePreparedFileTargets(ctx context.Context, dueOnly bool) {
	nowMs := s.now().UnixMilli()
	changed := false
	targets, err := s.store.ListDueFileTargets(ctx, nowMs, dueOnly, 500)
	if err != nil {
		return
	}
	for _, target := range targets {
		if target.State.Terminal() {
			continue
		}
		func() {
			if !s.tryAcquireOutgoingFileSlot() {
				// Leave the due row for a later tick; do not block incoming
				// file maintenance on a full outgoing send window.
				if target.NextTryMs == 0 {
					nextTry := s.now().UnixMilli() + 2000
					if _, err := s.store.SetFileTargetRoute(ctx, target.TransferID, target.PeerID,
						target.Route, target.RouteEpoch, nextTry, target.LastError, s.now().UnixMilli()); err == nil {
						changed = true
					}
				}
				return
			}
			defer s.releaseOutgoingFileSlot()
			if target.State.Terminal() {
				return
			}
			if target.State.Terminal() {
				return
			}
			keyID := fmt.Sprintf("%x", target.TransferID)
			s.filesMu.Lock()
			out := s.outgoingFiles[keyID]
			s.filesMu.Unlock()
			if out == nil {
				restored, restoreErr := s.restoreOutgoingForRetry(ctx, target.TransferID)
				if restoreErr != nil {
					return
				}
				out = restored
			}
			gc, ok := s.groupContext(out.record.GroupID)
			if !ok {
				return
			}
			shared := gc.Kind == localstore.GroupShared
			route := target.Route
			if route == "" {
				if s.lanFileEndpoint != nil {
					if endpoint := s.lanFileEndpoint(target.PeerID); endpoint != "" {
						route = "lan"
					} else if shared {
						route = "hub"
					}
				} else if shared {
					route = "hub"
				}
			}
			if route == "lan" {
				endpoint := ""
				if s.lanFileEndpoint != nil {
					endpoint = s.lanFileEndpoint(target.PeerID)
				}
				if endpoint != "" {
					if s.sendPreparedFileLAN(ctx, keyID, gc, out, target.PeerID, endpoint) != lanAttemptNeedsHub {
						return
					}
					// A recoverable LAN failure has already consumed one retry
					// unit and moved the target to route=hub.
					if reloaded, getErr := s.store.GetFileTarget(ctx, target.TransferID, target.PeerID); getErr == nil {
						target = reloaded
					} else {
						return
					}
				} else if shared {
					_, _ = s.store.SetFileTargetRoute(ctx, target.TransferID, target.PeerID, "hub",
						target.RouteEpoch+1, 0, "lan_unavailable", nowMs)
					changed = true
					target.Route = "hub"
					target.RouteEpoch++
				} else {
					// Local groups wait for a direct LAN candidate. No hub.
					changed = s.scheduleLocalLANWait(ctx, target, nowMs) || changed
					return
				}
			}
			if route == "" && !shared {
				// No LAN discovery candidate for this local-pair recipient yet.
				// Keep it pending but due soon so the next tick can use the
				// address once discovery catches up.
				changed = s.scheduleLocalLANWait(ctx, target, nowMs) || changed
				return
			}
			if target.Route != "hub" || !shared {
				return
			}
			client := s.currentHubClient()
			if client == nil {
				// Waiting for connectivity does not spend retry budget; wake on
				// the next normal tick or reconnect.
				_, _ = s.store.SetFileTargetRoute(ctx, target.TransferID, target.PeerID, "hub",
					target.RouteEpoch+1, nowMs+2000, "hub_offline", nowMs)
				changed = true
				return
			}
			offerBody, err := out.prepared.Offer.Encode()
			if err != nil {
				return
			}
			if out.record.UploadPolicy == "eager" {
				if err := s.uploadOutgoing(ctx, client, keyID); err != nil && !errors.Is(err, errOutgoingGone) {
					s.logger.Debug("retry eager file upload failed", "transfer_id", keyID, "error", err)
					_, _ = s.store.SetFileTargetRoute(ctx, target.TransferID, target.PeerID, "hub",
						target.RouteEpoch+1, nowMs+2000, "hub_offline", nowMs)
					changed = true
					return
				}
			}
			_, _ = s.store.SetFileTargetRoute(ctx, target.TransferID, target.PeerID, "hub",
				target.RouteEpoch+1, 0, "", nowMs)
			changed = true
			if err := s.sendFileEnvelopeToGroup(ctx, out.record.GroupID,
				[][]byte{append([]byte(nil), target.PeerID...)}, protocol.MsgFileOffer,
				offerBody, "file", target.TransferID); err != nil {
				_, _ = s.store.SetFileTargetRoute(ctx, target.TransferID, target.PeerID, "hub",
					target.RouteEpoch+2, nowMs+2000, "hub_offline", nowMs)
				changed = true
				return
			}
			s.setOutgoingFileTarget(ctx, keyID, target.PeerID, localstore.FileTargetSending, "")
		}()
	}

	if changed && s.onTransferChanged != nil {
		s.onTransferChanged()
	}
}

// expireStaleFileTargets applies the shared sliding TTL to outgoing targets.
// Expiry is a terminal failed(reason=expired), not a new state; if it was the
// last non-terminal target of the group copy, the transfer settles as failed.
func (s *Service) expireStaleFileTargets(ctx context.Context) {
	nowMs := s.now().UnixMilli()
	cutoff := nowMs - s.fileTargetTTL.Milliseconds()
	if cutoff <= 0 {
		return
	}
	expired, err := s.store.ExpireFileTargets(ctx, cutoff, nowMs)
	if err != nil || expired == 0 {
		return
	}
	rows, err := s.store.ListTransfers(ctx, true, 1000)
	if err != nil {
		return
	}
	for _, row := range rows {
		if row.Direction == localstore.TransferOut {
			s.settleOutgoingFileTargets(ctx, fmt.Sprintf("%x", row.TransferID))
		}
	}
	if s.onTransferChanged != nil {
		s.onTransferChanged()
	}
}

// recoverFailedLANAttempt consumes one retry unit and marks a shared target
// for hub fallback. Local-group targets stay on LAN and are not handed to hub.
func (s *Service) recoverFailedLANAttempt(ctx context.Context, keyID string, transferID, peerID []byte,
	gc *GroupContext, target localstore.FileTarget, reason string, shared bool) lanAttemptResult {
	if ctx.Err() != nil {
		ctx = context.WithoutCancel(ctx)
	}
	nowMs := s.now().UnixMilli()
	updated, _, changed, err := s.applyFileTargetEvent(ctx, target, transfer.TargetEvent{
		Type: transfer.EventLANRecoverable, RouteEpoch: target.RouteEpoch,
		NowMs: nowMs, Reason: reason, SharedGroup: shared,
	})
	if err != nil || !changed {
		return lanAttemptDone
	}
	if updated.State == localstore.FileTargetFailed {
		s.settleOutgoingFileTargets(ctx, keyID)
		return lanAttemptDone
	}
	if shared {
		// The LAN FileAccept must not make the hub lazy ticker upload before a
		// hub target has actually accepted and reported its Have set. Reset the
		// transfer-level acceptance marker while the fallback Offer is pending.
		s.filesMu.Lock()
		cur := s.outgoingFiles[keyID]
		var acceptedReset localstore.Transfer
		reset := false
		if cur != nil && cur.record.AcceptedAtMs != 0 {
			cur.record.AcceptedAtMs = 0
			cur.record.UpdatedAtMs = nowMs
			acceptedReset = cur.record
			reset = true
		}
		s.filesMu.Unlock()
		if reset {
			_ = s.saveTransfer(ctx, acceptedReset)
		}
	}
	if s.onTransferChanged != nil {
		s.onTransferChanged()
	}
	if shared {
		return lanAttemptNeedsHub
	}
	return lanAttemptDone
}

// deferFailedHubAttempts keeps recoverable hub failures in non-terminal
// pending/sending state, persists the per-target backoff, and lets the normal
// reconnect/ticker path retry the same transfer. It does not fall back from a
// terminal FileAccept(false) or receiver-reported terminal error.
func (s *Service) deferFailedHubAttempts(ctx context.Context, transferID []byte, peers [][]byte, reason string) {
	if ctx.Err() != nil {
		ctx = context.WithoutCancel(ctx)
	}
	nowMs := s.now().UnixMilli()
	for _, peerID := range peers {
		target, err := s.store.GetFileTarget(ctx, transferID, peerID)
		if err != nil || target.State.Terminal() {
			continue
		}
		updated, _, changed, err := s.applyFileTargetEvent(ctx, target, transfer.TargetEvent{
			Type: transfer.EventHubRecoverable, RouteEpoch: target.RouteEpoch,
			NowMs: nowMs, Reason: reason, SharedGroup: true,
		})
		if err != nil || !changed || updated.State == localstore.FileTargetFailed {
			_ = s.settleOutgoingFileTargets(ctx, fmt.Sprintf("%x", transferID))
			continue
		}
	}
	if s.onTransferChanged != nil {
		s.onTransferChanged()
	}
}

package service

import (
	"context"
	"encoding/hex"
	"errors"
	"strings"

	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func fileTargetStateForTransfer(state localstore.TransferState) localstore.FileTargetState {
	switch state {
	case localstore.TransferDone:
		return localstore.FileTargetDelivered
	case localstore.TransferRejected:
		return localstore.FileTargetRejected
	case localstore.TransferCancelled:
		return localstore.FileTargetCancelled
	default:
		return localstore.FileTargetFailed
	}
}

// transferStateForFileTarget is the inverse of fileTargetStateForTransfer for
// settling a transfer after all of its recipients are terminal.
func transferStateForFileTarget(state localstore.FileTargetState) localstore.TransferState {
	switch state {
	case localstore.FileTargetDelivered:
		return localstore.TransferDone
	case localstore.FileTargetRejected:
		return localstore.TransferRejected
	case localstore.FileTargetCancelled:
		return localstore.TransferCancelled
	default:
		return localstore.TransferFailed
	}
}

// settleOutgoingFileTargets finishes a transfer copy only after every
// recipient has reached a terminal state. While one recipient is still
// pending/sending the transfer row stays active, matching the mobile app's
// per-device view.
func (s *Service) settleOutgoingFileTargets(ctx context.Context, keyID string) bool {
	transferID, err := hex.DecodeString(keyID)
	if err != nil || len(transferID) != 16 {
		return false
	}
	targets, err := s.store.ListFileTargets(ctx, transferID)
	if err != nil || len(targets) == 0 {
		return false
	}
	for _, target := range targets {
		if !target.State.Terminal() {
			return false
		}
	}
	final, reason := aggregateFileTargetState(targets)
	var cause error
	if reason != "" && final != localstore.TransferDone {
		cause = errors.New(reason)
	}
	s.finishOutgoingTransfer(ctx, keyID, final, nil, nil, cause)
	return true
}

func (s *Service) setOutgoingFileTarget(ctx context.Context, keyID string, peerID []byte, state localstore.FileTargetState, reason string) {
	transferID, err := hex.DecodeString(keyID)
	if err != nil || len(transferID) != 16 {
		return
	}
	changed, err := s.store.SetFileTargetState(ctx, transferID, peerID, state, reason, s.now().UnixMilli())
	if err == nil && changed && s.onTransferChanged != nil {
		s.onTransferChanged()
	}
}

func (s *Service) hasFileTargets(ctx context.Context, keyID string) bool {
	transferID, err := hex.DecodeString(keyID)
	if err != nil || len(transferID) != 16 {
		return false
	}
	targets, err := s.store.ListFileTargets(ctx, transferID)
	return err == nil && len(targets) > 0
}

// applyFileTargetEvent is the PC adapter for the shared target reducer. The
// reducer decides the next state/route/retry fields; localstore then commits
// the whole row with a state+route_epoch CAS.
func (s *Service) applyFileTargetEvent(ctx context.Context, target localstore.FileTarget,
	event transfer.TargetEvent) (localstore.FileTarget, transfer.TargetAction, bool, error) {
	if event.NowMs <= 0 {
		event.NowMs = s.now().UnixMilli()
	}
	// Use the freshest durable row: a late FileCancel / FileDone may already
	// have moved this target to a terminal state while the LAN attempt was
	// streaming. The CAS below still rejects a stale write if the row changes
	// again between this read and the UPDATE.
	if fresh, err := s.store.GetFileTarget(ctx, target.TransferID, target.PeerID); err == nil {
		target = fresh
	}
	current := transfer.TargetRouteState{
		State:            transferTargetState(target.State),
		RetryCount:       target.RetryCount,
		RetryBudget:      target.RetryBudget,
		Route:            transfer.TargetRoute(target.Route),
		RouteEpoch:       target.RouteEpoch,
		NextTryMs:        target.NextTryMs,
		LastError:        target.LastError,
		Reason:           target.Reason,
		LastProgressAtMs: target.LastProgressAtMs,
	}
	next, action := transfer.ApplyTargetEvent(current, event, transfer.TargetPolicy{
		RetryBudget: target.RetryBudget,
		Backoff:     transfer.DefaultTargetPolicy().Backoff,
	})
	if next == current {
		// Terminal absorption, a stale route_epoch event or a duplicate
		// transition: nothing the reducer owns changed, so do not rewrite the
		// row (an unconditional UPDATE would report rows affected and make the
		// caller believe a late event still moved the target).
		return target, action, false, nil
	}
	row := target
	row.State = localTargetState(next.State)
	row.RetryCount = next.RetryCount
	row.RetryBudget = next.RetryBudget
	row.Reason = next.Reason
	row.Route = string(next.Route)
	row.RouteEpoch = next.RouteEpoch
	row.NextTryMs = next.NextTryMs
	row.LastError = next.LastError
	row.LastProgressAtMs = next.LastProgressAtMs
	changed, err := s.store.ApplyFileTargetTransition(ctx, target.TransferID, target.PeerID,
		target.State, target.RouteEpoch, row, event.NowMs)
	return row, action, changed, err
}

func transferTargetState(state localstore.FileTargetState) transfer.TargetState {
	switch state {
	case localstore.FileTargetPending:
		return transfer.TargetPending
	case localstore.FileTargetSending:
		return transfer.TargetSending
	case localstore.FileTargetDelivered:
		return transfer.TargetDelivered
	case localstore.FileTargetRejected:
		return transfer.TargetRejected
	case localstore.FileTargetFailed:
		return transfer.TargetFailed
	case localstore.FileTargetCancelled:
		return transfer.TargetCancelled
	default:
		return transfer.TargetPending
	}
}

func localTargetState(state transfer.TargetState) localstore.FileTargetState {
	switch state {
	case transfer.TargetPending:
		return localstore.FileTargetPending
	case transfer.TargetSending:
		return localstore.FileTargetSending
	case transfer.TargetDelivered:
		return localstore.FileTargetDelivered
	case transfer.TargetRejected:
		return localstore.FileTargetRejected
	case transfer.TargetFailed:
		return localstore.FileTargetFailed
	case transfer.TargetCancelled:
		return localstore.FileTargetCancelled
	default:
		return localstore.FileTargetPending
	}
}

// aggregateFileTargetState mirrors the mobile app's terminal precedence for
// one transfer copy. A copy is only complete when every recipient is
// terminal; the row summary must not let an arbitrary recipient's state win
// based on list order.
func aggregateFileTargetState(targets []localstore.FileTarget) (localstore.TransferState, string) {
	outcomes := make([]transfer.TargetOutcome, 0, len(targets))
	for _, target := range targets {
		outcomes = append(outcomes, transfer.TargetOutcome{
			State: transferTargetState(target.State), Reason: target.Reason,
		})
	}
	state, reason, err := transfer.AggregateTargetOutcomes(outcomes)
	if err != nil {
		return localstore.TransferFailed, err.Error()
	}
	switch state {
	case transfer.TargetSending:
		return localstore.TransferActive, ""
	case transfer.TargetFailed:
		return localstore.TransferFailed, reason
	case transfer.TargetRejected:
		return localstore.TransferRejected, reason
	case transfer.TargetCancelled:
		return localstore.TransferCancelled, reason
	default:
		return localstore.TransferDone, reason
	}
}

// fileAcceptRejectionOutcome maps a receiver's FileAccept(false) reason to the
// same per-recipient vocabulary and stable tokens the mobile app persists.
// An explicit FileAccept rejection is a terminal rejection: "failed" is
// reserved for local transport/storage errors, not a receiver saying no.
func fileAcceptRejectionOutcome(reason string) (localstore.FileTargetState, string) {
	original := strings.TrimSpace(reason)
	lower := strings.ToLower(original)
	switch {
	case strings.Contains(lower, "declin"):
		return localstore.FileTargetRejected, "recipient_declined"
	case strings.HasPrefix(lower, protocol.RejectReasonReceiveDisabled):
		return localstore.FileTargetRejected, original
	case strings.HasPrefix(lower, protocol.RejectReasonCatchUpDisabled):
		return localstore.FileTargetRejected, protocol.RejectReasonCatchUpDisabled
	case strings.HasPrefix(lower, protocol.RejectReasonRecipientGone):
		return localstore.FileTargetRejected, protocol.RejectReasonRecipientGone
	case strings.Contains(lower, "too large"):
		return localstore.FileTargetRejected, "file_too_large"
	case strings.Contains(lower, "storage_full"):
		return localstore.FileTargetFailed, "storage_full"
	case strings.Contains(lower, "epoch mismatch"):
		return localstore.FileTargetFailed, "epoch_rotated"
	case strings.Contains(lower, "unsupported"),
		strings.Contains(lower, "invalid manifest"):
		return localstore.FileTargetRejected, "file_unsupported"
	case strings.Contains(lower, "file_drop"), strings.Contains(lower, "file drop"):
		return localstore.FileTargetRejected, "file_not_supported"
	default:
		return localstore.FileTargetRejected, "rejected"
	}
}

// fileCancelTargetOutcome maps a recipient's FileCancel reason to the sender's
// durable per-recipient state. A receiver-reported failure (checksum, storage,
// timeout) is a failed delivery on the mobile app, while a deliberate decline
// or cancellation stays distinct from it. Tokens match the mobile vocabulary.
func fileCancelTargetOutcome(reason transfer.CancelReason) (localstore.FileTargetState, string) {
	switch reason {
	case transfer.CancelRejected:
		return localstore.FileTargetRejected, "recipient_declined"
	case transfer.CancelChecksumMismatch:
		return localstore.FileTargetFailed, "checksum_mismatch"
	case transfer.CancelStorageFull:
		return localstore.FileTargetFailed, "storage_full"
	case transfer.CancelTimeout:
		return localstore.FileTargetFailed, "timeout"
	case transfer.CancelCancelled:
		return localstore.FileTargetCancelled, "recipient_cancelled"
	default:
		return localstore.FileTargetCancelled, "recipient_cancelled"
	}
}

// CancelFileTarget cancels only one recipient of an outgoing transfer copy.
// Other recipients continue; the transfer row is settled when the last
// recipient becomes terminal.
func (s *Service) CancelFileTarget(ctx context.Context, transferID, peerID []byte) error {
	if len(transferID) != 16 || len(peerID) != 16 {
		return errors.New("service: invalid file transfer or peer id")
	}
	target, err := s.store.GetFileTarget(ctx, transferID, peerID)
	if err != nil {
		return err
	}
	if target.State.Terminal() {
		return ErrTransferNotActive
	}
	keyID := hex.EncodeToString(transferID)
	changed, err := s.store.SetFileTargetState(ctx, transferID, peerID,
		localstore.FileTargetCancelled, "cancelled", s.now().UnixMilli())
	if err != nil {
		return err
	}
	if !changed {
		return ErrTransferNotActive
	}
	s.cancelLANAttempt(keyID, peerID)
	// Best-effort cancellation of that recipient's incoming copy. The sender
	// keeps the transfer for every other recipient.
	body, err := transfer.FileCancel{
		TransferID: append([]byte(nil), transferID...), Reason: transfer.CancelCancelled,
	}.Encode()
	if err != nil {
		return err
	}
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	var groupID []byte
	if out != nil {
		groupID = append([]byte(nil), out.record.GroupID...)
	}
	s.filesMu.Unlock()
	if len(groupID) == 0 {
		// The transfer may already have been dropped from memory; recover its
		// group from the durable row.
		if row, getErr := s.store.GetTransfer(ctx, transferID); getErr == nil {
			groupID = row.GroupID
		}
	}
	_ = s.sendFileEnvelopeInGroup(ctx, groupID, peerID, protocol.MsgFileCancel,
		body, "file", transferID)
	s.settleOutgoingFileTargets(ctx, keyID)
	if s.onTransferChanged != nil {
		s.onTransferChanged()
	}
	return nil
}

// RetryFileTarget moves a failed recipient back to pending and re-offers the
// same transfer copy while its prepared chunks are still available in memory.
// It returns the updated retry count; callers enforce the configured budget.
func (s *Service) RetryFileTarget(ctx context.Context, transferID, peerID []byte) (int, error) {
	if len(transferID) != 16 || len(peerID) != 16 {
		return 0, errors.New("service: invalid file transfer or peer id")
	}
	target, err := s.store.GetFileTarget(ctx, transferID, peerID)
	if err != nil {
		return 0, err
	}
	if target.State != localstore.FileTargetFailed {
		return target.RetryCount, ErrTransferNotActive
	}
	out, err := s.restoreOutgoingForRetry(ctx, transferID)
	if err != nil {
		return target.RetryCount, err
	}
	// A user retry is a fresh attempt, not another automatic retry: reset the
	// per-target counter so the full retry budget is available again.
	reset, err := s.store.ResetFileTargetForManualRetry(ctx, transferID, peerID, s.now().UnixMilli())
	if err != nil {
		return target.RetryCount, err
	}
	if !reset {
		return target.RetryCount, ErrTransferNotActive
	}
	out.record.State = localstore.TransferActive
	out.record.Error = ""
	out.record.UpdatedAtMs = s.now().UnixMilli()
	if err := s.saveTransfer(ctx, out.record); err != nil {
		return 0, err
	}
	// A manual retry is a fresh attempt: the reset row is pending, has an
	// empty route and next_try_ms=now, so the normal due-target scheduler
	// re-runs LAN-first/hub selection (instead of forcing the previous route)
	// and re-offers the same transfer_id/manifest/file_key/chunks.
	s.retryDuePreparedFileTargets(ctx, true)
	return 0, nil
}

// restoreOutgoingForRetry rebuilds the in-memory sender seed from the durable
// transfer row. This is what makes RetryFileTarget work after a process
// restart, matching the mobile app's persisted pending-share retry state.
func (s *Service) restoreOutgoingForRetry(ctx context.Context, transferID []byte) (*outgoingFile, error) {
	keyID := hex.EncodeToString(transferID)
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	s.filesMu.Unlock()
	if out != nil {
		return out, nil
	}
	row, err := s.store.GetTransfer(ctx, transferID)
	if err != nil {
		return nil, err
	}
	if row.Direction != localstore.TransferOut {
		return nil, errors.New("service: file retry target is not an outgoing transfer")
	}
	offer, err := s.decodeStoredOffer(ctx, row.TransferID, row.Offer)
	if err != nil {
		return nil, err
	}
	prepared, err := transfer.RestorePreparedDrop(offer, row.Manifest, row.BlobID, s.chunks)
	if err != nil {
		return nil, err
	}
	out = &outgoingFile{prepared: prepared, record: row}
	s.filesMu.Lock()
	if existing := s.outgoingFiles[keyID]; existing != nil {
		out = existing
	} else {
		if s.outgoingFiles == nil {
			s.outgoingFiles = make(map[string]*outgoingFile)
		}
		s.outgoingFiles[keyID] = out
	}
	s.filesMu.Unlock()
	return out, nil
}

// retryPersistedFileTargets resumes non-terminal targets from next_try_ms
// after reconnect/restart. A failed target is terminal now and is never a
// trigger source for automatic retry; only an explicit user retry can reset
// one of those rows.
func (s *Service) retryPersistedFileTargets(ctx context.Context) {
	s.retryDuePreparedFileTargets(ctx, false)
}

// SetFileRetryCount updates the automatic retry budget for failed file
// recipients. It is read whenever a recipient reports a transient failure.
func (s *Service) SetFileRetryCount(count int) {
	if count < 0 {
		count = 0
	}
	if count > 20 {
		count = 20
	}
	s.mu.Lock()
	s.fileRetryCount = count
	s.mu.Unlock()
	// Applying a new shared setting must affect already-created non-terminal
	// targets; terminal rows are historical and remain immutable.
	ctx := context.Background()
	if rows, err := s.store.ListTransfers(ctx, true, 500); err == nil {
		for _, row := range rows {
			if row.Direction != localstore.TransferOut {
				continue
			}
			targets, listErr := s.store.ListFileTargets(ctx, row.TransferID)
			if listErr != nil {
				continue
			}
			for _, target := range targets {
				if !target.State.Terminal() {
					_ = s.store.SetFileTargetRetryBudget(ctx, row.TransferID, target.PeerID, count)
				}
			}
		}
	}
}

func (s *Service) FileRetryCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fileRetryCount
}

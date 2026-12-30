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
	_, _ = s.store.SetFileTargetState(ctx, transferID, peerID, state, reason, s.now().UnixMilli())
}

func (s *Service) hasFileTargets(ctx context.Context, keyID string) bool {
	transferID, err := hex.DecodeString(keyID)
	if err != nil || len(transferID) != 16 {
		return false
	}
	targets, err := s.store.ListFileTargets(ctx, transferID)
	return err == nil && len(targets) > 0
}

// aggregateFileTargetState mirrors the mobile app's terminal precedence for
// one transfer copy. A copy is only complete when every recipient is
// terminal; the row summary must not let an arbitrary recipient's state win
// based on list order.
func aggregateFileTargetState(targets []localstore.FileTarget) (localstore.TransferState, string) {
	var failed, rejected, declined, cancelled bool
	var failedReason, rejectedReason, declinedReason, cancelledReason string
	for _, target := range targets {
		if !target.State.Terminal() {
			return localstore.TransferActive, ""
		}
		switch target.State {
		case localstore.FileTargetFailed:
			if !failed {
				failed, failedReason = true, target.Reason
			}
		case localstore.FileTargetRejected:
			if strings.Contains(strings.ToLower(target.Reason), "declin") {
				if !declined {
					declined, declinedReason = true, target.Reason
				}
			} else if !rejected {
				rejected, rejectedReason = true, target.Reason
			}
		case localstore.FileTargetCancelled:
			if !cancelled {
				cancelled, cancelledReason = true, target.Reason
			}
		}
	}
	// Same terminal precedence as the mobile aggregateDeliveryStates:
	// failed > declined > cancelled > rejected > delivered.
	switch {
	case failed:
		return localstore.TransferFailed, failedReason
	case declined:
		return localstore.TransferRejected, declinedReason
	case cancelled:
		return localstore.TransferCancelled, cancelledReason
	case rejected:
		return localstore.TransferRejected, rejectedReason
	default:
		return localstore.TransferDone, ""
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
	case strings.Contains(lower, "unsupported"),
		strings.Contains(lower, "invalid manifest"),
		strings.Contains(lower, "epoch mismatch"):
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
	count, err := s.store.IncrementFileTargetRetry(ctx, transferID, peerID, s.now().UnixMilli())
	if err != nil {
		return 0, err
	}
	if _, err := s.store.SetFileTargetState(ctx, transferID, peerID,
		localstore.FileTargetPending, "", s.now().UnixMilli()); err != nil {
		return count, err
	}
	out.record.State = localstore.TransferActive
	out.record.Error = ""
	out.record.UpdatedAtMs = s.now().UnixMilli()
	if err := s.saveTransfer(ctx, out.record); err != nil {
		return count, err
	}
	body, err := out.prepared.Offer.Encode()
	if err != nil {
		return count, err
	}
	if err := s.sendFileEnvelopeInGroup(ctx, out.record.GroupID, peerID,
		protocol.MsgFileOffer, body, "file", transferID); err != nil {
		_, _ = s.store.SetFileTargetState(ctx, transferID, peerID,
			localstore.FileTargetFailed, err.Error(), s.now().UnixMilli())
		return count, err
	}
	return count, nil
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
	offer, err := transfer.DecodeFileOffer(row.Offer)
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

// retryPersistedFileTargets continues failed, still-budgeted recipients after
// a reconnect/restart. It is invoked from resumeTransfers, like the app's
// requeued pending share flow.
func (s *Service) retryPersistedFileTargets(ctx context.Context) {
	if s.FileRetryCount() <= 0 {
		return
	}
	rows, err := s.store.ListTransfers(ctx, false, 500)
	if err != nil {
		return
	}
	for _, row := range rows {
		if row.Direction != localstore.TransferOut {
			continue
		}
		targets, err := s.store.ListFileTargets(ctx, row.TransferID)
		if err != nil {
			continue
		}
		keyID := hex.EncodeToString(row.TransferID)
		for _, target := range targets {
			if target.State == localstore.FileTargetFailed &&
				target.RetryCount < s.FileRetryCount() {
				s.maybeAutoRetryFileTarget(ctx, keyID, target.PeerID)
			}
		}
	}
}

// RetryFailedFileTargets automatically re-offers failed recipients up to the
// configured budget. It is best-effort and leaves the retry count on the
// recipient row for the file-history UI.
func (s *Service) RetryFailedFileTargets(ctx context.Context, transferID []byte, maxRetries int) {
	if maxRetries <= 0 {
		return
	}
	targets, err := s.store.ListFileTargets(ctx, transferID)
	if err != nil {
		return
	}
	for _, target := range targets {
		if target.State != localstore.FileTargetFailed || target.RetryCount >= maxRetries {
			continue
		}
		_, _ = s.RetryFileTarget(ctx, transferID, target.PeerID)
	}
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
}

func (s *Service) FileRetryCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fileRetryCount
}

func (s *Service) maybeAutoRetryFileTarget(ctx context.Context, keyID string, peerID []byte) {
	transferID, err := hex.DecodeString(keyID)
	if err != nil || len(transferID) != 16 {
		return
	}
	if s.FileRetryCount() <= 0 {
		return
	}
	target, err := s.store.GetFileTarget(ctx, transferID, peerID)
	if err != nil || target.State != localstore.FileTargetFailed ||
		target.RetryCount >= s.FileRetryCount() {
		return
	}
	_, _ = s.RetryFileTarget(ctx, transferID, peerID)
}

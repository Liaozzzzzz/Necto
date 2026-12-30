package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func TestFileCancelTargetOutcome(t *testing.T) {
	tests := []struct {
		reason transfer.CancelReason
		state  localstore.FileTargetState
		token  string
	}{
		{transfer.CancelCancelled, localstore.FileTargetCancelled, "recipient_cancelled"},
		{transfer.CancelRejected, localstore.FileTargetRejected, "recipient_declined"},
		{transfer.CancelChecksumMismatch, localstore.FileTargetFailed, "checksum_mismatch"},
		{transfer.CancelStorageFull, localstore.FileTargetFailed, "storage_full"},
		{transfer.CancelTimeout, localstore.FileTargetFailed, "timeout"},
		{transfer.CancelUnknown, localstore.FileTargetCancelled, "recipient_cancelled"},
	}
	for _, test := range tests {
		state, token := fileCancelTargetOutcome(test.reason)
		if state != test.state || token != test.token {
			t.Fatalf("fileCancelTargetOutcome(%v) = %v, %q; want %v, %q",
				test.reason, state, token, test.state, test.token)
		}
	}
}

func TestHandleFileCancelPersistsRecipientOutcome(t *testing.T) {
	ctx := context.Background()
	for _, test := range []struct {
		name   string
		reason transfer.CancelReason
		state  localstore.FileTargetState
		token  string
		final  localstore.TransferState
	}{
		{"cancelled", transfer.CancelCancelled, localstore.FileTargetCancelled, "recipient_cancelled", localstore.TransferCancelled},
		{"declined", transfer.CancelRejected, localstore.FileTargetRejected, "recipient_declined", localstore.TransferRejected},
		{"checksum failed", transfer.CancelChecksumMismatch, localstore.FileTargetFailed, "checksum_mismatch", localstore.TransferFailed},
		{"storage full", transfer.CancelStorageFull, localstore.FileTargetFailed, "storage_full", localstore.TransferFailed},
		{"timeout", transfer.CancelTimeout, localstore.FileTargetFailed, "timeout", localstore.TransferFailed},
	} {
		t.Run(test.name, func(t *testing.T) {
			h := newTestHub(t)
			senderID, peerID := newIdentity(t), newIdentity(t)
			key := bytes.Repeat([]byte{0x4e}, 32)
			device := newDevice(t, h, senderID, nil, key)
			now := time.Now().UnixMilli()
			transferID := bytes.Repeat([]byte{0xbc}, 16)
			record := localstore.Transfer{
				TransferID: transferID, Direction: localstore.TransferOut,
				State: localstore.TransferActive, Name: "cancel-target.bin", Size: 1,
				Offer: []byte{0xa0}, GroupID: h.rt.GroupID(),
				OriginDevice: senderID.DeviceID,
				OriginID:     bytes.Repeat([]byte{0xbd}, 16),
				CreatedAtMs:  now, UpdatedAtMs: now,
			}
			if err := device.ls.SaveTransfer(ctx, record); err != nil {
				t.Fatal(err)
			}
			if err := device.ls.AddFileTargets(ctx, transferID,
				[][]byte{peerID.DeviceID}, now); err != nil {
				t.Fatal(err)
			}
			env := envelope.Envelope{Header: envelope.Header{
				Version: envelope.Version, GroupID: h.rt.GroupID(), Epoch: h.rt.Epoch(),
				Sender: peerID.DeviceID, MsgID: bytes.Repeat([]byte{0xbe}, 16),
				SentAtMs: now, BodyType: protocol.MsgFileCancel,
			}}
			if err := device.svc.handleFileCancel(ctx, env, transfer.FileCancel{
				TransferID: transferID, Reason: test.reason,
			}); err != nil {
				t.Fatalf("handleFileCancel: %v", err)
			}
			targets, err := device.ls.ListFileTargets(ctx, transferID)
			if err != nil || len(targets) != 1 ||
				targets[0].State != test.state || targets[0].Reason != test.token {
				t.Fatalf("file targets = %+v, err=%v", targets, err)
			}
			row, err := device.ls.GetTransfer(ctx, transferID)
			if err != nil || row.State != test.final {
				t.Fatalf("transfer = %+v, err=%v", row, err)
			}
		})
	}
}

func TestFileAcceptRejectionOutcomeMatchesMobileTokens(t *testing.T) {
	tests := []struct {
		reason string
		state  localstore.FileTargetState
		token  string
	}{
		{"recipient_declined", localstore.FileTargetRejected, "recipient_declined"},
		{"receive_disabled:file", localstore.FileTargetRejected, "receive_disabled:file"},
		{"catch_up_disabled", localstore.FileTargetRejected, "catch_up_disabled"},
		{"recipient_removed", localstore.FileTargetRejected, "recipient_removed"},
		{"too large", localstore.FileTargetRejected, "file_too_large"},
		{"unsupported", localstore.FileTargetRejected, "file_unsupported"},
		{"invalid manifest", localstore.FileTargetRejected, "file_unsupported"},
		{"epoch mismatch", localstore.FileTargetRejected, "file_unsupported"},
		{"auto accept disabled", localstore.FileTargetRejected, "rejected"},
	}
	for _, test := range tests {
		state, token := fileAcceptRejectionOutcome(test.reason)
		if state != test.state || token != test.token {
			t.Fatalf("fileAcceptRejectionOutcome(%q) = %v, %q; want %v, %q",
				test.reason, state, token, test.state, test.token)
		}
	}
}

func TestHandleFileAcceptRejectionPersistsRejectedNotFailed(t *testing.T) {
	ctx := context.Background()
	h := newTestHub(t)
	senderID, peerID := newIdentity(t), newIdentity(t)
	key := bytes.Repeat([]byte{0x4f}, 32)
	device := newDevice(t, h, senderID, nil, key)
	now := time.Now().UnixMilli()
	transferID := bytes.Repeat([]byte{0xce}, 16)
	record := localstore.Transfer{
		TransferID: transferID, Direction: localstore.TransferOut,
		State: localstore.TransferActive, Name: "reject.bin", Size: 1,
		Offer: []byte{0xa0}, GroupID: h.rt.GroupID(),
		OriginDevice: senderID.DeviceID, OriginID: bytes.Repeat([]byte{0xcf}, 16),
		CreatedAtMs: now, UpdatedAtMs: now,
	}
	if err := device.ls.SaveTransfer(ctx, record); err != nil {
		t.Fatal(err)
	}
	if err := device.ls.AddFileTargets(ctx, transferID, [][]byte{peerID.DeviceID}, now); err != nil {
		t.Fatal(err)
	}
	device.svc.filesMu.Lock()
	device.svc.outgoingFiles[hex.EncodeToString(transferID)] = &outgoingFile{record: record}
	device.svc.filesMu.Unlock()
	env := envelope.Envelope{Header: envelope.Header{
		Version: envelope.Version, GroupID: h.rt.GroupID(), Epoch: h.rt.Epoch(),
		Sender: peerID.DeviceID, MsgID: bytes.Repeat([]byte{0xd0}, 16),
		SentAtMs: now, BodyType: protocol.MsgFileAccept,
	}}
	reason := "too large"
	if err := device.svc.handleFileAccept(ctx, env, transfer.FileAccept{
		TransferID: transferID, Accept: false, Reason: &reason, Concurrency: 1,
	}); err != nil {
		t.Fatalf("handleFileAccept: %v", err)
	}
	targets, err := device.ls.ListFileTargets(ctx, transferID)
	if err != nil || len(targets) != 1 || targets[0].State != localstore.FileTargetRejected ||
		targets[0].Reason != "file_too_large" {
		t.Fatalf("file targets = %+v, err=%v", targets, err)
	}
	row, err := device.ls.GetTransfer(ctx, transferID)
	if err != nil || row.State != localstore.TransferRejected || row.Error != "file_too_large" {
		t.Fatalf("transfer = %+v, err=%v", row, err)
	}
}

func TestAggregateFileTargetStateUsesMobilePrecedence(t *testing.T) {
	targets := []localstore.FileTarget{
		{State: localstore.FileTargetDelivered},
		{State: localstore.FileTargetRejected, Reason: "recipient_declined"},
		{State: localstore.FileTargetFailed, Reason: "checksum_mismatch"},
	}
	if got, reason := aggregateFileTargetState(targets); got != localstore.TransferFailed || reason != "checksum_mismatch" {
		t.Fatalf("aggregateFileTargetState = %v, %q", got, reason)
	}
	if got, reason := aggregateFileTargetState([]localstore.FileTarget{
		{State: localstore.FileTargetDelivered},
		{State: localstore.FileTargetRejected, Reason: "recipient_declined"},
	}); got != localstore.TransferRejected || reason != "recipient_declined" {
		t.Fatalf("rejected aggregate = %v, %q", got, reason)
	}
	if got, _ := aggregateFileTargetState([]localstore.FileTarget{
		{State: localstore.FileTargetDelivered},
		{State: localstore.FileTargetCancelled, Reason: "cancelled"},
	}); got != localstore.TransferCancelled {
		t.Fatalf("cancelled aggregate = %v", got)
	}
	if got, _ := aggregateFileTargetState([]localstore.FileTarget{
		{State: localstore.FileTargetDelivered}, {State: localstore.FileTargetSending},
	}); got != localstore.TransferActive {
		t.Fatalf("in-flight aggregate = %v", got)
	}
}

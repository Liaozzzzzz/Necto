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

func TestCancelIncomingTransferDeclinesAndQueuesFileCancel(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x4c}, 32)
	b := newDevice(t, h, bID, nil, key)

	tid := bytes.Repeat([]byte{0xab}, 16)
	now := time.Now().UnixMilli()
	rec := localstore.Transfer{
		TransferID: tid, Direction: localstore.TransferIn, State: localstore.TransferActive,
		Name: "incoming.bin", Size: 1024, Offer: []byte{0xa0}, Sender: aID.DeviceID,
		CreatedAtMs: now, UpdatedAtMs: now, BytesDone: 256,
	}
	if err := b.ls.SaveTransfer(ctx, rec); err != nil {
		t.Fatal(err)
	}
	keyID := hex.EncodeToString(tid)
	b.svc.filesMu.Lock()
	b.svc.incomingFiles[keyID] = &incomingFile{
		sender: aID.DeviceID, transferID: tid, record: rec,
	}
	b.svc.filesMu.Unlock()

	if err := b.svc.CancelTransfer(ctx, tid); err != nil {
		t.Fatalf("CancelTransfer: %v", err)
	}
	row, err := b.ls.GetTransfer(ctx, tid)
	if err != nil || row.State != localstore.TransferRejected || row.Error != "recipient_declined" {
		t.Fatalf("declined incoming row = %+v, %v", row, err)
	}
	b.svc.filesMu.Lock()
	_, stillActive := b.svc.incomingFiles[keyID]
	b.svc.filesMu.Unlock()
	if stillActive {
		t.Fatal("declined incoming transfer is still in the active map")
	}
	entries, err := b.ls.PendingOutbox(ctx, time.Now().Add(time.Hour).UnixMilli(), 10)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		env, err := envelope.Decode(entry.Payload)
		if err != nil {
			t.Fatal(err)
		}
		if env.BodyType != protocol.MsgFileCancel {
			continue
		}
		if len(env.Recipients) != 1 || !bytes.Equal(env.Recipients[0], aID.DeviceID) || !bytes.Equal(env.ThreadID, tid) {
			t.Fatalf("FileCancel envelope recipients=%x thread=%x", env.Recipients, env.ThreadID)
		}
		body, err := env.Open(key, bID.Ed25519Public)
		if err != nil {
			t.Fatalf("open FileCancel envelope: %v", err)
		}
		cancel, err := transfer.DecodeFileCancel(body.MsgBytes)
		if err != nil || cancel.Reason != transfer.CancelRejected {
			t.Fatalf("FileCancel reason = %v, err=%v; want rejected", cancel.Reason, err)
		}
		return
	}
	t.Fatal("CancelTransfer did not queue a FileCancel envelope to the original sender")
}

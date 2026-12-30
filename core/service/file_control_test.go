package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestFileItemPinAndDeleteUseItemState(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID := newIdentity(t)
	key := bytes.Repeat([]byte{0x69}, 32)
	a := newDevice(t, h, aID, nil, key)
	transferID := bytes.Repeat([]byte{0x91}, 16)
	originID := bytes.Repeat([]byte{0x92}, 16)
	contentID := bytes.Repeat([]byte{0x93}, 32)
	now := time.Now().UnixMilli()
	if err := a.ls.CreateItem(ctx, localstore.Item{
		OriginDevice: aID.DeviceID, OriginID: originID, EventID: transferID,
		ContentID: contentID, CreatedAtMs: now,
	}); err != nil && err != localstore.ErrItemExists {
		t.Fatal(err)
	}
	if err := a.ls.SaveTransfer(ctx, localstore.Transfer{
		TransferID: transferID, Direction: localstore.TransferOut, State: localstore.TransferDone,
		Name: "report.pdf", Size: 4, Offer: []byte{0xa0}, CreatedAtMs: now, UpdatedAtMs: now,
		GroupID: h.rt.GroupID(), OriginDevice: aID.DeviceID, OriginID: originID,
	}); err != nil {
		t.Fatal(err)
	}

	if err := a.svc.SetFilePinned(ctx, hex.EncodeToString(transferID), true); err != nil {
		t.Fatal(err)
	}
	state, err := a.ls.GetItemState(ctx, aID.DeviceID, originID)
	if err != nil || !state.Pinned {
		t.Fatalf("file item pin state = %+v, %v", state, err)
	}
	if page, err := a.ls.QueryTransfers(ctx, localstore.TransferQuery{}); err != nil || page.Total != 1 {
		t.Fatalf("file history before delete = %+v, %v", page, err)
	}

	if err := a.svc.DeleteFileItem(ctx, hex.EncodeToString(transferID)); err != nil {
		t.Fatal(err)
	}
	state, err = a.ls.GetItemState(ctx, aID.DeviceID, originID)
	if err != nil || !state.Deleted {
		t.Fatalf("file item delete state = %+v, %v", state, err)
	}
	if page, err := a.ls.QueryTransfers(ctx, localstore.TransferQuery{}); err != nil || page.Total != 0 || len(page.Transfers) != 0 {
		t.Fatalf("deleted file item stayed visible: %+v, %v", page, err)
	}
	// Deletion hides the history view; it must not remove the transferred file row.
	if _, err := a.ls.GetTransfer(ctx, transferID); err != nil {
		t.Fatalf("file transfer row disappeared with history hide: %v", err)
	}
}

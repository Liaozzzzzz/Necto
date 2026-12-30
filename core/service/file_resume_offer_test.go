package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

// A file item row is written as soon as an offer is accepted, before any
// chunk has arrived. When the first copy is interrupted, the sender re-offers
// the same item; the receiver must resume it rather than answer with the
// "duplicate item; group recorded" decline that means "already received".
func TestRetriedItemFileOfferResumesInsteadOfDuplicateReject(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x61}, 32)
	a := newDevice(t, h, aID, nil, key)
	b := newDevice(t, h, bID, nil, key)

	data := make([]byte, 600<<10)
	for i := range data {
		data[i] = byte(i*17 + i/241)
	}
	src := filepath.Join(t.TempDir(), "resume-item.bin")
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	prepared, err := transfer.PrepareFile(ctx, src, transfer.DropOptions{
		GroupKey: key, Name: filepath.Base(src), Epoch: h.rt.Epoch(),
		CreatedAtMs: 1_766_000_000_000, KeepSeed: true,
	}, a.chunks)
	if err != nil {
		t.Fatal(err)
	}
	prepared.Offer.OriginID = bytes.Repeat([]byte{0x3c}, 16)
	prepared.Offer.ContentID = append([]byte(nil), prepared.BlobID...)
	offerBody, err := prepared.Offer.Encode()
	if err != nil {
		t.Fatal(err)
	}
	nowMs := time.Now().UnixMilli()
	// The first offer was accepted: the item rows exist and the durable
	// incoming transfer is still active because no chunk ever arrived.
	if err := b.ls.CreateItem(ctx, localstore.Item{
		OriginDevice: aID.DeviceID, OriginID: prepared.Offer.OriginID,
		EventID: prepared.Offer.TransferID, ContentID: prepared.Offer.ContentID,
		CreatedAtMs: nowMs,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.ls.AddItemGroup(ctx, aID.DeviceID, prepared.Offer.OriginID, h.rt.GroupID(), nowMs); err != nil {
		t.Fatal(err)
	}
	if err := b.ls.SaveTransfer(ctx, localstore.Transfer{
		TransferID: prepared.Offer.TransferID, Direction: localstore.TransferIn,
		State: localstore.TransferActive, Name: prepared.Offer.Name, Size: prepared.Offer.Size,
		Mime: prepared.Offer.Mime, ManifestDigest: prepared.Offer.ManifestDigest,
		Manifest: prepared.ManifestBytes, Offer: offerBody, Sender: aID.DeviceID,
		CreatedAtMs: nowMs, UpdatedAtMs: nowMs, GroupID: h.rt.GroupID(),
		OriginDevice: aID.DeviceID, OriginID: prepared.Offer.OriginID,
	}); err != nil {
		t.Fatal(err)
	}

	env := envelope.Envelope{Header: envelope.Header{
		Version: envelope.Version, GroupID: h.rt.GroupID(), Epoch: h.rt.Epoch(),
		Sender: aID.DeviceID, MsgID: bytes.Repeat([]byte{0x44}, 16),
		SentAtMs: nowMs, BodyType: protocol.MsgFileOffer,
	}}
	if err := b.svc.handleFileOffer(ctx, env, prepared.Offer); err != nil {
		t.Fatalf("retried offer handling failed: %v", err)
	}

	keyID := hex.EncodeToString(prepared.Offer.TransferID)
	b.svc.filesMu.Lock()
	state := b.svc.incomingFiles[keyID]
	b.svc.filesMu.Unlock()
	if state == nil {
		t.Fatal("retried offer for an incomplete item was not accepted for resume")
	}
	row, err := b.ls.GetTransfer(ctx, prepared.Offer.TransferID)
	if err != nil {
		t.Fatal(err)
	}
	if row.State != localstore.TransferActive {
		t.Fatalf("resumed transfer state = %d, want active", row.State)
	}
}

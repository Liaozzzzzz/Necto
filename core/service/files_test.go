package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func TestServiceSendsAndReceivesFileViaHubCAS(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x4d}, 32)
	a := newDevice(t, h, aID, nil, key)
	b := newDevice(t, h, bID, nil, key)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		pa, _ := a.ls.ListPeers(ctx, false)
		pb, _ := b.ls.ListPeers(ctx, false)
		return len(pa) == 1 && len(pb) == 1
	}, "both devices to learn each other's keys from DevList")

	data := make([]byte, 700<<10)
	for i := range data {
		data[i] = byte(i*31 + i/251)
	}
	src := filepath.Join(t.TempDir(), "report.bin")
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	if len(tid) != 16 {
		t.Fatalf("transfer id length = %d", len(tid))
	}
	dest := filepath.Join(b.downloads, "report.bin")
	waitFor(t, func() bool {
		got, err := os.ReadFile(dest)
		return err == nil && bytes.Equal(got, data)
	}, "B to finalize the transferred file")
	waitFor(t, func() bool {
		a.svc.filesMu.Lock()
		defer a.svc.filesMu.Unlock()
		return len(a.svc.outgoingFiles) == 0
	}, "A to receive FileDone and retire the outgoing transfer")
	targets, err := a.ls.ListFileTargets(ctx, tid)
	if err != nil || len(targets) != 1 || targets[0].State != localstore.FileTargetDelivered {
		t.Fatalf("file targets after completion = %+v, err=%v", targets, err)
	}
	// FileDone can be processed by A before its DeliveredAck reaches the hub;
	// wait for the last logical queue event before snapshotting the detail.
	waitFor(t, func() bool {
		q, err := h.st.ListQueue(ctx, 20, 0)
		if err != nil || len(q.Items) != 1 {
			return false
		}
		d, err := h.st.GetQueueDetail(ctx, q.Items[0].EnvelopeID)
		return err == nil && len(d.Recipients) == 1 && len(d.Recipients[0].Steps) == 3 &&
			len(d.Events) == 4
	}, "file thread to record all accepted/delivered/completed events")

	queue, err := h.st.ListQueue(ctx, 20, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(queue.Items) != 1 || queue.Items[0].ThreadID != hex.EncodeToString(tid) ||
		queue.Items[0].EnvelopeCount != 3 {
		t.Fatalf("file transfer should be one grouped queue row, got %+v", queue.Items)
	}
	detail, err := h.st.GetQueueDetail(ctx, queue.Items[0].EnvelopeID)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Recipients) != 1 || len(detail.Recipients[0].Steps) != 3 {
		t.Fatalf("file thread details = %+v", detail.Recipients)
	}
	if len(detail.Events) != 4 {
		t.Fatalf("file thread should have one logical event per step, got %+v", detail.Events)
	}
	for _, event := range detail.Events {
		if event.DeviceID == hex.EncodeToString(aID.DeviceID) {
			t.Fatalf("sender must not receive its own file-delivery event: %+v", event)
		}
	}

	// Empty files have no ChunkFetch round trip and must still finalize.
	emptySrc := filepath.Join(t.TempDir(), "empty.txt")
	if err := os.WriteFile(emptySrc, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.svc.SendFile(ctx, emptySrc); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		info, err := os.Stat(filepath.Join(b.downloads, "empty.txt"))
		return err == nil && info.Size() == 0
	}, "B to finalize the empty file")
}

func TestOutgoingTransferSurvivesSenderRestart(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x6e}, 32)
	a := newDevice(t, h, aID, nil, key)
	b := newDevice(t, h, bID, nil, key)
	stopA := startService(t, a.svc)
	waitConnected(t, a.svc)

	data := make([]byte, 500<<10)
	for i := range data {
		data[i] = byte(i*13 + i/127)
	}
	src := filepath.Join(t.TempDir(), "restart.bin")
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	// Stop the sender before the receiver is online. The transfer row and
	// chunks must survive so a fresh Service can still observe FileDone.
	stopA()
	if err := a.svc.Close(); err != nil {
		t.Fatal(err)
	}
	row, err := a.ls.GetTransfer(ctx, tid)
	if err != nil || row.State != localstore.TransferActive || row.Direction != localstore.TransferOut {
		t.Fatalf("persisted outgoing row before restart = %+v, %v", row, err)
	}

	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		got, err := os.ReadFile(filepath.Join(b.downloads, "restart.bin"))
		return err == nil && bytes.Equal(got, data)
	}, "offline receiver to fetch and finalize the file")

	restarted, err := New(ctx, Options{
		Store: a.ls, Identity: aID, Keys: a.keys, KeyStore: a.keyStore, ChunkStore: a.chunks,
		DownloadDir: a.downloads, AutoAcceptFiles: true,
		Hub: HubConfig{
			URL: h.wsURL, DeviceID: h.rt.DeviceID(), Ed25519Public: h.rt.Identity().Ed25519Public,
			GroupID: h.rt.GroupID(), Epoch: h.rt.Epoch(),
		},
		ApplyText: func(context.Context, string) error { return nil },
		Logger:    discardLoggerForTest(),
		RetryMin:  10 * time.Millisecond, RetryMax: 30 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	stopRestarted := startService(t, restarted)
	defer stopRestarted()
	waitConnected(t, restarted)
	waitFor(t, func() bool {
		row, err := a.ls.GetTransfer(ctx, tid)
		return err == nil && row.State == localstore.TransferDone
	}, "restarted sender to retire the transfer after queued FileDone")
}

func TestIncomingTransferResumesFromDurableOfferAndPartialChunks(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x7f}, 32)
	a := newDevice(t, h, aID, nil, key)
	b := newDevice(t, h, bID, nil, key)
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)

	data := make([]byte, 800<<10)
	for i := range data {
		data[i] = byte(i*7 + i/199)
	}
	src := filepath.Join(t.TempDir(), "resume.bin")
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	aRow, err := a.ls.GetTransfer(ctx, tid)
	if err != nil || aRow.State != localstore.TransferActive {
		t.Fatalf("sender row = %+v, %v", aRow, err)
	}
	// Simulate B having persisted the offer and one chunk before crashing.
	m, err := manifest.Decode(aRow.Manifest)
	if err != nil || len(m.Chunks) < 2 {
		t.Fatalf("manifest chunks = %d, %v", len(m.Chunks), err)
	}
	first, err := a.chunks.Get(m.Chunks[0].ChunkID)
	if err != nil {
		t.Fatal(err)
	}
	if err := b.chunks.Put(m.Chunks[0].ChunkID, first); err != nil {
		t.Fatal(err)
	}
	nowMs := time.Now().UnixMilli()
	if fileKey, keyErr := a.keyStore.LoadFileKey(ctx, keystore.FileKeyScopeTransfer, tid); keyErr == nil {
		if err := b.keyStore.StoreFileKey(ctx, keystore.FileKeyScopeTransfer, tid, fileKey); err != nil {
			t.Fatal(err)
		}
	} else {
		t.Fatalf("load sender file key: %v", keyErr)
	}
	if err := b.ls.SaveTransfer(ctx, localstore.Transfer{
		TransferID: tid, Direction: localstore.TransferIn, State: localstore.TransferActive,
		Name: aRow.Name, Size: aRow.Size, Mime: aRow.Mime, BlobID: aRow.BlobID,
		ManifestDigest: aRow.ManifestDigest, Manifest: aRow.Manifest, Offer: aRow.Offer,
		Sender: aID.DeviceID, CreatedAtMs: nowMs, UpdatedAtMs: nowMs,
	}); err != nil {
		t.Fatal(err)
	}
	// The original FileOffer had been consumed before the crash. Remove it
	// from the live queue so only durable transfer state can drive recovery.
	queued, err := h.st.ListQueuedEnvelopes(ctx, bID.DeviceID, nowMs, 64)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range queued {
		if _, err := h.st.AckDelivered(ctx, bID.DeviceID, [][]byte{item.MsgID}, nowMs); err != nil {
			t.Fatal(err)
		}
	}

	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		got, err := os.ReadFile(filepath.Join(b.downloads, "resume.bin"))
		return err == nil && bytes.Equal(got, data)
	}, "durable incoming state to resume the missing chunks")
	waitFor(t, func() bool {
		row, err := b.ls.GetTransfer(ctx, tid)
		return err == nil && row.State == localstore.TransferDone && row.LocalPath != ""
	}, "receiver to mark restored transfer done")
	waitFor(t, func() bool {
		row, err := a.ls.GetTransfer(ctx, tid)
		return err == nil && row.State == localstore.TransferDone
	}, "sender to receive FileDone for the resumed transfer")
}

func TestSetDownloadDirChangesFinalizeTarget(t *testing.T) {
	s := &Service{}
	first := filepath.Join(t.TempDir(), "first")
	second := filepath.Join(t.TempDir(), "second")
	s.SetDownloadDir(first)
	if got := s.currentDownloadDir(); got != first {
		t.Fatalf("download dir = %q, want %q", got, first)
	}
	s.SetDownloadDir("   ")
	if got := s.currentDownloadDir(); got != first {
		t.Fatalf("blank download dir overwrote %q with %q", first, got)
	}
	s.SetDownloadDir(second)
	if got := s.currentDownloadDir(); got != second {
		t.Fatalf("download dir = %q, want %q", got, second)
	}
}

func TestIncomingTransferPersistsChunkProgress(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	ls, err := localstore.Open(ctx, filepath.Join(root, "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer ls.Close()
	chunks, err := cas.Open(filepath.Join(root, "chunks"))
	if err != nil {
		t.Fatal(err)
	}
	key := bytes.Repeat([]byte{0x3c}, 32)
	data := bytes.Repeat([]byte("necto-progress-0123456789"), 70000)
	now := time.Now()
	prepared, err := transfer.PrepareDrop(ctx, bytes.NewReader(data), transfer.DropOptions{
		GroupKey: key, Name: "progress.bin", Epoch: 3,
		CreatedAtMs: now.UnixMilli(), KeepSeed: true,
	}, chunks)
	if err != nil {
		t.Fatal(err)
	}
	if len(prepared.Manifest.Chunks) < 2 {
		t.Fatalf("test data produced %d chunk(s), need at least 2", len(prepared.Manifest.Chunks))
	}
	recvChunks, err := cas.Open(filepath.Join(root, "receive-chunks"))
	if err != nil {
		t.Fatal(err)
	}
	epoch := prepared.Manifest.Epoch
	receiver, err := transfer.NewReceiver(transfer.ReceiverOptions{
		GroupKey: key, Store: recvChunks, ExpectedEpoch: &epoch, Concurrency: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	accept, err := receiver.HandleOffer(prepared.Offer)
	if err != nil || !accept.Accept {
		t.Fatalf("HandleOffer = %+v, %v", accept, err)
	}
	offerBytes, err := prepared.Offer.Encode()
	if err != nil {
		t.Fatal(err)
	}
	record := localstore.Transfer{
		TransferID: append([]byte(nil), prepared.Offer.TransferID...),
		Direction:  localstore.TransferIn, State: localstore.TransferActive,
		Name: prepared.Offer.Name, Size: prepared.Offer.Size,
		ManifestDigest: append([]byte(nil), prepared.Offer.ManifestDigest...),
		Manifest:       append([]byte(nil), prepared.ManifestBytes...), Offer: offerBytes,
		Sender: bytes.Repeat([]byte{0xa1}, 16), CreatedAtMs: now.UnixMilli(), UpdatedAtMs: now.UnixMilli(),
	}
	if err := ls.SaveTransfer(ctx, record); err != nil {
		t.Fatal(err)
	}
	svc := &Service{store: ls, now: func() time.Time { return now }}
	state := &incomingFile{
		receiver: receiver, sender: record.Sender,
		transferID: append([]byte(nil), record.TransferID...), record: record,
	}
	keyID := hex.EncodeToString(record.TransferID)
	if err := svc.finalizeIfComplete(ctx, keyID, state); err != nil {
		t.Fatal(err)
	}
	row, err := ls.GetTransfer(ctx, record.TransferID)
	if err != nil || row.BytesDone != 0 || row.State != localstore.TransferActive {
		t.Fatalf("initial progress row = %+v, %v", row, err)
	}
	frames, err := prepared.FramesFor(accept)
	if err != nil || len(frames) == 0 {
		t.Fatalf("FramesFor = %d, %v", len(frames), err)
	}
	if err := receiver.HandleChunk(frames[0]); err != nil {
		t.Fatal(err)
	}
	if err := svc.finalizeIfComplete(ctx, keyID, state); err != nil {
		t.Fatal(err)
	}
	row, err = ls.GetTransfer(ctx, record.TransferID)
	if err != nil {
		t.Fatal(err)
	}
	wantDone := int64(prepared.Manifest.Chunks[frames[0].Index].PlainLen)
	if wantDone <= 0 || wantDone >= int64(record.Size) {
		t.Fatalf("first chunk progress = %d, file size = %d", wantDone, record.Size)
	}
	if row.State != localstore.TransferActive || row.BytesDone != wantDone {
		t.Fatalf("progress row = state %d bytes %d, want active with %d", row.State, row.BytesDone, wantDone)
	}
}

func TestCancelOutgoingTransferQueuesPeerCancel(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x5c}, 32)
	a := newDevice(t, h, aID, nil, key)
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)

	data := make([]byte, 700<<10)
	for i := range data {
		data[i] = byte(i*17 + i/211)
	}
	src := filepath.Join(t.TempDir(), "cancel.bin")
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.svc.CancelTransfer(ctx, tid); err != nil {
		t.Fatalf("CancelTransfer: %v", err)
	}
	row, err := a.ls.GetTransfer(ctx, tid)
	if err != nil || row.State != localstore.TransferCancelled || row.Error != transfer.CancelCancelled.String() {
		t.Fatalf("cancelled outgoing row = %+v, %v", row, err)
	}
	if err := a.svc.CancelTransfer(ctx, tid); !errors.Is(err, ErrTransferNotActive) {
		t.Fatalf("second CancelTransfer = %v, want ErrTransferNotActive", err)
	}
	waitFor(t, func() bool {
		queue, err := h.st.ListQueue(ctx, 20, 0)
		if err != nil {
			return false
		}
		for _, item := range queue.Items {
			if item.ThreadID == hex.EncodeToString(tid) && item.EnvelopeCount >= 2 {
				return true
			}
		}
		return false
	}, "hub to receive the FileCancel envelope for the transfer thread")
}

func TestSendFileToOnlyOffersSelectedRecipient(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Chosen")
	addHubMember(t, h, cID, "Bystander")
	key := bytes.Repeat([]byte{0x6d}, 32)
	a := newDevice(t, h, aID, nil, key)
	b := newDevice(t, h, bID, nil, key)
	c := newDevice(t, h, cID, nil, key)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	stopC := startService(t, c.svc)
	defer stopC()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)
	waitConnected(t, c.svc)
	waitFor(t, func() bool {
		peers, _ := a.ls.ListPeers(ctx, false)
		return len(peers) == 2
	}, "sender to learn both peers from DevList")

	data := bytes.Repeat([]byte("chosen-recipient-"), 30000)
	src := filepath.Join(t.TempDir(), "chosen.bin")
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFileTo(ctx, src, [][]byte{bID.DeviceID})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		got, err := os.ReadFile(filepath.Join(b.downloads, "chosen.bin"))
		return err == nil && bytes.Equal(got, data)
	}, "chosen recipient to receive the file")
	time.Sleep(150 * time.Millisecond)
	if entries, err := os.ReadDir(c.downloads); err != nil || len(entries) != 0 {
		t.Fatalf("bystander downloads = %v, %v; want no file", entries, err)
	}
	row, err := a.ls.GetTransfer(ctx, tid)
	if err != nil || row.State != localstore.TransferDone {
		t.Fatalf("sender row after chosen delivery = %+v, %v", row, err)
	}
}

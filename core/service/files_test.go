package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/manifest"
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
		Store: a.ls, Identity: aID, Keys: a.keys, ChunkStore: a.chunks,
		DownloadDir: a.downloads, AutoAcceptFiles: true,
		Hub: HubConfig{
			URL: h.wsURL, DeviceID: h.rt.DeviceID(), Ed25519Public: h.rt.Identity().Ed25519Public,
			KnotID: h.rt.KnotID(), Epoch: h.rt.Epoch(),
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

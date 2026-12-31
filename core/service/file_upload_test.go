package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func TestEagerUploadPersistsEveryChunkProgress(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x91}, 32)
	events := make(chan int64, 512)
	var a *device
	a = newDevice(t, h, aID, nil, key, func(o *Options) {
		o.OnTransferChanged = func() {
			rows, err := a.ls.ListTransfers(context.Background(), false, 10)
			if err != nil {
				return
			}
			for _, row := range rows {
				if row.Direction == localstore.TransferOut {
					select {
					case events <- row.BytesDone:
					default:
					}
					return
				}
			}
		}
	})
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)

	data := make([]byte, 700<<10)
	for i := range data {
		data[i] = byte(i*29 + i/233)
	}
	src := filepath.Join(t.TempDir(), "progress.bin")
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	row, err := a.ls.GetTransfer(ctx, tid)
	if err != nil || row.State != localstore.TransferActive || row.BytesDone != int64(row.Size) {
		t.Fatalf("outgoing row after eager upload = %+v, %v", row, err)
	}
	m, err := manifest.Decode(row.Manifest)
	if err != nil || len(m.Chunks) < 2 {
		t.Fatalf("expected a multi-chunk file, got %d chunks, %v", len(m.Chunks), err)
	}
	// Every callback snapshot should expose each cumulative chunk boundary,
	// not just the initial zero and the final complete file.
	seen := make(map[int64]bool)
	for {
		select {
		case v := <-events:
			seen[v] = true
		default:
			goto collected
		}
	}
collected:
	var total int64
	seen[0] = true
	for i, ref := range m.Chunks {
		total += int64(ref.PlainLen)
		if !seen[total] {
			// The callback may fire after the progress write only; tolerate a
			// missing terminal sample for a tiny file but require intermediates.
			if i < len(m.Chunks)-1 {
				t.Fatalf("missing intermediate upload progress %d; seen=%v", total, seen)
			}
		}
	}
	if !seen[int64(row.Size)] {
		t.Fatalf("final upload progress %d never recorded; seen=%v", row.Size, seen)
	}
}

func TestLazyUploadWaitsForAcceptBeforeUploadingChunks(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x92}, 32)
	lazyA := func(o *Options) {
		o.UploadPolicy = "lazy"
		o.FileRetryInterval = 20 * time.Millisecond
	}
	lazyB := func(o *Options) { o.FileRetryInterval = 20 * time.Millisecond }
	a := newDevice(t, h, aID, nil, key, lazyA)
	b := newDevice(t, h, bID, nil, key, lazyB)
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 1
	}, "sender to learn the recipient")

	data := make([]byte, 700<<10)
	for i := range data {
		data[i] = byte(i*23 + i/251)
	}
	src := filepath.Join(t.TempDir(), "lazy.bin")
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	if usage, err := h.chunks.UsageBytes(); err != nil || usage != 0 {
		t.Fatalf("lazy upload put %d bytes in hub CAS before accept, %v", usage, err)
	}
	row, err := a.ls.GetTransfer(ctx, tid)
	if err != nil || row.State != localstore.TransferActive || row.BytesDone != 0 ||
		row.AcceptedAtMs != 0 || row.UploadPolicy != "lazy" {
		t.Fatalf("lazy transfer before accept = %+v, %v", row, err)
	}

	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		got, err := os.ReadFile(filepath.Join(b.downloads, "lazy.bin"))
		return err == nil && bytes.Equal(got, data)
	}, "receiver to fetch lazy chunks after accepting")
	waitFor(t, func() bool {
		row, err := a.ls.GetTransfer(ctx, tid)
		return err == nil && row.State == localstore.TransferDone
	}, "lazy sender to observe FileDone")
	if usage, err := h.chunks.UsageBytes(); err != nil || usage == 0 {
		t.Fatalf("lazy upload put no chunks in hub CAS after accept, %v", err)
	}
	if row, _ := a.ls.GetTransfer(ctx, tid); row.AcceptedAtMs == 0 {
		t.Fatalf("accepted timestamp not persisted: %+v", row)
	}
}

func TestLazyUploadResumesFromPersistedPrefixWithoutNewAccept(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x93}, 32)
	lazyA := func(o *Options) {
		o.UploadPolicy = "lazy"
		o.FileRetryInterval = 20 * time.Millisecond
	}
	a := newDevice(t, h, aID, nil, key, lazyA)
	b := newDevice(t, h, bID, nil, key, func(o *Options) { o.FileRetryInterval = 20 * time.Millisecond })
	stopA := startService(t, a.svc)
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 1
	}, "sender to learn the recipient")

	data := make([]byte, (1<<20)+4096)
	for i := range data {
		data[i] = byte(i*11 + i/239)
	}
	src := filepath.Join(t.TempDir(), "resume-lazy.bin")
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	stopA()
	if err := a.svc.Close(); err != nil {
		t.Fatal(err)
	}
	row, err := a.ls.GetTransfer(ctx, tid)
	if err != nil {
		t.Fatal(err)
	}
	m, err := manifest.Decode(row.Manifest)
	if err != nil || len(m.Chunks) < 3 {
		t.Fatalf("expected several lazy chunks, got %d, %v", len(m.Chunks), err)
	}
	// Simulate a transfer that was accepted and partially uploaded before a
	// process restart: upload the first half to the hub CAS and persist the
	// same prefix as bytes_done. No new FileAccept is sent by B afterwards.
	prefixCount := len(m.Chunks) / 2
	var prefix int64
	for i := 0; i < prefixCount; i++ {
		ref := m.Chunks[i]
		ct, err := a.chunks.Get(ref.ChunkID)
		if err != nil {
			t.Fatal(err)
		}
		if err := h.chunks.Put(ref.ChunkID, ct); err != nil {
			t.Fatal(err)
		}
		prefix += int64(ref.PlainLen)
	}
	if prefix <= 0 || prefix >= int64(row.Size) {
		t.Fatalf("bad prefix %d of %d", prefix, row.Size)
	}
	nowMs := time.Now().UnixMilli()
	if _, err := a.ls.MarkTransferAccepted(ctx, tid, nowMs); err != nil {
		t.Fatal(err)
	}
	if changed, err := a.ls.UpdateTransferProgress(ctx, tid, prefix, nowMs); err != nil || !changed {
		t.Fatalf("persist lazy prefix = %v, %v", changed, err)
	}
	restarted, err := New(ctx, Options{
		Store: a.ls, Identity: aID, Keys: a.keys, KeyStore: a.keyStore, ChunkStore: a.chunks,
		DownloadDir: a.downloads, AutoAcceptFiles: true,
		UploadPolicy: "lazy", FileRetryInterval: 20 * time.Millisecond,
		Hub: HubConfig{
			URL: h.wsURL, DeviceID: h.rt.DeviceID(), Ed25519Public: h.rt.Identity().Ed25519Public,
			GroupID: h.rt.GroupID(), Epoch: h.rt.Epoch(),
		},
		Logger:   discardLoggerForTest(),
		RetryMin: 10 * time.Millisecond, RetryMax: 30 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	stopRestarted := startService(t, restarted)
	defer stopRestarted()
	waitConnected(t, restarted)
	// The restarted sender uploads only the remaining suffix even though B is
	// still offline: the accepted marker made it legal to resume.
	waitFor(t, func() bool {
		row, err := a.ls.GetTransfer(ctx, tid)
		return err == nil && row.BytesDone == int64(row.Size)
	}, "restarted lazy sender to upload the suffix from bytes_done")

	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		got, err := os.ReadFile(filepath.Join(b.downloads, "resume-lazy.bin"))
		return err == nil && bytes.Equal(got, data)
	}, "receiver to fetch resumed lazy chunks")
}

func TestLazyCancelBeforeAcceptLeavesNoChunks(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x94}, 32)
	a := newDevice(t, h, aID, nil, key, func(o *Options) { o.UploadPolicy = "lazy" })
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 1
	}, "sender to learn the recipient")
	src := filepath.Join(t.TempDir(), "cancel-lazy.bin")
	if err := os.WriteFile(src, bytes.Repeat([]byte{0xab}, 300<<10), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.svc.CancelTransfer(ctx, tid); err != nil {
		t.Fatal(err)
	}
	row, err := a.ls.GetTransfer(ctx, tid)
	if err != nil || row.State != localstore.TransferCancelled {
		t.Fatalf("cancelled lazy transfer = %+v, %v", row, err)
	}
	if usage, err := h.chunks.UsageBytes(); err != nil || usage != 0 {
		t.Fatalf("cancelled lazy upload put %d bytes in hub CAS, %v", usage, err)
	}
	a.svc.filesMu.Lock()
	_, stillActive := a.svc.outgoingFiles[hex.EncodeToString(tid)]
	a.svc.filesMu.Unlock()
	if stillActive {
		t.Fatal("cancelled lazy transfer remains in outgoingFiles")
	}
}

type gatedChunkStore struct {
	transfer.ChunkStore
	gets    atomic.Int32
	blockAt int32
	reached chan struct{}
	release chan struct{}
}

func (g *gatedChunkStore) Get(id []byte) ([]byte, error) {
	if g.gets.Add(1) == g.blockAt {
		close(g.reached)
		<-g.release
	}
	return g.ChunkStore.Get(id)
}

func TestCancelStopsLazyUploadInFlight(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x95}, 32)
	gate := &gatedChunkStore{blockAt: 2, reached: make(chan struct{}), release: make(chan struct{})}
	a := newDevice(t, h, aID, nil, key, func(o *Options) {
		o.UploadPolicy = "lazy"
		o.FileRetryInterval = 20 * time.Millisecond
		gate.ChunkStore = o.ChunkStore
		o.ChunkStore = gate
	})
	b := newDevice(t, h, bID, nil, key, func(o *Options) { o.FileRetryInterval = 20 * time.Millisecond })
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 1
	}, "sender to learn the recipient")

	data := make([]byte, 2<<20)
	for i := range data {
		data[i] = byte(i*37 + i/241)
	}
	src := filepath.Join(t.TempDir(), "cancel-inflight.bin")
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-gate.reached:
	case <-time.After(5 * time.Second):
		t.Fatal("lazy upload never reached the gated second chunk")
	}
	totalCipher, err := a.chunks.UsageBytes()
	if err != nil {
		t.Fatal(err)
	}
	if err := a.svc.CancelTransfer(ctx, tid); err != nil {
		t.Fatal(err)
	}
	row, err := a.ls.GetTransfer(ctx, tid)
	if err != nil || row.State != localstore.TransferCancelled {
		t.Fatalf("cancelled in-flight lazy transfer = %+v, %v", row, err)
	}
	cancelledBytes := row.BytesDone
	close(gate.release)
	time.Sleep(80 * time.Millisecond)
	after, err := a.ls.GetTransfer(ctx, tid)
	if err != nil || after.State != localstore.TransferCancelled {
		t.Fatalf("cancelled transfer state changed after upload abort: %+v, %v", after, err)
	}
	if after.BytesDone != cancelledBytes {
		t.Fatalf("cancelled upload advanced persisted progress from %d to %d", cancelledBytes, after.BytesDone)
	}
	if usage, err := h.chunks.UsageBytes(); err != nil || usage >= totalCipher {
		t.Fatalf("cancelled upload sent the whole file: hub usage %d, total %d, err %v", usage, totalCipher, err)
	}
	waitFor(t, func() bool {
		row, err := b.ls.GetTransfer(ctx, tid)
		return err == nil && row.State == localstore.TransferCancelled
	}, "receiver to observe FileCancel and stop the lazy transfer")
}

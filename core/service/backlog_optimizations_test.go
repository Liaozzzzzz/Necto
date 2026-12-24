package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func TestStaleBacklogClipStoredWithoutApplying(t *testing.T) {
	h := newTestHub(t)
	ai, bi := newIdentity(t), newIdentity(t)
	addHubMember(t, h, ai, "Sender")
	addHubMember(t, h, bi, "Receiver")
	key := bytes.Repeat([]byte{0x81}, 32)
	a := newDevice(t, h, ai, []*identity.Identity{bi}, key)
	b := newDevice(t, h, bi, []*identity.Identity{ai}, key, func(o *Options) {
		o.AutoApplyMaxAge = time.Minute
	})
	stopA, stopB := startService(t, a.svc), startService(t, b.svc)
	defer stopA()
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	oldMs := time.Now().Add(-2 * time.Hour).UnixMilli()
	ev, err := a.ls.InsertText(context.Background(), "stale backlog", oldMs)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.svc.PublishCaptured(context.Background(), ev, "stale backlog"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		items, err := b.ls.List(context.Background(), localstore.HistoryQuery{Limit: 10})
		return err == nil && len(items) == 1 && items[0].Preview == "stale backlog"
	}, "stale clip to be stored in the receiver history")
	items, _ := b.ls.List(context.Background(), localstore.HistoryQuery{Limit: 10})
	if items[0].ApplyState != 0 {
		t.Fatalf("stale clip apply_state = %d, want 0 (stored only)", items[0].ApplyState)
	}
	select {
	case got := <-b.applied:
		t.Fatalf("stale backlog was written to the clipboard: %q", got)
	case <-time.After(150 * time.Millisecond):
	}
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(context.Background(), ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryStored
	}, "sender to observe the stored-only acknowledgement")
}

type chunkFetchCountingClient struct {
	mu       sync.Mutex
	fetches  map[string]int
	envelope int
}

func (c *chunkFetchCountingClient) Result() *handshake.Result           { return nil }
func (c *chunkFetchCountingClient) Close() error                        { return nil }
func (c *chunkFetchCountingClient) SendMessage(frame.Message) error     { return nil }
func (c *chunkFetchCountingClient) SendEnvelope([]byte) error           { c.envelope++; return nil }
func (c *chunkFetchCountingClient) SendDeliveredAck([][]byte) error     { return nil }
func (c *chunkFetchCountingClient) SetChunkHandler(func([]byte) error)  {}
func (c *chunkFetchCountingClient) SendChunkFrame([]byte) error         { return nil }
func (c *chunkFetchCountingClient) ReadMessage() (frame.Message, error) { select {} }
func (c *chunkFetchCountingClient) SetReadDeadline(time.Time) error     { return nil }
func (c *chunkFetchCountingClient) SendControl(typ protocol.MessageType, msg map[uint8]any) error {
	if typ != protocol.MsgChunkFetch {
		return nil
	}
	body, err := codec.Encode(msg)
	if err != nil {
		return err
	}
	fetch, err := transfer.DecodeChunkFetch(body)
	if err != nil {
		return err
	}
	c.mu.Lock()
	if c.fetches == nil {
		c.fetches = make(map[string]int)
	}
	c.fetches[hex.EncodeToString(fetch.TransferID)]++
	c.mu.Unlock()
	return nil
}

func (c *chunkFetchCountingClient) count(keyID string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.fetches[keyID]
}

func buildIncomingState(t *testing.T, b *device, key []byte, name string, nowMs int64) (string, *incomingFile) {
	t.Helper()
	src := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(src, bytes.Repeat([]byte{0x5c}, 700<<10), 0o600); err != nil {
		t.Fatal(err)
	}
	senderChunks, err := cas.Open(filepath.Join(t.TempDir(), "sender-chunks"))
	if err != nil {
		t.Fatal(err)
	}
	prepared, err := transfer.PrepareFile(context.Background(), src, transfer.DropOptions{
		GroupKey: key, Name: name, Epoch: 1, CreatedAtMs: nowMs, KeepSeed: true,
	}, senderChunks)
	if err != nil {
		t.Fatal(err)
	}
	epoch := uint32(1)
	receiver, err := transfer.NewReceiver(transfer.ReceiverOptions{
		GroupKey: key, Store: b.chunks, ExpectedEpoch: &epoch, Concurrency: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := receiver.HandleOffer(prepared.Offer); err != nil {
		t.Fatal(err)
	}
	offerBytes, err := prepared.Offer.Encode()
	if err != nil {
		t.Fatal(err)
	}
	keyID := hex.EncodeToString(prepared.Offer.TransferID)
	state := &incomingFile{
		receiver: receiver, sender: bytes.Repeat([]byte{0x22}, 16),
		transferID: append([]byte(nil), prepared.Offer.TransferID...),
		record: localstore.Transfer{
			TransferID: append([]byte(nil), prepared.Offer.TransferID...),
			Direction:  localstore.TransferIn, State: localstore.TransferActive,
			Name: name, Size: prepared.Offer.Size, ManifestDigest: prepared.Offer.ManifestDigest,
			Manifest: append([]byte(nil), prepared.ManifestBytes...), Offer: offerBytes,
			CreatedAtMs: nowMs, UpdatedAtMs: nowMs,
		},
	}
	if m, ok := receiver.Manifest(); ok {
		if mb, err := m.Encode(); err == nil {
			state.record.Manifest = mb
		}
	}
	if state.record.Manifest == nil {
		var m manifest.Manifest = prepared.Manifest
		state.record.Manifest, _ = m.Encode()
	}
	b.svc.filesMu.Lock()
	b.svc.incomingFiles[keyID] = state
	b.svc.filesMu.Unlock()
	return keyID, state
}

func TestIncomingFileLimitQueuesExtraAndChunkRetryBacksOff(t *testing.T) {
	h := newTestHub(t)
	bi := newIdentity(t)
	addHubMember(t, h, bi, "Receiver")
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	b := newDevice(t, h, bi, nil, key, func(o *Options) {
		o.MaxConcurrentIncomingFiles = 1
		o.FileRetryInterval = 2 * time.Second
	})
	now := time.Now()
	b.svc.now = func() time.Time { return now }
	fake := &chunkFetchCountingClient{}
	b.svc.mu.Lock()
	b.svc.client = fake
	b.svc.connected = true
	b.svc.mu.Unlock()

	key1, state1 := buildIncomingState(t, b, key, "one.bin", now.UnixMilli())
	key2, state2 := buildIncomingState(t, b, key, "two.bin", now.UnixMilli())
	b.svc.activateIncoming(context.Background(), key1, state1)
	b.svc.activateIncoming(context.Background(), key2, state2)

	if fake.count(key1) == 0 {
		t.Fatal("first incoming file did not start downloading")
	}
	if fake.count(key2) != 0 {
		t.Fatal("second incoming file bypassed the concurrency limit")
	}
	if q := append([]string(nil), b.svc.incomingQueue...); len(q) != 1 || q[0] != key2 {
		t.Fatalf("incoming queue = %v, want [%s]", q, key2)
	}

	// No new chunk fetch while the first request is still fresh.
	fetches := fake.count(key1)
	b.svc.retryFileTransfers(context.Background())
	if fake.count(key1) != fetches {
		t.Fatalf("chunk fetch repeated immediately: %d -> %d", fetches, fake.count(key1))
	}
	// After the retry interval, a started transfer may ask again.
	now = now.Add(3 * time.Second)
	b.svc.retryFileTransfers(context.Background())
	if fake.count(key1) <= fetches {
		t.Fatal("missed chunk fetch was not retried after the backoff interval")
	}
	if fake.count(key2) != 0 {
		t.Fatal("queued file was started before a slot freed")
	}

	// Finishing/cancelling the first transfer frees its slot for the queued one.
	b.svc.dropIncoming(key1, state1)
	waitFor(t, func() bool { return fake.count(key2) > 0 }, "queued incoming file to start after slot release")
}

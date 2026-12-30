package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/transfer"
)

type directFileChunkRecorder struct {
	countingHubClient
	mu     sync.Mutex
	frames [][]byte
}

func (c *directFileChunkRecorder) SendChunkFrame(p []byte) error {
	c.mu.Lock()
	c.frames = append(c.frames, append([]byte(nil), p...))
	c.mu.Unlock()
	return nil
}
func (c *directFileChunkRecorder) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.frames)
}

func TestLocalPairFileAcceptStreamsChunksOverDirectSession(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	sharedKey := bytes.Repeat([]byte{0x4a}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, sharedKey)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, sharedKey)
	localGroup := bytes.Repeat([]byte{0x72}, 16)
	localKey := bytes.Repeat([]byte{0x6c}, 32)
	addPairGroup(t, a.ls, localGroup, localKey, aID, bID)
	addPairGroup(t, b.ls, localGroup, localKey, aID, bID)
	for _, d := range []*device{a, b} {
		d.svc.keys = GroupKeyRing{
			hex.EncodeToString(h.rt.GroupID()): {h.rt.Epoch(): sharedKey},
			hex.EncodeToString(localGroup):     {1: localKey},
		}
		if err := d.svc.refreshGroups(ctx); err != nil {
			t.Fatal(err)
		}
	}
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	src := filepath.Join(t.TempDir(), "local.bin")
	data := make([]byte, 600<<10)
	for i := range data {
		data[i] = byte(i*7 + i/101)
	}
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.svc.SendFile(ctx, src); err != nil {
		t.Fatal(err)
	}
	rows, err := a.ls.ListTransfers(ctx, true, 10)
	if err != nil {
		t.Fatal(err)
	}
	var localRow localstore.Transfer
	for _, row := range rows {
		if bytes.Equal(row.GroupID, localGroup) {
			localRow = row
		}
	}
	if len(localRow.TransferID) != 16 {
		t.Fatalf("no local copy in %+v", rows)
	}
	accept := transfer.FileAccept{TransferID: localRow.TransferID, Accept: true, Concurrency: 4}
	fake := &directFileChunkRecorder{}
	env := envelope.Envelope{Header: envelope.Header{Sender: append([]byte(nil), bID.DeviceID...), GroupID: append([]byte(nil), localGroup...)}}
	if err := a.svc.handleFileAccept(withDirectPeerReply(ctx, fake), env, accept); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for fake.count() == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if fake.count() == 0 {
		t.Fatal("local-pair FileAccept over a direct session did not stream any chunks")
	}
	// The sender's durable progress must advance as chunks go out so the
	// desktop UI switches from its indeterminate bar to a real percentage.
	waitFor(t, func() bool {
		row, err := a.ls.GetTransfer(ctx, localRow.TransferID)
		return err == nil && row.BytesDone == int64(localRow.Size)
	}, "local-pair sender progress")

	// Every pushed frame must be a valid chunk of this transfer covering the
	// manifest's plaintext bytes (the phone decrypts and stages these next).
	fake.mu.Lock()
	frames := append([][]byte(nil), fake.frames...)
	fake.mu.Unlock()
	var total uint64
	for _, raw := range frames {
		cf, err := transfer.DecodeChunkFrame(raw)
		if err != nil {
			t.Fatalf("decode pushed chunk frame: %v", err)
		}
		if !bytes.Equal(cf.TransferID, localRow.TransferID) {
			t.Fatalf("pushed chunk transfer id = %x, want %x", cf.TransferID, localRow.TransferID)
		}
		total += uint64(len(cf.Chunk))
	}
	if total == 0 || total > localRow.Size+uint64(len(frames))*16 {
		t.Fatalf("pushed chunk bytes = %d for size %d", total, localRow.Size)
	}
}

package service

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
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

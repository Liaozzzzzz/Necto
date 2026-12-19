package service

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestLazyFileClipboardDefersBytesUntilMaterialize(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop A")
	addHubMember(t, h, bID, "Laptop B")
	key := bytes.Repeat([]byte{0x51}, 32)
	lazySeen := make(chan string, 4)
	tweakA := func(o *Options) {
		o.LazyFileClipboard = true
		o.OnLazyFileList = func(ctx context.Context, eventID string, entries []LazyFileListEntry) error {
			return nil
		}
	}
	tweakB := func(o *Options) {
		o.LazyFileClipboard = true
		o.OnLazyFileList = func(ctx context.Context, eventID string, entries []LazyFileListEntry) error {
			if len(entries) != 1 || entries[0].Name != "lazy.bin" || entries[0].Size != 700_000 {
				t.Errorf("lazy descriptor = %#v", entries)
			}
			lazySeen <- eventID
			return nil
		}
	}
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key, tweakA)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key, tweakB)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	src := filepath.Join(t.TempDir(), "lazy.bin")
	data := dropTestData(700_000)
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.svc.PublishCapturedFileList(context.Background(), []string{src}); err != nil {
		t.Fatal(err)
	}
	var eventID string
	select {
	case eventID = <-lazySeen:
	case <-time.After(5 * time.Second):
		t.Fatal("lazy descriptor callback was not invoked")
	}

	// Bytes must not be transferred before the user pastes. The receiver's
	// download directory stays empty and the sender has made no progress.
	time.Sleep(300 * time.Millisecond)
	entries, err := os.ReadDir(b.downloads)
	if err != nil || len(entries) != 0 {
		t.Fatalf("B downloaded files before paste: %v, err=%v", entries, err)
	}
	if rows, err := a.ls.QueryTransfers(context.Background(), localstore.TransferQuery{Limit: 10}); err == nil {
		for _, row := range rows.Transfers {
			if row.BytesDone != 0 {
				t.Fatalf("lazy clipboard uploaded %d bytes before paste", row.BytesDone)
			}
		}
	}

	paths, err := b.svc.MaterializeFileList(context.Background(), eventID, 15*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if len(paths) != 1 {
		t.Fatalf("paths = %v", paths)
	}
	got, err := os.ReadFile(paths[0])
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("materialized bytes differ: err=%v len=%d", err, len(got))
	}
	// A repeated paste reuses the materialized paths without another transfer.
	again, err := b.svc.MaterializeFileList(context.Background(), eventID, time.Second)
	if err != nil || len(again) != 1 || again[0] != paths[0] {
		t.Fatalf("repeat materialize = %v, %v", again, err)
	}
}

func dropTestData(n int) []byte {
	b := make([]byte, n)
	x := uint64(0x123456789abcdef)
	for i := range b {
		x ^= x << 13
		x ^= x >> 7
		x ^= x << 17
		b[i] = byte(x >> 24)
	}
	return b
}

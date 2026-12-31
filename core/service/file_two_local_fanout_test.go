package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestFileFanOutAcrossTwoLocalGroups(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	sharedKey := bytes.Repeat([]byte{0x4a}, 32)
	a := newDevice(t, h, aID, nil, sharedKey)
	l1 := bytes.Repeat([]byte{0x71}, 16)
	k1 := bytes.Repeat([]byte{0x6b}, 32)
	l2 := bytes.Repeat([]byte{0x72}, 16)
	k2 := bytes.Repeat([]byte{0x6c}, 32)
	addPairGroup(t, a.ls, l1, k1, aID, bID)
	addPairGroup(t, a.ls, l2, k2, aID, cID)
	a.svc.keys = GroupKeyRing{
		hex.EncodeToString(h.rt.GroupID()): {h.rt.Epoch(): sharedKey},
		hex.EncodeToString(l1):             {1: k1},
		hex.EncodeToString(l2):             {1: k2},
	}
	if err := a.svc.refreshGroups(ctx); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "x.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("x"), 50000), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	if len(tid) != 16 {
		t.Fatalf("transfer id: %x", tid)
	}
	rows, _ := a.ls.ListTransfers(ctx, true, 20)
	if len(rows) != 2 {
		t.Fatalf("outgoing rows=%d", len(rows))
	}
	out, _ := a.ls.ListOutbox(ctx, "file", 20)
	if len(out) != 2 {
		t.Fatalf("outbox=%d", len(out))
	}
	if len(rows) != 2 {
		t.Fatalf("rows=%d", len(rows))
	}
}

func TestFileFanOutPersistsEveryGroupBeforeNetwork(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	sharedKey := bytes.Repeat([]byte{0x4b}, 32)
	a := newDevice(t, h, aID, nil, sharedKey, func(o *Options) {
		o.LANFileEndpoint = func([]byte) string { return "192.0.2.10:4433" }
	})
	l1 := bytes.Repeat([]byte{0x73}, 16)
	k1 := bytes.Repeat([]byte{0x6d}, 32)
	l2 := bytes.Repeat([]byte{0x74}, 16)
	k2 := bytes.Repeat([]byte{0x6e}, 32)
	addPairGroup(t, a.ls, l1, k1, aID, bID)
	addPairGroup(t, a.ls, l2, k2, aID, cID)
	a.svc.keys = GroupKeyRing{
		hex.EncodeToString(h.rt.GroupID()): {h.rt.Epoch(): sharedKey},
		hex.EncodeToString(l1):             {1: k1},
		hex.EncodeToString(l2):             {1: k2},
	}
	if err := a.svc.refreshGroups(ctx); err != nil {
		t.Fatal(err)
	}

	dialStarted := make(chan struct{})
	releaseDial := make(chan struct{})
	var once sync.Once
	oldDial := dialLANFileClient
	t.Cleanup(func() { dialLANFileClient = oldDial })
	dialLANFileClient = func(ctx context.Context, _ *identity.Identity, _ localstore.Peer, _ string) (lanFileClient, error) {
		once.Do(func() { close(dialStarted) })
		select {
		case <-releaseDial:
			return nil, errors.New("blocked test dial")
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}

	path := filepath.Join(t.TempDir(), "phase-order.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("phase"), 20_000), 0o600); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, sendErr := a.svc.SendFile(ctx, path)
		done <- sendErr
	}()
	select {
	case <-dialStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("LAN attempt did not start")
	}
	rows, err := a.ls.ListTransfers(ctx, true, 20)
	if err != nil || len(rows) != 2 {
		t.Fatalf("outgoing rows while first dial is blocked = %d, %v; want both groups persisted", len(rows), err)
	}
	targets := 0
	for _, row := range rows {
		list, listErr := a.ls.ListFileTargets(ctx, row.TransferID)
		if listErr != nil {
			t.Fatal(listErr)
		}
		targets += len(list)
	}
	if targets != 2 {
		t.Fatalf("targets while first dial is blocked = %d, want 2", targets)
	}
	close(releaseDial)
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("SendFile did not finish after releasing dial")
	}
}

func TestFileFanOutHonorsMaxConcurrentOutgoing(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	sharedKey := bytes.Repeat([]byte{0x4c}, 32)
	a := newDevice(t, h, aID, nil, sharedKey, func(o *Options) {
		o.MaxConcurrentOutgoingFiles = 1
		o.LANFileEndpoint = func([]byte) string { return "192.0.2.11:4433" }
	})
	l1 := bytes.Repeat([]byte{0x75}, 16)
	k1 := bytes.Repeat([]byte{0x6f}, 32)
	l2 := bytes.Repeat([]byte{0x76}, 16)
	k2 := bytes.Repeat([]byte{0x70}, 32)
	addPairGroup(t, a.ls, l1, k1, aID, bID)
	addPairGroup(t, a.ls, l2, k2, aID, cID)
	a.svc.keys = GroupKeyRing{
		hex.EncodeToString(h.rt.GroupID()): {h.rt.Epoch(): sharedKey},
		hex.EncodeToString(l1):             {1: k1},
		hex.EncodeToString(l2):             {1: k2},
	}
	if err := a.svc.refreshGroups(ctx); err != nil {
		t.Fatal(err)
	}
	var active, peak atomic.Int32
	oldDial := dialLANFileClient
	t.Cleanup(func() { dialLANFileClient = oldDial })
	dialLANFileClient = func(ctx context.Context, _ *identity.Identity, _ localstore.Peer, _ string) (lanFileClient, error) {
		now := active.Add(1)
		for {
			previous := peak.Load()
			if now <= previous || peak.CompareAndSwap(previous, now) {
				break
			}
		}
		time.Sleep(30 * time.Millisecond)
		active.Add(-1)
		return nil, errors.New("test dial failure")
	}
	path := filepath.Join(t.TempDir(), "limit.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("limit"), 10_000), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.svc.SendFile(ctx, path); err != nil {
		t.Fatal(err)
	}
	if peak.Load() != 1 {
		t.Fatalf("peak concurrent outgoing dispatches = %d, want 1", peak.Load())
	}
}

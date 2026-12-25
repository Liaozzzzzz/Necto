package main

import (
	"bytes"
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestWaitForTransferReturnsTerminalState(t *testing.T) {
	ctx := context.Background()
	st, err := localstore.Open(ctx, filepath.Join(t.TempDir(), "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	tid := bytes.Repeat([]byte{0x5a}, 16)
	now := time.Now().UnixMilli()
	if err := st.SaveTransfer(ctx, localstore.Transfer{
		TransferID: tid, Direction: localstore.TransferOut, State: localstore.TransferDone,
		Name: "done.bin", Size: 8, BytesDone: 8, Offer: []byte{0xa0},
		CreatedAtMs: now, UpdatedAtMs: now,
	}); err != nil {
		t.Fatal(err)
	}
	state, err := waitForTransfer(ctx, st, tid, time.Second)
	if err != nil || state != localstore.TransferDone {
		t.Fatalf("waitForTransfer = %v, %v; want done, nil", state, err)
	}
}

func TestWaitForTransferTimesOutWhileActive(t *testing.T) {
	ctx := context.Background()
	st, err := localstore.Open(ctx, filepath.Join(t.TempDir(), "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	tid := bytes.Repeat([]byte{0x5b}, 16)
	now := time.Now().UnixMilli()
	if err := st.SaveTransfer(ctx, localstore.Transfer{
		TransferID: tid, Direction: localstore.TransferOut, State: localstore.TransferActive,
		Name: "slow.bin", Size: 8, BytesDone: 2, Offer: []byte{0xa0},
		CreatedAtMs: now, UpdatedAtMs: now,
	}); err != nil {
		t.Fatal(err)
	}
	state, err := waitForTransfer(ctx, st, tid, 30*time.Millisecond)
	if err == nil || state != localstore.TransferActive {
		t.Fatalf("waitForTransfer = %v, %v; want active plus timeout error", state, err)
	}
}

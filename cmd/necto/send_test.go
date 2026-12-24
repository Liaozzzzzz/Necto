package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
)

func seedSendPeer(t *testing.T, st *localstore.Store, name string) *identity.Identity {
	t.Helper()
	id, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	groupID := bytes.Repeat([]byte{0x33}, 16)
	if err := st.UpsertPeer(context.Background(), localstore.Peer{
		DeviceID: id.DeviceID, GroupID: groupID, Name: name, Platform: 2,
		IDPub: id.Ed25519Public, XPub: id.X25519Public, JoinedAtMs: 1,
	}); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestResolveSendRecipients(t *testing.T) {
	ctx := context.Background()
	st, err := localstore.Open(ctx, filepath.Join(t.TempDir(), "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	phone := seedSendPeer(t, st, "Phone")
	laptop := seedSendPeer(t, st, "Laptop")

	cases := []struct {
		name  string
		value string
		want  []byte
	}{
		{"full device id", hex.EncodeToString(phone.DeviceID), phone.DeviceID},
		{"uppercase 0x prefix", "0x" + strings.ToUpper(hex.EncodeToString(laptop.DeviceID)), laptop.DeviceID},
		{"unique display name", "phone", phone.DeviceID},
		{"unique hex prefix", hex.EncodeToString(laptop.DeviceID)[:6], laptop.DeviceID},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := resolveSendRecipients(ctx, st, []string{tc.value})
			if err != nil {
				t.Fatal(err)
			}
			if len(got) != 1 || !bytes.Equal(got[0], tc.want) {
				t.Fatalf("resolveSendRecipients(%q) = %x, want %x", tc.value, got, tc.want)
			}
		})
	}

	got, err := resolveSendRecipients(ctx, st, []string{
		hex.EncodeToString(phone.DeviceID), "PHONE", hex.EncodeToString(phone.DeviceID)[:8],
	})
	if err != nil || len(got) != 1 {
		t.Fatalf("duplicate recipient resolution = %d, %v; want 1, nil", len(got), err)
	}
	if got, err := resolveSendRecipients(ctx, st, nil); err != nil || got != nil {
		t.Fatalf("broadcast resolution = %x, %v; want nil, nil", got, err)
	}
	if _, err := resolveSendRecipients(ctx, st, []string{"Unknown"}); err == nil {
		t.Fatal("unknown recipient resolved without an error")
	}
}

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

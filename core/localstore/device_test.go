package localstore

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"testing"
)

func openUninitialisedStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(context.Background(), t.TempDir()+"/necto.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func rawDeviceID(v byte) []byte {
	return bytes.Repeat([]byte{v}, 16)
}

func TestBindDeviceIDBeforeFallback(t *testing.T) {
	ctx := context.Background()
	st := openUninitialisedStore(t)
	raw := rawDeviceID(0xab)
	want := hex.EncodeToString(raw)
	got, err := st.BindDeviceID(ctx, raw)
	if err != nil || got != want {
		t.Fatalf("BindDeviceID = %q, %v; want %q", got, want, err)
	}
	if got, err := st.EnsureDeviceID(ctx); err != nil || got != want {
		t.Fatalf("EnsureDeviceID after bind = %q, %v", got, err)
	}
	if got, err := st.BindDeviceID(ctx, raw); err != nil || got != want {
		t.Fatalf("BindDeviceID idempotent = %q, %v", got, err)
	}
	if _, err := st.BindDeviceID(ctx, rawDeviceID(0xac)); !errors.Is(err, ErrDeviceIDMismatch) {
		t.Fatalf("different derived id error = %v", err)
	}
	if got, _ := st.EnsureDeviceID(ctx); got != want {
		t.Fatal("mismatched bind overwrote the stored device id")
	}
	path := st.Path()
	_ = st.Close()
	st2, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	if got, err := st2.EnsureDeviceID(ctx); err != nil || got != want {
		t.Fatalf("bound device id lost after reopen: %q, %v", got, err)
	}
}

func TestBindDeviceIDRefusesRandomFallbackOverride(t *testing.T) {
	ctx := context.Background()
	st := openUninitialisedStore(t)
	random, err := st.EnsureDeviceID(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.BindDeviceID(ctx, rawDeviceID(0x42)); !errors.Is(err, ErrDeviceIDMismatch) {
		t.Fatalf("bind after random fallback error = %v", err)
	}
	if got, _ := st.EnsureDeviceID(ctx); got != random {
		t.Fatal("failed bind changed the local device id")
	}
	if _, err := st.BindDeviceID(ctx, make([]byte, 15)); err == nil {
		t.Fatal("short derived device id accepted")
	}
}

func TestRebindUnpairedLegacyDeviceID(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	oldID, err := st.EnsureDeviceID(ctx)
	if err != nil {
		t.Fatal(err)
	}
	ev, err := st.InsertText(ctx, "legacy local clip", 1234)
	if err != nil {
		t.Fatal(err)
	}
	derived := bytes.Repeat([]byte{0x7a}, 16)
	if err := st.SaveSharedGroup(ctx, HubBinding{
		URL: "ws://127.0.0.1:8080/ws/v1", DeviceID: bytes.Repeat([]byte{0x10}, 16),
		IDPub: bytes.Repeat([]byte{0x21}, 32), GroupID: bytes.Repeat([]byte{0x31}, 16),
	}.AsGroup()); err == nil {
		// A valid binding needs a derived id_pub; use a raw meta marker to
		// model a paired database without depending on identity crypto here.
		t.Fatal("expected invalid test binding to fail")
	}
	pairedGroup := bytes.Repeat([]byte{0x32}, 16)
	if err := st.UpsertGroup(ctx, Group{
		GroupID: pairedGroup, Kind: GroupShared, State: GroupActive, CreatedAtMs: 1,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RebindUnpairedDeviceID(ctx, derived); !errors.Is(err, ErrDeviceIDMismatch) {
		t.Fatalf("paired migration error = %v, want ErrDeviceIDMismatch", err)
	}
	if err := st.DeleteGroup(ctx, pairedGroup); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RebindUnpairedDeviceID(ctx, derived); err != nil {
		t.Fatal(err)
	}
	gotID, _ := st.EnsureDeviceID(ctx)
	if gotID == oldID || gotID != hex.EncodeToString(derived) {
		t.Fatalf("device_id after migration = %s, want %x", gotID, derived)
	}
	got, err := st.GetEvent(ctx, ev.ID)
	if err != nil || got.Origin != hex.EncodeToString(derived) {
		t.Fatalf("rewritten legacy event = %+v, %v", got, err)
	}
}

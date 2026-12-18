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

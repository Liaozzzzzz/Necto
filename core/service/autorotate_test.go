package service

import (
	"bytes"
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestAutoRotateLeaderOnlyAmongGoDesktopMembers(t *testing.T) {
	self := bytes.Repeat([]byte{0x22}, 16)
	phone := bytes.Repeat([]byte{0x01}, 16)
	otherDesktop := bytes.Repeat([]byte{0x33}, 16)
	web := bytes.Repeat([]byte{0x00}, 16)
	peers := []localstore.Peer{
		{DeviceID: phone, Platform: uint8(protocol.PlatformAndroid)},
		{DeviceID: web, Platform: uint8(protocol.PlatformWeb)},
		{DeviceID: bytes.Repeat([]byte{0x02}, 16), Platform: uint8(protocol.PlatformServer)},
		{DeviceID: otherDesktop, Platform: uint8(protocol.PlatformLinux)},
	}
	if !autoRotateLeader(self, uint8(protocol.PlatformMacOS), peers) {
		t.Fatal("lowest-id Go desktop member was not elected leader")
	}
	peers = append(peers, localstore.Peer{DeviceID: bytes.Repeat([]byte{0x11}, 16), Platform: uint8(protocol.PlatformWindows)})
	if autoRotateLeader(self, uint8(protocol.PlatformMacOS), peers) {
		t.Fatal("higher-id Go desktop member was elected over a lower-id desktop")
	}
	if autoRotateLeader(self, uint8(protocol.PlatformAndroid), nil) {
		t.Fatal("non-Go platform was allowed to become auto-rotation leader")
	}
	if autoRotateLeader(bytes.Repeat([]byte{0x00}, 16), uint8(protocol.PlatformServer), nil) {
		t.Fatal("server bootstrap platform was allowed to become auto-rotation leader")
	}
}

func TestScheduledRotationRunsWhenCurrentEpochKeyIsOldEnough(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID := newIdentity(t)
	addHubMember(t, h, aID, "Desktop")
	key := bytes.Repeat([]byte{0x7a}, 32)

	ksPath := filepath.Join(t.TempDir(), "keys.db")
	ks, err := keystore.Open(ctx, ksPath, keystore.KeyfileProvider{
		Path: filepath.Join(filepath.Dir(ksPath), "master.key"),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ks.Close() })
	if err := ks.StoreGroupKeys(ctx, h.rt.GroupID(), []keygrant.KeyEntry{{Epoch: h.rt.Epoch(), Key: key}}); err != nil {
		t.Fatal(err)
	}
	// Age the stored key past the 90-day schedule through the same DB file.
	raw, err := sql.Open("sqlite", ksPath)
	if err != nil {
		t.Fatal(err)
	}
	oldMs := time.Now().Add(-91 * 24 * time.Hour).UnixMilli()
	if _, err := raw.ExecContext(ctx, `UPDATE group_keys SET stored_at_ms = ?`, oldMs); err != nil {
		_ = raw.Close()
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}
	storedAt, ok, err := ks.GroupKeyStoredAt(ctx, h.rt.GroupID(), h.rt.Epoch())
	if err != nil || !ok || storedAt != oldMs {
		t.Fatalf("seeded stored_at = %d, %v, %v; want %d", storedAt, ok, err, oldMs)
	}

	a := newDevice(t, h, aID, nil, key, func(o *Options) {
		o.KeyStore = ks
		o.RotateIntervalDays = 90
	})
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	waitFor(t, func() bool { return a.svc.Status().Epoch == 2 }, "scheduled rotation to advance to epoch 2")
	// Rotate installs the new key locally before it announces KeyRotate, so
	// the hub's epoch is applied asynchronously after the local status flips.
	waitFor(t, func() bool { return h.rt.Epoch() == 2 }, "hub to process scheduled KeyRotate")
}

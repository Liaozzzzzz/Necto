package service

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestLocalRosterUsesExplicitTombstonesAndIgnoresMissingMembers(t *testing.T) {
	h := newTestHub(t)
	key := bytes.Repeat([]byte{0x61}, 32)
	aID, bID, cID, dID := newIdentity(t), newIdentity(t), newIdentity(t), newIdentity(t)
	a := newDevice(t, h, aID, []*identity.Identity{bID, cID}, key, func(o *Options) {
		o.LocalOnlyGroup = true
	})
	c := newDevice(t, h, cID, []*identity.Identity{aID, bID, dID}, key, func(o *Options) {
		o.LocalOnlyGroup = true
	})
	ctx := context.Background()

	// This is an old union roster from before B was removed. A has never heard
	// of D, and we deliberately set include_offline=true to emulate an old or
	// buggy sender. A local-only receiver must neither treat missing B as
	// removed nor treat missing D as removed.
	stale := a.svc.localRosterControl(ctx)
	stale.Msg[2] = true
	if err := c.svc.handleDevList(ctx, stale); err != nil {
		t.Fatal(err)
	}
	for _, id := range []*identity.Identity{bID, dID} {
		peer, err := c.ls.GetPeer(ctx, id.DeviceID)
		if err != nil || peer.State != localstore.PeerActive {
			t.Fatalf("omission revoked active peer %x: peer=%+v err=%v", id.DeviceID, peer, err)
		}
	}

	if err := a.ls.RevokePeer(ctx, bID.DeviceID, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	roster := a.svc.localRosterControl(ctx)
	removed, err := codec.GetArray(roster.Msg, 4)
	if err != nil || len(removed) != 1 {
		t.Fatalf("tombstones = %#v, err=%v", removed, err)
	}
	got, _ := codec.AsBytes(removed[0])
	if !bytes.Equal(got, bID.DeviceID) {
		t.Fatalf("tombstone = %x, want %x", got, bID.DeviceID)
	}

	if err := c.svc.handleDevList(ctx, roster); err != nil {
		t.Fatal(err)
	}
	peer, err := c.ls.GetPeer(ctx, bID.DeviceID)
	if err != nil || peer.State != localstore.PeerRevoked {
		t.Fatalf("explicit tombstone did not revoke B: peer=%+v err=%v", peer, err)
	}
	// A is still unaware of D, but this roster was not allowed to remove D.
	peer, err = c.ls.GetPeer(ctx, dID.DeviceID)
	if err != nil || peer.State != localstore.PeerActive {
		t.Fatalf("roster omission revoked D: peer=%+v err=%v", peer, err)
	}

	// Replaying the stale active entry must not undo the tombstone.
	if err := c.svc.handleDevList(ctx, stale); err != nil {
		t.Fatal(err)
	}
	peer, err = c.ls.GetPeer(ctx, bID.DeviceID)
	if err != nil || peer.State != localstore.PeerRevoked {
		t.Fatalf("stale roster resurrected B: peer=%+v err=%v", peer, err)
	}
}

func TestServerBackedDirectRosterCannotChangeMembership(t *testing.T) {
	h := newTestHub(t)
	key := bytes.Repeat([]byte{0x62}, 32)
	aID, bID := newIdentity(t), newIdentity(t)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	if err := a.svc.HandleDirectControl(context.Background(), nil, a.svc.localRosterControl(context.Background())); err != nil {
		t.Fatal(err)
	}
	peer, err := a.ls.GetPeer(context.Background(), bID.DeviceID)
	if err != nil || peer.State != localstore.PeerActive {
		t.Fatalf("direct DevList changed a server-backed roster: peer=%+v err=%v", peer, err)
	}
}

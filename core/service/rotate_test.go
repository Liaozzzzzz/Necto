package service

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestRotateEpochAndRevokeMember(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	addHubMember(t, h, cID, "C")
	oldKey := bytes.Repeat([]byte{0x7a}, 32)
	a := newDevice(t, h, aID, nil, oldKey)
	b := newDevice(t, h, bID, nil, oldKey)
	c := newDevice(t, h, cID, nil, oldKey)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	stopC := startService(t, c.svc)
	defer stopC()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)
	waitConnected(t, c.svc)
	// Initial DevLists teach every device the other members' public keys.
	waitFor(t, func() bool {
		pa, _ := a.ls.ListPeers(ctx, false)
		pb, _ := b.ls.ListPeers(ctx, false)
		pc, _ := c.ls.ListPeers(ctx, false)
		return len(pa) == 2 && len(pb) == 2 && len(pc) == 2
	}, "initial DevList to populate three member peer tables")

	epoch, err := a.svc.Rotate(ctx, RotateOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if epoch != 2 {
		t.Fatalf("rotation epoch = %d, want 2", epoch)
	}
	waitFor(t, func() bool { return h.rt.Epoch() == 2 }, "hub to process KeyRotate epoch 2")
	checkKey := func(d *device, name string) []byte {
		t.Helper()
		var key []byte
		waitFor(t, func() bool {
			var err error
			key, err = d.keys.GroupKey(nil, 2)
			return err == nil && d.svc.Status().Epoch == 2
		}, name+" to install epoch 2 from its KeyGrant")
		return key
	}
	ka := checkKey(a, "A")
	kb := checkKey(b, "B")
	kc := checkKey(c, "C")
	if !bytes.Equal(ka, kb) || !bytes.Equal(kb, kc) {
		t.Fatal("devices installed different epoch 2 keys")
	}
	for _, d := range []*device{a, b, c} {
		devID := d.id.DeviceID
		waitFor(t, func() bool {
			p, err := h.st.ListPendingKeyGrants(ctx, devID, time.Now().UnixMilli(), 10)
			return err == nil && len(p) == 0
		}, "KeyAck to drain epoch 2 grants")
	}

	// A and B can still exchange content under the new epoch.
	if _, err := a.svc.PublishText(ctx, "after rotate"); err != nil {
		t.Fatal(err)
	}
	waitApplied(t, b.applied, "after rotate")

	// Revoke C: C is excluded from the epoch-3 grants, its hub row becomes
	// revoked, and remaining members receive the updated DevList.
	epoch, err = a.svc.Rotate(ctx, RotateOptions{RevokedDeviceID: cID.DeviceID})
	if err != nil {
		t.Fatal(err)
	}
	if epoch != 3 {
		t.Fatalf("revocation epoch = %d, want 3", epoch)
	}
	waitFor(t, func() bool { return h.rt.Epoch() == 3 }, "hub to process KeyRotate/Revoke epoch 3")
	waitFor(t, func() bool {
		m, err := h.st.GetMember(ctx, cID.DeviceID)
		return err == nil && m.State == 1
	}, "hub to mark C revoked")
	waitFor(t, func() bool {
		k, err := b.keys.GroupKey(nil, 3)
		return err == nil && len(k) == 32 && b.svc.Status().Epoch == 3
	}, "B to install epoch 3")
	waitFor(t, func() bool {
		p, err := b.ls.GetPeer(ctx, cID.DeviceID)
		return err == nil && p.State == localstore.PeerRevoked
	}, "B to revoke C from its DevList")
	waitFor(t, func() bool {
		p, err := a.ls.GetPeer(ctx, cID.DeviceID)
		return err == nil && p.State == localstore.PeerRevoked
	}, "A to revoke C in its peer table")
	if _, err := c.keys.GroupKey(nil, 3); err == nil {
		t.Fatal("revoked C somehow installed the epoch 3 key")
	}
	// Stop C's reconnect loop; the hub refuses its handshake after revocation.
	stopC()
	defer func() { stopC = func() {} }()

	if _, err := b.svc.PublishText(ctx, "after revoking C"); err != nil {
		t.Fatal(err)
	}
	waitApplied(t, a.applied, "after revoking C")
	_ = identity.PublicIdentity{}
}

func TestLeaveSharedGroupRevokesSelfAndClearsSharedState(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	oldKey := bytes.Repeat([]byte{0x7b}, 32)
	a := newDevice(t, h, aID, nil, oldKey)
	b := newDevice(t, h, bID, nil, oldKey)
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
	}, "initial DevList to populate peer tables")

	epoch, err := a.svc.LeaveSharedGroup(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if epoch != 2 {
		t.Fatalf("leave epoch = %d, want 2", epoch)
	}
	waitFor(t, func() bool {
		m, err := h.st.GetMember(ctx, aID.DeviceID)
		return err == nil && m.State == 1
	}, "hub to revoke the leaving member")
	waitFor(t, func() bool { return h.rt.Epoch() == 2 }, "hub to advance epoch on leave")
	if _, ok, err := a.ls.SharedGroup(ctx, false); err != nil || ok {
		t.Fatalf("shared group survived leave: ok=%v err=%v", ok, err)
	}
	if _, ok := a.svc.groupContext(h.rt.GroupID()); ok {
		t.Fatal("left shared group still has an active context")
	}
	waitFor(t, func() bool {
		p, err := b.ls.GetPeer(ctx, aID.DeviceID)
		return err == nil && p.State == localstore.PeerRevoked
	}, "remaining member to mark the leaving member revoked")
}

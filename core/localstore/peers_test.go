package localstore

import (
	"bytes"
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func testPeer(t *testing.T, start byte, group []byte, name string, joined int64) Peer {
	t.Helper()
	id, err := identity.Generate(bytes.NewReader(seqBytes(start, 64)))
	if err != nil {
		t.Fatal(err)
	}
	return Peer{
		DeviceID: id.DeviceID, GroupID: append([]byte(nil), group...), Name: name,
		Platform: uint8(protocol.PlatformMacOS), IDPub: id.Ed25519Public, XPub: id.X25519Public,
		Capabilities: uint64(protocol.CapText | protocol.CapHTML),
		JoinedAtMs:   joined, State: PeerActive,
	}
}

func seqBytes(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func TestPeerUpsertListRevoke(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	group := seqBytes(0x44, 16)
	p1 := testPeer(t, 0x10, group, "Laptop", 1000)
	p2 := testPeer(t, 0x80, group, "Phone", 1100)
	if err := st.UpsertPeer(ctx, p1); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertPeer(ctx, p2); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetPeer(ctx, p1.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, p1) {
		t.Fatalf("GetPeer = %+v, want %+v", got, p1)
	}
	all, err := st.ListPeers(ctx, false)
	if err != nil || len(all) != 2 || !bytes.Equal(all[0].DeviceID, p1.DeviceID) ||
		!bytes.Equal(all[1].DeviceID, p2.DeviceID) {
		t.Fatalf("ListPeers = %+v, %v", all, err)
	}

	// Display fields and a newer last_seen can be updated; joined_at stays.
	update := p1
	update.Name = "Renamed Laptop"
	update.Capabilities = uint64(protocol.CapText)
	update.LastSeenMs = 1200
	update.JoinedAtMs = 9999
	if err := st.UpsertPeer(ctx, update); err != nil {
		t.Fatal(err)
	}
	got, _ = st.GetPeer(ctx, p1.DeviceID)
	if got.Name != update.Name || got.Capabilities != update.Capabilities || got.JoinedAtMs != p1.JoinedAtMs ||
		got.LastSeenMs != 1200 || !bytes.Equal(got.DeviceID, p1.DeviceID) {
		t.Fatalf("updated peer = %+v", got)
	}
	older := update
	older.LastSeenMs = 900
	if err := st.UpsertPeer(ctx, older); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.GetPeer(ctx, p1.DeviceID); got.LastSeenMs != 1200 {
		t.Fatalf("last_seen went backwards: %d", got.LastSeenMs)
	}

	// Different public key material / group cannot overwrite an existing row.
	otherGroup := seqBytes(0x55, 16)
	// The same device may belong to several groups: a second membership row
	// is a different (group_id, device_id) key, not a conflict.
	conflict := p1
	conflict.GroupID = otherGroup
	if err := st.UpsertPeer(ctx, conflict); err != nil {
		t.Fatalf("second group membership error = %v", err)
	}
	if err := st.DeleteMember(ctx, otherGroup, p1.DeviceID); err != nil {
		t.Fatalf("delete second group membership: %v", err)
	}
	id2, _ := identity.Generate(bytes.NewReader(seqBytes(0x20, 64)))
	conflict = p1
	conflict.XPub = id2.X25519Public
	if err := st.UpsertPeer(ctx, conflict); !errors.Is(err, ErrPeerConflict) {
		t.Fatalf("x_pub conflict error = %v", err)
	}
	// A changed id_pub that still derives its own device_id is simply another
	// peer, not a mutation of p1.
	other := testPeer(t, 0x50, group, "Other", 1300)
	if err := st.UpsertPeer(ctx, other); err != nil {
		t.Fatal(err)
	}

	// State changes go through RevokePeer, not UpsertPeer.
	toRevoke := p2
	toRevoke.State = PeerRevoked
	toRevoke.RevokedAtMs = 2000
	if err := st.UpsertPeer(ctx, toRevoke); !errors.Is(err, ErrPeerStateConflict) {
		t.Fatalf("UpsertPeer revocation error = %v", err)
	}
	if err := st.RevokePeer(ctx, p2.DeviceID, 2000); err != nil {
		t.Fatal(err)
	}
	if err := st.RevokePeer(ctx, p2.DeviceID, 3000); err != nil {
		t.Fatalf("idempotent RevokePeer = %v", err)
	}
	revoked, err := st.GetPeer(ctx, p2.DeviceID)
	if err != nil || revoked.State != PeerRevoked || revoked.RevokedAtMs != 2000 {
		t.Fatalf("revoked peer = %+v, %v", revoked, err)
	}
	if err := st.UpsertPeer(ctx, p2); !errors.Is(err, ErrPeerRevoked) {
		t.Fatalf("resurrect revoked peer error = %v", err)
	}
	active, err := st.ListPeers(ctx, false)
	if err != nil || len(active) != 2 {
		t.Fatalf("active peers after revoke = %+v, %v", active, err)
	}
	withRevoked, _ := st.ListPeers(ctx, true)
	if len(withRevoked) != 3 || withRevoked[2].State != PeerRevoked ||
		!bytes.Equal(withRevoked[2].DeviceID, p2.DeviceID) {
		t.Fatalf("peers with revoked = %+v", withRevoked)
	}
	if err := st.RevokePeer(ctx, seqBytes(0xff, 16), 100); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing peer revoke error = %v", err)
	}
	if _, err := st.GetPeer(ctx, seqBytes(0xee, 16)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing peer Get = %v", err)
	}
	if err := st.RevokePeer(ctx, p1.DeviceID, 0); err == nil {
		t.Fatal("zero revoked_at_ms accepted")
	}
	// HasCapability exposes the stored bits without losing unknown ones.
	if !got.HasCapability(protocol.CapText) || got.HasCapability(protocol.CapFileDrop) {
		t.Fatal("capability query is wrong")
	}

	// Peers survive reopening.
	path := st.Path()
	_ = st.Close()
	st2, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	reopened, err := st2.GetPeer(ctx, p1.DeviceID)
	if err != nil || reopened.Name != update.Name {
		t.Fatalf("peer after reopen = %+v, %v", reopened, err)
	}
}

func TestPeerValidation(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	id, _ := identity.Generate(bytes.NewReader(seqBytes(0x10, 64)))
	valid := Peer{
		DeviceID: id.DeviceID, GroupID: seqBytes(1, 16), Name: "x", Platform: 1,
		IDPub: id.Ed25519Public, XPub: id.X25519Public, JoinedAtMs: 1,
	}
	mutations := []func(*Peer){
		func(p *Peer) { p.DeviceID = p.DeviceID[:15] },
		func(p *Peer) { p.GroupID = p.GroupID[:15] },
		func(p *Peer) { p.IDPub = p.IDPub[:31] },
		func(p *Peer) { p.XPub = p.XPub[:31] },
		func(p *Peer) { p.DeviceID = seqBytes(0x99, 16) },
		func(p *Peer) { p.State = PeerState(9) },
		func(p *Peer) { p.State = PeerRevoked },
		func(p *Peer) { p.RevokedAtMs = 1 },
	}
	for i, mutate := range mutations {
		p := valid
		mutate(&p)
		if err := p.Validate(); err == nil {
			t.Errorf("bad peer %d Validate accepted", i)
		}
		if err := st.UpsertPeer(ctx, p); err == nil {
			t.Errorf("bad peer %d Upsert accepted", i)
		}
	}
	if err := st.UpsertPeer(ctx, valid); err != nil {
		t.Fatalf("valid peer rejected: %v", err)
	}
}

func TestListDevicesSkipsPendingLocalGroupMembers(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	group := seqBytes(0x55, 16)
	peer := testPeer(t, 0x20, group, "Pending peer", 100)
	if err := st.UpsertGroup(ctx, Group{
		GroupID: group, Kind: GroupLocalPair, State: GroupPending,
		CreatedAtMs: 1, PendingExpiresAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertPeer(ctx, peer); err != nil {
		t.Fatal(err)
	}
	if devices, err := st.ListDevices(ctx); err != nil || len(devices) != 0 {
		t.Fatalf("pending local group leaked into ListDevices: %+v, %v", devices, err)
	}
	if err := st.SetGroupState(ctx, group, GroupActive); err != nil {
		t.Fatal(err)
	}
	devices, err := st.ListDevices(ctx)
	if err != nil || len(devices) != 1 || !bytes.Equal(devices[0].DeviceID, peer.DeviceID) {
		t.Fatalf("active local peer missing from ListDevices: %+v, %v", devices, err)
	}
}

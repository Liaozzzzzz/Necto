package service

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/itemstate"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// Local-pair ItemState has no per-recipient delivery rows, but the transport
// must still offer the group-addressed envelope to a connected peer.
func TestLocalGroupItemStateIsOfferedOnDirectSession(t *testing.T) {
	ctx := context.Background()
	st, err := localstore.Open(ctx, t.TempDir()+"/necto.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	aID, bID := newIdentity(t), newIdentity(t)
	keys := GroupKeyRing{}
	svc, err := New(ctx, Options{
		Store: st, Identity: aID, Keys: keys,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()
	g, err := svc.CreateLocalGroup(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMember(ctx, localstore.Peer{
		DeviceID: bID.DeviceID, GroupID: g.GroupID, Name: "B", Platform: 2,
		IDPub: bID.Ed25519Public, XPub: bID.X25519Public, JoinedAtMs: 2,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetGroupState(ctx, g.GroupID, localstore.GroupActive); err != nil {
		t.Fatal(err)
	}
	if err := svc.refreshGroups(ctx); err != nil {
		t.Fatal(err)
	}
	client := &countingHubClient{}
	svc.addDirectClient(bID.DeviceID, client)
	originID, _ := ids.RandomID(16)
	actionID, _ := ids.RandomID(16)
	if err := svc.sendItemStateToGroup(ctx, g.GroupID, itemstate.ItemState{
		OriginDevice: aID.DeviceID, OriginID: originID, Op: itemstate.OpPin,
		Lamport: 1, Actor: aID.DeviceID, ActionID: actionID,
	}); err != nil {
		t.Fatal(err)
	}
	if client.sent == 0 {
		t.Fatal("local ItemState stayed in outbox; no envelope was offered to the connected peer")
	}
	env, err := envelope.Decode(client.payloads[0])
	if err != nil {
		t.Fatal(err)
	}
	if env.BodyType != protocol.MsgItemState || len(env.Recipients) != 1 ||
		string(env.Recipients[0]) != string(bID.DeviceID) {
		t.Fatalf("offered envelope = type %#x recipients %x", env.BodyType, env.Recipients)
	}
}

func TestGroupRecipientAuthorization(t *testing.T) {
	_, self := newIdentity(t), newIdentity(t)
	_, peer := newIdentity(t), newIdentity(t)
	_, outsider := newIdentity(t), newIdentity(t)
	gc := &GroupContext{
		ID: make([]byte, 16),
		Members: []localstore.Peer{
			{DeviceID: peer.DeviceID, State: localstore.PeerActive},
		},
	}
	if !groupEnvelopeRecipientAllowed(gc, nil, self.DeviceID) {
		t.Fatal("empty recipients should remain a broadcast")
	}
	if !groupEnvelopeRecipientAllowed(gc, [][]byte{self.DeviceID, peer.DeviceID}, self.DeviceID) {
		t.Fatal("self + active member should be allowed")
	}
	if groupEnvelopeRecipientAllowed(gc, [][]byte{peer.DeviceID}, self.DeviceID) {
		t.Fatal("an envelope addressed only to another member must be rejected")
	}
	if groupEnvelopeRecipientAllowed(gc, [][]byte{self.DeviceID, outsider.DeviceID}, self.DeviceID) {
		t.Fatal("an outsider in the recipient list must be rejected")
	}
}

func TestIsSharedGroupIDRequiresARegisteredSharedGroup(t *testing.T) {
	shared := bytes.Repeat([]byte{0x30}, 16)
	local := bytes.Repeat([]byte{0x31}, 16)
	unknown := bytes.Repeat([]byte{0x32}, 16)
	svc := &Service{groups: map[string]*GroupContext{
		string(shared): {ID: shared, Kind: localstore.GroupShared},
		string(local):  {ID: local, Kind: localstore.GroupLocalPair},
	}}
	if !svc.isSharedGroupID(shared) {
		t.Fatal("registered shared group was not recognized")
	}
	for _, id := range [][]byte{local, unknown, make([]byte, 16), nil, append([]byte(nil), shared[:15]...)} {
		if svc.isSharedGroupID(id) {
			t.Fatalf("group %x was treated as a shared group", id)
		}
	}
}

func TestPendingLocalGroupIsInactiveUntilPairingAndExpires(t *testing.T) {
	ctx := context.Background()
	st, err := localstore.Open(ctx, t.TempDir()+"/necto.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	aID, bID := newIdentity(t), newIdentity(t)
	keys := GroupKeyRing{}
	svc, err := New(ctx, Options{
		Store: st, Identity: aID, Keys: keys,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()
	g, err := svc.CreateLocalGroup(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if g.State != localstore.GroupPending {
		t.Fatalf("new local group state = %d, want pending", g.State)
	}
	if _, ok := svc.groupContext(g.GroupID); ok {
		t.Fatal("pending local group is in the active group context registry")
	}
	if _, err := svc.CreateLocalInvitation(ctx, g.GroupID, InvitationOptions{TTL: time.Minute}); err != nil {
		t.Fatalf("invitation for pending group: %v", err)
	}
	// Even if a routing row already exists, an invitation-only group is not an
	// effective recipient source for broadcast sends.
	if err := st.UpsertMember(ctx, localstore.Peer{
		DeviceID: bID.DeviceID, GroupID: g.GroupID, Name: "B", Platform: 2,
		IDPub: bID.Ed25519Public, XPub: bID.X25519Public, JoinedAtMs: 2,
	}); err != nil {
		t.Fatal(err)
	}
	if allowed, _, err := svc.contentRecipients(ctx, protocol.ContentTypeText, nil); err != nil || len(allowed) != 0 {
		t.Fatalf("pending local group seeded broadcast recipients: %x, %v", allowed, err)
	}
	if err := svc.persistLocalPairPeer(ctx, &pairing.Result{
		GroupID: g.GroupID, PeerDeviceID: bID.DeviceID,
		PeerEd25519Public: bID.Ed25519Public, PeerX25519Public: bID.X25519Public,
		PeerName: "B", PeerPlatform: 2,
	}, "B", svc.now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if got, err := st.GetGroup(ctx, g.GroupID); err != nil || got.State != localstore.GroupActive {
		t.Fatalf("paired local group = %+v, %v; want active", got, err)
	}
	if _, ok := svc.groupContext(g.GroupID); !ok {
		t.Fatal("paired local group is not active in the registry")
	}

	expired, err := svc.CreateLocalGroup(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetPendingExpiresAt(ctx, expired.GroupID, svc.now().UnixMilli()-1); err != nil {
		t.Fatal(err)
	}
	if err := svc.RefreshGroups(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetGroup(ctx, expired.GroupID); err == nil {
		t.Fatal("expired pending local group survived refresh")
	}
	if _, err := keys.GroupKey(expired.GroupID, 1); err == nil {
		t.Fatal("expired pending local group key survived refresh")
	}
}

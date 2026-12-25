package service

import (
	"context"
	"io"
	"log/slog"
	"testing"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/itemstate"
	"github.com/liaozzzzzz/necto/core/localstore"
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

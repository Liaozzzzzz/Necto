package service

import (
	"bytes"
	"context"
	cryptorand "crypto/rand"
	"testing"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/itemstate"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// A device may replay another device's winning state record to a group that
// joined later. The sender of that envelope is therefore not necessarily the
// actor stored in the signed body (design §9.4).
func TestItemStateAcceptsReplayedActorDistinctFromSender(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	addHubMember(t, h, cID, "C")
	key := bytes.Repeat([]byte{0x4c}, 32)
	c := newDevice(t, h, cID, []*identity.Identity{aID, bID}, key)

	nowMs := c.svc.now().UnixMilli()
	originID := bytes.Repeat([]byte{0x31}, 16)
	eventID := bytes.Repeat([]byte{0x32}, 16)
	actionID := bytes.Repeat([]byte{0x33}, 16)
	if err := c.ls.CreateItem(ctx, localstore.Item{
		OriginDevice: aID.DeviceID, OriginID: originID, EventID: eventID,
		ContentID: bytes.Repeat([]byte{0x34}, 32), CreatedAtMs: nowMs,
		Groups: [][]byte{h.rt.GroupID()},
	}); err != nil {
		t.Fatal(err)
	}
	body, err := (itemstate.ItemState{
		OriginID: originID, OriginDevice: aID.DeviceID,
		Op: itemstate.OpPin, Lamport: 1, Actor: bID.DeviceID, ActionID: actionID,
	}).Encode()
	if err != nil {
		t.Fatal(err)
	}
	msgID, err := ids.NewMsgID(nowMs)
	if err != nil {
		t.Fatal(err)
	}
	env, err := envelope.SealCBOR(envelope.Header{
		Version: envelope.Version, GroupID: h.rt.GroupID(), Epoch: h.rt.Epoch(),
		Sender: bID.DeviceID, MsgID: msgID, SentAtMs: nowMs, TTLMs: uint64(clipDeliveryTTLMs),
		Recipients: [][]byte{cID.DeviceID}, BodyType: protocol.MsgItemState,
	}, key, bID.Ed25519Private, body, cryptorand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	peer, err := c.ls.GetMember(ctx, h.rt.GroupID(), bID.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.svc.handleItemStateEnvelope(ctx, &countingHubClient{}, env, key, peer); err != nil {
		t.Fatal(err)
	}
	state, err := c.ls.GetItemState(ctx, aID.DeviceID, originID)
	if err != nil {
		t.Fatal(err)
	}
	if !state.Pinned || state.PinActor == nil || !bytes.Equal(state.PinActor, bID.DeviceID) {
		t.Fatalf("replayed state did not apply with its original actor: %+v", state)
	}
}

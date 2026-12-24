package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/wss"
)

func TestQueuedKeyGrantIsInstalledAndAckedOnConnect(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	oldKey := bytes.Repeat([]byte{0x51}, 32)
	newKey := bytes.Repeat([]byte{0x52}, 32)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, oldKey)

	g, err := keygrant.Seal(rand.Reader, h.rt.GroupID(), bID.DeviceID, bID.X25519Public, 2,
		[]keygrant.KeyEntry{{Epoch: 2, Key: newKey}}, time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := h.st.EnqueueKeyGrant(ctx, g, aID.DeviceID, time.Now().UnixMilli(), 0); err != nil {
		t.Fatal(err)
	}

	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		k, err := b.keys.GroupKey(nil, 2)
		return err == nil && bytes.Equal(k, newKey) && b.svc.Status().Epoch == 2
	}, "B to install epoch 2 key from queued KeyGrant")
	waitFor(t, func() bool {
		pending, err := h.st.ListPendingKeyGrants(ctx, bID.DeviceID, time.Now().UnixMilli(), 10)
		return err == nil && len(pending) == 0
	}, "B's KeyAck to mark the queued grant acknowledged")
}

func TestOnlineKeyGrantPushFromMember(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	oldKey := bytes.Repeat([]byte{0x61}, 32)
	newKey := bytes.Repeat([]byte{0x62}, 32)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, oldKey)
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, b.svc)

	// A is another authenticated member. It sends the KeyGrant through the
	// same SEALED kind=KeyGrant path the service uses for rotation.
	hubPub := ed25519.PublicKey(append([]byte(nil), h.rt.Identity().Ed25519Public...))
	aClient, err := wss.Dial(ctx, h.wsURL, wss.ClientConfig{
		Identity: aID, AllowUnpaired: false,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, h.rt.DeviceID()) {
				return hubPub, nil
			}
			return nil, handshake.ErrUnknownPeer
		}, Rand: rand.Reader,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer aClient.Close()
	g, err := keygrant.Seal(rand.Reader, h.rt.GroupID(), bID.DeviceID, bID.X25519Public, 3,
		[]keygrant.KeyEntry{{Epoch: 3, Key: newKey}}, time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	body, err := g.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if err := aClient.SendMessage(frame.Message{Kind: frame.SealedKeyGrant, Payload: body}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		k, err := b.keys.GroupKey(nil, 3)
		return err == nil && bytes.Equal(k, newKey) && b.svc.Status().Epoch == 3
	}, "online KeyGrant push to install epoch 3")
	waitFor(t, func() bool {
		pending, err := h.st.ListPendingKeyGrants(ctx, bID.DeviceID, time.Now().UnixMilli(), 10)
		return err == nil && len(pending) == 0
	}, "online KeyGrant to be acknowledged")
}

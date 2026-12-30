package service

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestClipPinAndDeleteSyncAcrossDevices(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop A")
	addHubMember(t, h, bID, "Laptop B")
	key := bytes.Repeat([]byte{0x4a}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	ev, err := a.svc.PublishText(context.Background(), "pin me across devices")
	if err != nil {
		t.Fatal(err)
	}
	waitApplied(t, b.applied, "pin me across devices")

	if _, err := a.svc.SetPinned(context.Background(), ev.ID, true); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		got, err := b.ls.GetEvent(context.Background(), ev.ID)
		return err == nil && got.Pinned
	}, "B to see the remote pin")
	if _, err := b.svc.SetPinned(context.Background(), ev.ID, false); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		got, err := a.ls.GetEvent(context.Background(), ev.ID)
		return err == nil && !got.Pinned
	}, "A to see the remote unpin")

	if err := a.svc.DeleteClipboardEvent(context.Background(), ev.ID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		_, err := b.ls.GetEvent(context.Background(), ev.ID)
		return errors.Is(err, localstore.ErrNotFound)
	}, "B to apply the remote delete")
}

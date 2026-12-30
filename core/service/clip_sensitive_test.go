package service

import (
	"bytes"
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestSensitiveRemoteClipIsStoredButNotApplied(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop A")
	addHubMember(t, h, bID, "Laptop B")
	key := bytes.Repeat([]byte{0x4b}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	text := "password=hunter2 not for auto apply"
	ev, err := a.ls.InsertTextWithFlags(context.Background(), text, time.Now().UnixMilli(),
		localstore.ContentFlags{Sensitive: true, SensitiveRule: "password_field"})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.svc.RepublishEvent(context.Background(), ev.ID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		got, err := b.ls.GetEvent(context.Background(), ev.ID)
		return err == nil && got.Sensitive && got.ApplyState == 2
	}, "B to store the confirmed-sensitive clip without applying it")
	select {
	case applied := <-b.applied:
		t.Fatalf("sensitive clip was auto-applied: %q", applied)
	case <-time.After(200 * time.Millisecond):
	}
	// The sender gets an explicit receipt: B stored the clip for manual use.
	u, _ := uuid.Parse(ev.ID)
	waitFor(t, func() bool {
		rows, err := a.ls.DeliveriesForEvent(context.Background(), u[:])
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryStored
	}, "sender delivery ledger to record the sensitive clip as received")

	// Retrying the delivery must keep reporting "received" instead of turning
	// the duplicate into a failure because the clip was not auto-applied.
	if err := a.svc.RetryDelivery(context.Background(), ev.ID, bID.DeviceID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		rows, err := a.ls.DeliveriesForEvent(context.Background(), u[:])
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryStored
	}, "sender delivery ledger to retain the stored receipt after retry")
	select {
	case applied := <-b.applied:
		t.Fatalf("duplicate sensitive clip was auto-applied: %q", applied)
	case <-time.After(200 * time.Millisecond):
	}
}

func TestHTMLFallsBackToTextWhenRichWriterUnavailable(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop A")
	addHubMember(t, h, bID, "Laptop B")
	key := bytes.Repeat([]byte{0x4c}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key, func(o *Options) {
		o.ApplyClip = func(ctx context.Context, clip clipboard.ClipPut) error {
			return fmt.Errorf("%w: no rich HTML writer", ErrClipboardUnsupported)
		}
	})
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	html := []byte("<html><body><p>Hello <b>degraded</b> world</p><script>ignore me</script></body></html>")
	ev, err := a.ls.InsertContent(context.Background(), int(protocol.KindHTML), html, "Hello degraded world", time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	if err := a.svc.PublishCapturedClip(context.Background(), ev, CapturedClip{
		Kind: protocol.KindHTML, Payload: html,
	}); err != nil {
		t.Fatal(err)
	}
	waitApplied(t, b.applied, "Hello degraded world")
	waitFor(t, func() bool {
		got, err := b.ls.GetEvent(context.Background(), ev.ID)
		return err == nil && got.ApplyState == 1 && got.DegradedFrom == int(protocol.KindHTML)
	}, "B degraded event state")
}

package service

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestServiceSyncsInlineRichClipboard(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x71}, 32)
	applied := make(chan clipboard.ClipPut, 4)
	a := newDevice(t, h, aID, nil, key)
	b := newDevice(t, h, bID, nil, key, func(o *Options) {
		o.ApplyClip = func(_ context.Context, clip clipboard.ClipPut) error {
			applied <- clip
			return nil
		}
	})
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 1
	}, "sender to learn the receiver")

	html := []byte("<p>hello <b>rich</b></p>")
	ev, err := a.ls.InsertContent(ctx, int(protocol.KindHTML), html, "hello rich", time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	preview := "hello rich"
	if err := a.svc.PublishCapturedClip(ctx, ev, CapturedClip{
		Kind: protocol.KindHTML, Payload: html, Preview: &preview,
	}); err != nil {
		t.Fatal(err)
	}
	var got clipboard.ClipPut
	select {
	case got = <-applied:
	case <-time.After(5 * time.Second):
		t.Fatal("receiver's ApplyClip callback was not called")
	}
	if got.Kind != protocol.KindHTML || !bytes.Equal(got.Payload.Inline, html) ||
		got.ContentID == nil || got.Preview == nil || *got.Preview != "hello rich" {
		t.Fatalf("applied rich clip = %+v", got)
	}
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliveryAcked
	}, "sender to receive the ClipAck for rich HTML")

	list, err := b.ls.List(ctx, localstore.HistoryQuery{})
	if err != nil || len(list) != 1 || list[0].Kind != int(protocol.KindHTML) || list[0].Preview != "hello rich" {
		t.Fatalf("receiver rich history = %+v, %v", list, err)
	}
	kind, payload, err := b.ls.GetEventContent(ctx, list[0].ID)
	if err != nil || kind != int(protocol.KindHTML) || !bytes.Equal(payload, html) {
		t.Fatalf("receiver stored rich content = kind %d %q, %v", kind, payload, err)
	}
}

func TestRichClipWithoutApplyHandlerIsSkipped(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Sender")
	addHubMember(t, h, bID, "Receiver")
	key := bytes.Repeat([]byte{0x72}, 32)
	a := newDevice(t, h, aID, nil, key)
	b := newDevice(t, h, bID, nil, key)
	stopA := startService(t, a.svc)
	defer stopA()
	stopB := startService(t, b.svc)
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 1
	}, "sender to learn the receiver")
	rtf := []byte(`{\rtf1\ansi hello}`)
	ev, err := a.ls.InsertContent(ctx, int(protocol.KindRTF), rtf, "hello", time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	if err := a.svc.PublishCapturedClip(ctx, ev, CapturedClip{Kind: protocol.KindRTF, Payload: rtf}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		rows, err := a.svc.EventDeliveries(ctx, ev.ID)
		return err == nil && len(rows) == 1 && rows[0].State == localstore.DeliverySkipped
	}, "receiver without ApplyClip to skip rich RTF with a terminal ClipAck")
	rows, _ := a.svc.EventDeliveries(ctx, ev.ID)
	if len(rows) != 1 || rows[0].Reason != "no clipboard applier configured" {
		t.Fatalf("skipped rich delivery = %+v", rows)
	}
	// The verified event is retained in history so a missing platform writer
	// does not lose content; its apply_state stays new.
	list, _ := b.ls.List(ctx, localstore.HistoryQuery{})
	if len(list) != 1 || list[0].Kind != int(protocol.KindRTF) || list[0].ApplyState != 0 {
		t.Fatalf("skipped rich receiver history = %+v", list)
	}
}

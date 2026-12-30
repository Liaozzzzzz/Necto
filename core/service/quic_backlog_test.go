package service

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// A large outbox in both directions used to fill both QUIC stream flow-control
// windows: each side wrote its backlog before reading the other direction, and
// the 10s write deadline then closed the connection with "remote: bye".
// A reconnect must not repeat that loop.
func TestQUICLargeBidirectionalBacklogKeepsConnection(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "sender")
	addHubMember(t, h, bID, "receiver")
	key := bytes.Repeat([]byte{0x46}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key, func(o *Options) {
		o.ApplyText = func(context.Context, string) error { return nil }
	})
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key, func(o *Options) {
		o.ApplyText = func(context.Context, string) error { return nil }
	})
	events := make(chan ConnectionEvent, 16)
	b.svc.onConnectionChanged = func(ev ConnectionEvent) { events <- ev }
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)

	message := strings.Repeat("x", 20<<10)
	for i := 0; i < 64; i++ {
		if _, err := a.svc.PublishText(context.Background(), message); err != nil {
			t.Fatal(err)
		}
		if _, err := b.svc.PublishText(context.Background(), message); err != nil {
			t.Fatal(err)
		}
	}

	stopB := startService(t, b.svc)
	defer stopB()
	select {
	case ev := <-events:
		if !ev.Connected || ev.Transport != "quic" {
			t.Fatalf("initial connection event = %+v, want connected over quic", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for the initial connection")
	}
	select {
	case ev := <-events:
		t.Fatalf("connection did not survive the queued backlog: %+v", ev)
	case <-time.After(12 * time.Second):
	}
	if st := b.svc.Status(); !st.Connected || st.Transport != "quic" {
		t.Fatalf("connection status after draining the backlog = %+v", st)
	}
}

func TestQUICLargeBlobBacklogKeepsConnection(t *testing.T) {
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "sender")
	addHubMember(t, h, bID, "receiver")
	key := bytes.Repeat([]byte{0x47}, 32)
	applied := make(chan []byte, 1)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key, func(o *Options) {
		o.ApplyText = func(context.Context, string) error { return nil }
	})
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key, func(o *Options) {
		o.ApplyText = func(context.Context, string) error { return nil }
		o.ApplyClip = func(_ context.Context, clip clipboard.ClipPut) error {
			applied <- append([]byte(nil), clip.Payload.Inline...)
			return nil
		}
	})
	events := make(chan ConnectionEvent, 16)
	b.svc.onConnectionChanged = func(ev ConnectionEvent) { events <- ev }
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)

	png := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, bytes.Repeat([]byte{0x5a}, 350<<10)...)
	ev, err := a.ls.InsertContent(context.Background(), int(protocol.KindImagePNG), png, "large png", time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	mime := "image/png"
	if err := a.svc.PublishCapturedClip(context.Background(), ev, CapturedClip{
		Kind: protocol.KindImagePNG, Payload: png, Mime: &mime,
	}); err != nil {
		t.Fatal(err)
	}

	message := strings.Repeat("x", 20<<10)
	for i := 0; i < 64; i++ {
		if _, err := a.svc.PublishText(context.Background(), message); err != nil {
			t.Fatal(err)
		}
		if _, err := b.svc.PublishText(context.Background(), message); err != nil {
			t.Fatal(err)
		}
	}

	stopB := startService(t, b.svc)
	defer stopB()
	select {
	case ev := <-events:
		if !ev.Connected || ev.Transport != "quic" {
			t.Fatalf("initial connection event = %+v, want connected over quic", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for the initial connection")
	}
	select {
	case ev := <-events:
		t.Fatalf("connection did not survive the queued blob backlog: %+v", ev)
	case <-time.After(12 * time.Second):
	}
	select {
	case got := <-applied:
		if !bytes.Equal(got, png) {
			t.Fatal("large PNG differs")
		}
	case <-time.After(60 * time.Second):
		t.Fatal("large PNG was not applied within 60s")
	}
}

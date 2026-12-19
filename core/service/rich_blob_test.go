package service

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestLargeTextBlobRoundTrip(t *testing.T) {
	h := newTestHub(t)
	ai, bi := newIdentity(t), newIdentity(t)
	addHubMember(t, h, ai, "a")
	addHubMember(t, h, bi, "b")
	key := bytes.Repeat([]byte{9}, 32)
	a := newDevice(t, h, ai, []*identity.Identity{bi}, key)
	b := newDevice(t, h, bi, []*identity.Identity{ai}, key)
	stopA, stopB := startService(t, a.svc), startService(t, b.svc)
	defer stopA()
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	text := string(bytes.Repeat([]byte("large text "), 30_000))
	ev, err := a.ls.InsertText(context.Background(), text, time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	if err := a.svc.PublishCaptured(context.Background(), ev, text); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-b.applied:
		if got != text {
			t.Fatalf("applied text length = %d, want %d", len(got), len(text))
		}
	case <-time.After(10 * time.Second):
		t.Fatal("large text was not applied on the receiver")
	}
}

func TestLargeHTMLBlobRoundTrip(t *testing.T) {
	h := newTestHub(t)
	ai, bi := newIdentity(t), newIdentity(t)
	addHubMember(t, h, ai, "a")
	addHubMember(t, h, bi, "b")
	key := bytes.Repeat([]byte{10}, 32)
	applied := make(chan []byte, 1)
	a := newDevice(t, h, ai, []*identity.Identity{bi}, key)
	b := newDevice(t, h, bi, []*identity.Identity{ai}, key, func(o *Options) {
		o.ApplyClip = func(_ context.Context, clip clipboard.ClipPut) error {
			applied <- append([]byte(nil), clip.Payload.Inline...)
			return nil
		}
	})
	stopA, stopB := startService(t, a.svc), startService(t, b.svc)
	defer stopA()
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	html := append(append([]byte("<html><body>"), bytes.Repeat([]byte("x"), 300<<10)...), []byte("</body></html>")...)
	ev, err := a.ls.InsertContent(context.Background(), int(protocol.KindHTML), html, "large html", time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	mime := "text/html"
	if err := a.svc.PublishCapturedClip(context.Background(), ev, CapturedClip{
		Kind: protocol.KindHTML, Payload: html, Mime: &mime, Preview: ptrString("large html"),
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-applied:
		if !bytes.Equal(got, html) {
			t.Fatalf("applied HTML length = %d, want %d", len(got), len(html))
		}
	case <-time.After(10 * time.Second):
		t.Fatal("large HTML was not applied on the receiver")
	}
}

func TestFileListClipboardRoundTrip(t *testing.T) {
	h := newTestHub(t)
	ai, bi := newIdentity(t), newIdentity(t)
	addHubMember(t, h, ai, "a")
	addHubMember(t, h, bi, "b")
	key := bytes.Repeat([]byte{11}, 32)
	applied := make(chan []string, 1)
	a := newDevice(t, h, ai, []*identity.Identity{bi}, key)
	b := newDevice(t, h, bi, []*identity.Identity{ai}, key, func(o *Options) {
		o.ApplyFileList = func(_ context.Context, _ clipboard.ClipPut, files []string) error {
			applied <- append([]string(nil), files...)
			return nil
		}
	})
	stopA, stopB := startService(t, a.svc), startService(t, b.svc)
	defer stopA()
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)

	path := filepath.Join(t.TempDir(), "shared.bin")
	data := bytes.Repeat([]byte("file-list"), 20_000)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.svc.PublishCapturedFileList(context.Background(), []string{path}); err != nil {
		t.Fatal(err)
	}
	select {
	case files := <-applied:
		if len(files) != 1 {
			t.Fatalf("applied files = %d, want 1", len(files))
		}
		got, err := os.ReadFile(files[0])
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got, data) {
			t.Fatal("file-list copied bytes differ")
		}
	case <-time.After(15 * time.Second):
		t.Fatal("file list was not applied on the receiver")
	}
}

func ptrString(s string) *string { return &s }

func TestLargePNGBlobRoundTrip(t *testing.T) {
	h := newTestHub(t)
	ai, bi := newIdentity(t), newIdentity(t)
	addHubMember(t, h, ai, "a")
	addHubMember(t, h, bi, "b")
	key := bytes.Repeat([]byte{12}, 32)
	applied := make(chan []byte, 1)
	a := newDevice(t, h, ai, []*identity.Identity{bi}, key)
	b := newDevice(t, h, bi, []*identity.Identity{ai}, key, func(o *Options) {
		o.ApplyClip = func(_ context.Context, clip clipboard.ClipPut) error {
			applied <- append([]byte(nil), clip.Payload.Inline...)
			return nil
		}
	})
	stopA, stopB := startService(t, a.svc), startService(t, b.svc)
	defer stopA()
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)
	png := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, bytes.Repeat([]byte{0x5a}, 300<<10)...)
	ev, err := a.ls.InsertContent(context.Background(), int(protocol.KindImagePNG), png, "large png", time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	mime := "image/png"
	if err := a.svc.PublishCapturedClip(context.Background(), ev, CapturedClip{Kind: protocol.KindImagePNG, Payload: png, Mime: &mime}); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-applied:
		if !bytes.Equal(got, png) {
			t.Fatal("large PNG differs")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("large PNG was not applied")
	}
}

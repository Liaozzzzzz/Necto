//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"testing"

	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestRichClipboardCaptureAndApplyFromHistory(t *testing.T) {
	env := newAppTestEnv(t)
	a, clip := env.app, env.clip
	if _, err := a.pollClipboard(false); err != nil {
		t.Fatal(err)
	}
	html := []byte("<strong>hello rich</strong>")
	clip.copyRich(protocol.KindHTML, html, "hello rich")
	res, err := a.pollClipboard(false)
	if err != nil || !res.Captured || res.Event == nil {
		t.Fatalf("rich capture = %+v, %v", res, err)
	}
	ev := *res.Event
	if ev.Kind != int(protocol.KindHTML) || ev.Preview != "hello rich" {
		t.Fatalf("rich history event = %+v", ev)
	}
	kind, payload, err := a.store.GetEventContent(context.Background(), ev.ID)
	if err != nil || kind != int(protocol.KindHTML) || !bytes.Equal(payload, html) {
		t.Fatalf("stored rich content = kind %d %q, %v", kind, payload, err)
	}
	detail, err := a.GetEvent(ev.ID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Text != "" || detail.Kind != int(protocol.KindHTML) {
		t.Fatalf("rich detail = %+v", detail)
	}
	if detail.ContentBase64 != base64.StdEncoding.EncodeToString(html) {
		t.Fatalf("rich detail preview payload = %q", detail.ContentBase64)
	}

	// Applying a rich history item must use WriteClip rather than writing the
	// binary payload as UTF-8 text.
	clip.copyText("another clipboard value")
	if _, err := a.ApplyEvent(ev.ID); err != nil {
		t.Fatal(err)
	}
	clip.mu.Lock()
	defer clip.mu.Unlock()
	if clip.richWrites != 1 || clip.writes != 1 || !bytes.Equal(clip.html, html) || clip.text != "" {
		t.Fatalf("fake rich clipboard after apply: richWrites=%d writes=%d html=%q text=%q",
			clip.richWrites, clip.writes, clip.html, clip.text)
	}
}

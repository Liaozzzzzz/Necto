//go:build windows || darwin

package main

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestSendTextRequiresContentAndPairing(t *testing.T) {
	env := newAppTestEnv(t)
	before := env.clip.snapshotCount()

	if _, err := env.app.SendText("   "); err == nil ||
		!strings.Contains(err.Error(), "请输入要发送的文字") {
		t.Fatalf("empty SendText error = %v", err)
	}
	if _, err := env.app.SendText("not paired yet"); err == nil ||
		!strings.Contains(err.Error(), "请先完成配对") {
		t.Fatalf("unpaired SendText error = %v", err)
	}
	if after := env.clip.snapshotCount(); after != before {
		t.Fatalf("SendText read the clipboard (%d -> %d snapshots)", before, after)
	}
	if events, err := env.app.GetHistory(HistoryQuery{}); err != nil || len(events) != 0 {
		t.Fatalf("failed SendText wrote history: %+v, %v", events, err)
	}
}

func TestSendTextPublishesWithoutTouchingClipboard(t *testing.T) {
	f := newDesktopPairFixture(t)
	env := newAppTestEnv(t)
	if _, err := env.app.JoinHub(f.inviteURI); err != nil {
		t.Fatalf("JoinHub: %v", err)
	}
	deadline := time.Now().Add(6 * time.Second)
	for {
		status, err := env.app.GetStatus()
		if err == nil && status.Paired && status.Online {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("desktop did not become paired and online: %+v, %v", status, err)
		}
		time.Sleep(20 * time.Millisecond)
	}

	beforeSnapshots := env.clip.snapshotCount()
	const text = "发送一段主动输入的文字"
	event, err := env.app.SendText(text)
	if err != nil {
		t.Fatalf("SendText: %v", err)
	}
	if event.Preview != text || event.Kind != 0 || !event.Local {
		t.Fatalf("SendText event = %+v", event)
	}
	if after := env.clip.snapshotCount(); after != beforeSnapshots {
		t.Fatalf("SendText read the clipboard (%d -> %d snapshots)", beforeSnapshots, after)
	}
	detail, err := env.app.GetEvent(event.ID)
	if err != nil || detail.Text != text {
		t.Fatalf("sent event detail = %+v, %v", detail, err)
	}
	outbox, err := env.app.store.ListOutbox(context.Background(), "clip", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(outbox) == 0 {
		t.Fatal("SendText did not enqueue a clipboard message")
	}
}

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
	if event.Preview != text || event.Kind != 0 || !event.Local || !event.SentByUser {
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

func TestSendTextKeepsSensitiveTextLocal(t *testing.T) {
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

	const text = "password: hunter2 do not send"
	before, err := env.app.store.ListOutbox(context.Background(), "clip", 50)
	if err != nil {
		t.Fatal(err)
	}
	event, err := env.app.SendText(text)
	if err != nil {
		t.Fatalf("SendText: %v", err)
	}
	if !event.Sensitive || event.SensitiveRule == "" || event.SentByUser {
		t.Fatalf("sensitive SendText event = %+v", event)
	}
	detail, err := env.app.GetEvent(event.ID)
	if err != nil || detail.Text != text || !detail.Sensitive {
		t.Fatalf("sensitive SendText detail = %+v, %v", detail, err)
	}
	after, err := env.app.store.ListOutbox(context.Background(), "clip", 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != len(before) {
		t.Fatalf("sensitive SendText was queued: before=%d after=%d", len(before), len(after))
	}
}

func TestExplicitClipboardSendIsMarkedButAutoCaptureIsNot(t *testing.T) {
	env := newAppTestEnv(t)
	a, clip := env.app, env.clip

	// The first poll only establishes the watcher baseline.
	if _, err := a.pollClipboard(false); err != nil {
		t.Fatal(err)
	}
	clip.copyText("自动捕获的文字")
	auto, err := a.pollClipboard(false)
	if err != nil || !auto.Captured || auto.Event == nil {
		t.Fatalf("auto capture = %+v, %v", auto, err)
	}
	if auto.Event.SentByUser {
		t.Fatal("automatic clipboard capture was marked as explicitly sent")
	}

	clip.copyText("主动发送的文字")
	sent, err := a.CaptureCurrentClipboard()
	if err != nil || !sent.Captured || sent.Event == nil {
		t.Fatalf("explicit capture = %+v, %v", sent, err)
	}
	if !sent.Event.SentByUser {
		t.Fatal("explicitly sent clipboard capture was not marked")
	}
	detail, err := a.store.GetEvent(context.Background(), sent.Event.ID)
	if err != nil || !detail.SentByUser {
		t.Fatalf("persisted sent marker = %+v, %v", detail, err)
	}
	events, err := a.GetHistory(HistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	for _, event := range events {
		if event.ID == sent.Event.ID && !event.SentByUser {
			t.Fatal("history list lost the explicit-send marker")
		}
		if event.ID == auto.Event.ID && event.SentByUser {
			t.Fatal("history list invented an explicit-send marker")
		}
	}
}

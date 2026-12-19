//go:build windows || darwin

package main

import (
	"testing"
)

func TestHeuristicSensitiveCaptureIsStoredLocally(t *testing.T) {
	env := newAppTestEnv(t)
	app, clip := env.app, env.clip
	_, _ = app.pollClipboard(false)
	clip.copyText("password=hunter2 do not sync")
	res, err := app.pollClipboard(false)
	if err != nil {
		t.Fatal(err)
	}
	if !res.Captured || res.Event == nil {
		t.Fatalf("sensitive heuristic capture was not stored: %+v", res)
	}
	if !res.Event.Sensitive || res.Event.SensitiveRule == "" {
		t.Fatalf("sensitive flags missing: %+v", res.Event)
	}
	events, err := app.GetHistory(HistoryQuery{})
	if err != nil || len(events) != 1 || !events[0].Sensitive {
		t.Fatalf("history missing sensitive flag: %+v, %v", events, err)
	}
	excluded, err := app.GetHistory(HistoryQuery{ExcludeSensitive: true})
	if err != nil || len(excluded) != 0 {
		t.Fatalf("exclude-sensitive filter = %+v, %v", excluded, err)
	}
	kind := 0
	byKind, err := app.GetHistory(HistoryQuery{Kind: &kind})
	if err != nil || len(byKind) != 1 {
		t.Fatalf("kind filter = %+v, %v", byKind, err)
	}
}

func TestBlockedForegroundAppSkipsCapture(t *testing.T) {
	old := foregroundAppNamesFn
	foregroundAppNamesFn = func() []string { return []string{"KeePassXC.exe"} }
	t.Cleanup(func() { foregroundAppNamesFn = old })
	env := newAppTestEnv(t)
	app, clip := env.app, env.clip
	_, _ = app.pollClipboard(false)
	clip.copyText("a password from a blocked app")
	res, err := app.pollClipboard(false)
	if err != nil {
		t.Fatal(err)
	}
	if res.Captured || res.Reason != "blocked" {
		t.Fatalf("blocked app capture = %+v", res)
	}
	if events, _ := app.GetHistory(HistoryQuery{}); len(events) != 0 {
		t.Fatalf("blocked capture entered history: %+v", events)
	}
}

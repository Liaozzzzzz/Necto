//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
)

func saveTestTransfer(t *testing.T, app *DesktopApp, id byte, direction localstore.TransferDirection,
	state localstore.TransferState, name string, at time.Time) {
	t.Helper()
	row := localstore.Transfer{
		TransferID: bytes.Repeat([]byte{id}, 16), Direction: direction, State: state,
		Name: name, Size: 2048, Offer: []byte{0xa0}, CreatedAtMs: at.UnixMilli(),
		UpdatedAtMs: at.UnixMilli(), BytesDone: 512,
	}
	if state == localstore.TransferDone {
		row.BytesDone = 2048
	}
	if state == localstore.TransferFailed {
		row.Error = "receiver reported failure: disk full"
	}
	if direction == localstore.TransferIn {
		row.Sender = bytes.Repeat([]byte{0x55}, 16)
		row.LocalPath = "C:/Users/test/Downloads/" + name
	}
	if err := app.store.SaveTransfer(context.Background(), row); err != nil {
		t.Fatal(err)
	}
}

func TestFileHistoryFiltersSearchAndSummary(t *testing.T) {
	env := newAppTestEnv(t)
	app := env.app
	// Keep every fixture on the same local calendar day even when a test run
	// crosses midnight (now-3h would otherwise belong to "yesterday").
	localNow := time.Now()
	now := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), 12, 0, 0, 0, localNow.Location())
	app.now = func() time.Time { return now }
	saveTestTransfer(t, app, 1, localstore.TransferOut, localstore.TransferActive, "季度报告.pdf", now.Add(-2*time.Hour))
	saveTestTransfer(t, app, 2, localstore.TransferIn, localstore.TransferFailed, "合同.docx", now.Add(-time.Hour))
	saveTestTransfer(t, app, 3, localstore.TransferOut, localstore.TransferDone, "设计稿.zip", now.Add(-3*time.Hour))

	all, err := app.GetFileHistory(FileHistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if all.Total != 3 || len(all.Items) != 3 || all.Items[0].Name != "合同.docx" {
		t.Fatalf("all file history = %+v", all)
	}
	if all.Summary.Sent != 2 || all.Summary.Received != 1 || all.Summary.Active != 1 || all.Summary.Failed != 1 {
		t.Fatalf("file summary = %+v", all.Summary)
	}
	if all.Items[0].Direction != "in" || all.Items[0].LocalPath == "" || all.Items[0].Error == "" {
		t.Fatalf("received item lost local path or error: %+v", all.Items[0])
	}

	incoming, err := app.GetFileHistory(FileHistoryQuery{Direction: "in"})
	if err != nil || incoming.Total != 1 || incoming.Items[0].Name != "合同.docx" {
		t.Fatalf("incoming filter = %+v, %v", incoming, err)
	}
	failed, err := app.GetFileHistory(FileHistoryQuery{
		Query: "DISK FULL", Status: "failed", TimeRange: "today",
	})
	if err != nil || failed.Total != 1 || failed.Items[0].Name != "合同.docx" {
		t.Fatalf("failed search = %+v, %v", failed, err)
	}
	done, err := app.GetFileHistory(FileHistoryQuery{Status: "done"})
	if err != nil || done.Total != 1 || done.Items[0].State != "done" {
		t.Fatalf("done filter = %+v, %v", done, err)
	}
	page, err := app.GetFileHistory(FileHistoryQuery{Limit: 1, Offset: 1})
	if err != nil || page.Total != 3 || len(page.Items) != 1 || !page.HasMore {
		t.Fatalf("paged file history = %+v, %v", page, err)
	}
	if _, err := app.GetFileHistory(FileHistoryQuery{Status: "bogus"}); err == nil {
		t.Fatal("unknown status filter was accepted")
	}
}

func TestFileHistoryReflectsItemPinAndDeleteState(t *testing.T) {
	env := newAppTestEnv(t)
	app := env.app
	now := time.Now()
	transferID := bytes.Repeat([]byte{0x71}, 16)
	originID := bytes.Repeat([]byte{0x72}, 16)
	if err := app.store.SaveTransfer(context.Background(), localstore.Transfer{
		TransferID: transferID, Direction: localstore.TransferOut, State: localstore.TransferDone,
		Name: "pinned.pdf", Size: 32, Offer: []byte{0xa0}, CreatedAtMs: now.UnixMilli(),
		UpdatedAtMs: now.UnixMilli(), BytesDone: 32,
		OriginDevice: bytes.Repeat([]byte{0x73}, 16), OriginID: originID,
	}); err != nil {
		t.Fatal(err)
	}
	originDevice := bytes.Repeat([]byte{0x73}, 16)
	if err := app.store.PutItemState(context.Background(), localstore.ItemState{
		OriginDevice: originDevice, OriginID: originID, Pinned: true, UpdatedAtMs: now.UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	history, err := app.GetFileHistory(FileHistoryQuery{})
	if err != nil || len(history.Items) != 1 || !history.Items[0].Pinned {
		t.Fatalf("pinned file history = %+v, %v", history, err)
	}
	if err := app.store.PutItemState(context.Background(), localstore.ItemState{
		OriginDevice: originDevice, OriginID: originID, Pinned: true, Deleted: true,
		UpdatedAtMs: now.UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	history, err = app.GetFileHistory(FileHistoryQuery{})
	if err != nil || history.Total != 0 || len(history.Items) != 0 || history.Summary.Sent != 0 {
		t.Fatalf("deleted file history = %+v, %v", history, err)
	}
}

func TestSettingsUpdateChangesDownloadDirectory(t *testing.T) {
	env := newAppTestEnv(t)
	app := env.app
	before, err := app.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if before.DefaultDownloadDir == "" || before.DownloadDir == "" {
		t.Fatalf("settings missing download defaults: %+v", before)
	}
	dir := filepath.Join(env.root, "incoming-files")
	updated, err := app.UpdateSettings(SettingsUpdate{
		DeviceName: "书房电脑", ClipboardEnabled: true, PollIntervalMs: 750,
		DownloadDir: dir,
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.DownloadDir != dir {
		t.Fatalf("download dir = %q, want %q", updated.DownloadDir, dir)
	}
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		t.Fatalf("download dir was not created: %v, %v", info, err)
	}
	if _, err := app.UpdateSettings(SettingsUpdate{
		DeviceName: "书房电脑", ClipboardEnabled: true, PollIntervalMs: 750,
		DownloadDir: "relative/path",
	}); err == nil {
		t.Fatal("relative download dir was accepted")
	}
	if _, err := app.UpdateSettings(SettingsUpdate{
		DeviceName: "书房电脑", ClipboardEnabled: true, PollIntervalMs: 750,
		DownloadDir: filepath.Join(dir, "not-a-dir"),
	}); err != nil {
		// Creating an absolute subdirectory is allowed.
		t.Fatal(err)
	}
	file := filepath.Join(env.root, "blocking-file")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := app.UpdateSettings(SettingsUpdate{
		DeviceName: "书房电脑", ClipboardEnabled: true, PollIntervalMs: 750, DownloadDir: file,
	}); err == nil {
		t.Fatal("file path was accepted as download directory")
	}
	if _, err := app.GetEvent("not-a-real-event"); !errors.Is(err, localstore.ErrNotFound) {
		t.Fatalf("unrelated history lookup changed: %v", err)
	}
}

func TestCancelTransferRejectsInvalidAndUnknownRequests(t *testing.T) {
	env := newAppTestEnv(t)
	if _, err := env.app.CancelTransfer("not-a-transfer-id"); err == nil {
		t.Fatal("CancelTransfer accepted a malformed transfer id")
	}
	if _, err := env.app.CancelTransfer("0123456789abcdef0123456789abcdef"); err == nil {
		t.Fatal("CancelTransfer accepted an unknown/inactive transfer")
	}
}

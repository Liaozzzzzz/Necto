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
	if err != nil || done.Total != 1 || done.Items[0].Name != "设计稿.zip" {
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

func TestFileHistoryAggregatesGroupCopiesByOrigin(t *testing.T) {
	env := newAppTestEnv(t)
	app := env.app
	now := time.Now()
	originDevice := bytes.Repeat([]byte{0x31}, 16)
	originID := bytes.Repeat([]byte{0x32}, 16)
	groupA := bytes.Repeat([]byte{0x41}, 16)
	groupB := bytes.Repeat([]byte{0x42}, 16)
	transferA := bytes.Repeat([]byte{0x51}, 16)
	transferB := bytes.Repeat([]byte{0x52}, 16)
	peerA := bytes.Repeat([]byte{0x61}, 16)
	peerB := bytes.Repeat([]byte{0x62}, 16)
	ctx := context.Background()
	for _, row := range []localstore.Transfer{
		{TransferID: transferA, Direction: localstore.TransferOut, State: localstore.TransferDone,
			Name: "big.bin", Size: 100, Offer: []byte{0xa0}, CreatedAtMs: now.UnixMilli(),
			UpdatedAtMs: now.UnixMilli(), BytesDone: 100, OriginDevice: originDevice,
			OriginID: originID, GroupID: groupA},
		{TransferID: transferB, Direction: localstore.TransferOut, State: localstore.TransferActive,
			Name: "big.bin", Size: 100, Offer: []byte{0xa0}, CreatedAtMs: now.UnixMilli(),
			UpdatedAtMs: now.UnixMilli(), BytesDone: 10, OriginDevice: originDevice,
			OriginID: originID, GroupID: groupB},
	} {
		if err := app.store.SaveTransfer(ctx, row); err != nil {
			t.Fatal(err)
		}
	}
	for _, step := range []struct {
		transfer, peer []byte
		state          localstore.FileTargetState
	}{
		{transferA, peerA, localstore.FileTargetDelivered},
		{transferB, peerB, localstore.FileTargetPending},
	} {
		if err := app.store.AddFileTargets(ctx, step.transfer, [][]byte{step.peer}, now.UnixMilli()); err != nil {
			t.Fatal(err)
		}
		if _, err := app.store.SetFileTargetState(ctx, step.transfer, step.peer,
			step.state, "", now.UnixMilli()); err != nil {
			t.Fatal(err)
		}
	}

	result, err := app.GetFileHistory(FileHistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if result.Total != 1 || len(result.Items) != 1 {
		t.Fatalf("grouped file history = %+v", result)
	}
	item := result.Items[0]
	if len(item.TransferIDs) != 2 || len(item.Targets) != 2 {
		t.Fatalf("item did not aggregate both group copies: %+v", item)
	}
	if item.DeliveryState != "pending" {
		t.Fatalf("delivery = %q, want pending", item.DeliveryState)
	}
	if len(item.DeliveryPeers) != 2 ||
		item.DeliveryPeers[hexID(peerA)].State != "delivered" ||
		item.DeliveryPeers[hexID(peerB)].State != "pending" {
		t.Fatalf("deliveryPeers = %+v", item.DeliveryPeers)
	}
	byPeer := map[string]DesktopFileTarget{}
	for _, target := range item.Targets {
		byPeer[target.PeerID] = target
	}
	if len(byPeer[hexID(peerA)].TransferIDs) != 1 || len(byPeer[hexID(peerB)].TransferIDs) != 1 {
		t.Fatalf("target transfer ids = %+v", item.Targets)
	}
}

func TestFileHistoryReceiveOutcomeUsesReasonLikeTheMobileApp(t *testing.T) {
	env := newAppTestEnv(t)
	app := env.app
	now := time.Now()
	sender := bytes.Repeat([]byte{0x21}, 16)
	tests := []struct {
		id         byte
		state      localstore.TransferState
		errText    string
		wantState  string
		wantReason string
	}{
		{0x01, localstore.TransferCancelled, "checksum_mismatch", "failed", "checksum_mismatch"},
		{0x02, localstore.TransferRejected, "receive_disabled:file", "failed", "receive_disabled:file"},
		{0x03, localstore.TransferRejected, "recipient_declined", "declined", "recipient_declined"},
		{0x04, localstore.TransferCancelled, "sender_cancelled", "cancelled", "sender_cancelled"},
		{0x05, localstore.TransferFailed, "storage_full", "failed", "storage_full"},
	}
	for _, test := range tests {
		id := bytes.Repeat([]byte{test.id}, 16)
		origin := bytes.Repeat([]byte{test.id + 0x10}, 16)
		if err := app.store.SaveTransfer(context.Background(), localstore.Transfer{
			TransferID: id, Direction: localstore.TransferIn, State: test.state,
			Name: "incoming.bin", Size: 8, Offer: []byte{0xa0}, Sender: sender,
			OriginDevice: sender, OriginID: origin, Error: test.errText,
			CreatedAtMs: now.UnixMilli(), UpdatedAtMs: now.UnixMilli(),
		}); err != nil {
			t.Fatal(err)
		}
		history, err := app.GetFileHistory(FileHistoryQuery{Query: "incoming.bin", Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		var item *FileHistoryItem
		for index := range history.Items {
			if history.Items[index].OriginID == hexID(origin) {
				item = &history.Items[index]
				break
			}
		}
		if item == nil {
			t.Fatalf("item %x not found", test.id)
		}
		if item.ReceiveState != test.wantState || item.Error != test.wantReason {
			t.Fatalf("state=%q error=%q, want %q %q", item.ReceiveState, item.Error, test.wantState, test.wantReason)
		}
	}
}

func TestFileHistoryAggregateReasonAndProgressAcrossCopies(t *testing.T) {
	env := newAppTestEnv(t)
	app := env.app
	now := time.Now()
	originDevice := bytes.Repeat([]byte{0x91}, 16)
	originID := bytes.Repeat([]byte{0x92}, 16)
	ctx := context.Background()
	copies := []struct {
		id      byte
		group   byte
		state   localstore.TransferState
		errText string
		bytes   int64
		updated time.Time
		target  byte
		tstate  localstore.FileTargetState
		reason  string
	}{
		{0x01, 0x41, localstore.TransferDone, "", 100, now.Add(-3 * time.Second), 0x61, localstore.FileTargetDelivered, ""},
		{0x02, 0x42, localstore.TransferRejected, "recipient_declined", 100, now.Add(-2 * time.Second), 0x62, localstore.FileTargetRejected, "recipient_declined"},
		{0x03, 0x43, localstore.TransferCancelled, "cancelled", 40, now.Add(-time.Second), 0x63, localstore.FileTargetCancelled, "cancelled"},
	}
	for _, c := range copies {
		row := localstore.Transfer{
			TransferID: bytes.Repeat([]byte{c.id}, 16), Direction: localstore.TransferOut,
			State: c.state, Name: "mixed.bin", Size: 100, Offer: []byte{0xa0},
			OriginDevice: originDevice, OriginID: originID, GroupID: bytes.Repeat([]byte{c.group}, 16),
			BytesDone: c.bytes, Error: c.errText, CreatedAtMs: now.UnixMilli(), UpdatedAtMs: c.updated.UnixMilli(),
		}
		if err := app.store.SaveTransfer(ctx, row); err != nil {
			t.Fatal(err)
		}
		if err := app.store.AddFileTargets(ctx, row.TransferID, [][]byte{bytes.Repeat([]byte{c.target}, 16)}, now.UnixMilli()); err != nil {
			t.Fatal(err)
		}
		if _, err := app.store.SetFileTargetState(ctx, row.TransferID, bytes.Repeat([]byte{c.target}, 16), c.tstate, c.reason, c.updated.UnixMilli()); err != nil {
			t.Fatal(err)
		}
	}
	history, err := app.GetFileHistory(FileHistoryQuery{})
	if err != nil || len(history.Items) != 1 {
		t.Fatalf("history = %+v, %v", history, err)
	}
	item := history.Items[0]
	if item.DeliveryState != "declined" || item.DeliveryReason != "recipient_declined" {
		t.Fatalf("delivery state/reason = %q/%q, want declined/recipient_declined", item.DeliveryState, item.DeliveryReason)
	}
}

func TestFileTargetOutcomeNormalizesLegacyTokens(t *testing.T) {
	tests := []struct {
		state  localstore.FileTargetState
		reason string
		want   string
	}{
		{localstore.FileTargetCancelled, "checksum_mismatch", "failed"},
		{localstore.FileTargetCancelled, "storage_full", "failed"},
		{localstore.FileTargetCancelled, "timeout", "failed"},
		{localstore.FileTargetCancelled, "cancelled", "cancelled"},
		{localstore.FileTargetRejected, "recipient_declined", "declined"},
		{localstore.FileTargetRejected, "recipient_cancelled", "cancelled"},
		{localstore.FileTargetRejected, "checksum_mismatch", "failed"},
		{localstore.FileTargetFailed, "receiver rejected file offer: too large", "rejected"},
		{localstore.FileTargetFailed, "receiver rejected file offer: recipient_declined", "declined"},
	}
	for _, test := range tests {
		if got := fileTargetOutcome(test.state, test.reason); got != test.want {
			t.Fatalf("fileTargetOutcome(%v, %q) = %q, want %q", test.state, test.reason, got, test.want)
		}
	}
}

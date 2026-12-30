//go:build windows || darwin

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/liaozzzzzz/necto/core/localstore"
)

func TestLocalFileActionsUseRecordedPathNotWebviewInput(t *testing.T) {
	env := newAppTestEnv(t)
	app := env.app
	dir := t.TempDir()
	path := filepath.Join(dir, "photo.png")
	content := []byte("not-a-real-png-but-readable")
	if err := os.WriteFile(path, content, 0o600); err != nil {
		t.Fatal(err)
	}
	mime := "image/png"
	id := bytes.Repeat([]byte{0x31}, 16)
	if err := app.store.SaveTransfer(context.Background(), localstore.Transfer{
		TransferID: id, Direction: localstore.TransferIn, State: localstore.TransferDone,
		Name: "photo.png", Size: uint64(len(content)), Mime: &mime, LocalPath: path,
		Offer: []byte{0xa0}, CreatedAtMs: 1, UpdatedAtMs: 2, BytesDone: int64(len(content)),
	}); err != nil {
		t.Fatal(err)
	}

	old := launchLocalPath
	t.Cleanup(func() { launchLocalPath = old })
	var calls [][2]string
	launchLocalPath = func(kind, target string) error {
		calls = append(calls, [2]string{kind, target})
		return nil
	}
	idHex := hex.EncodeToString(id)
	if err := app.OpenLocalFile(idHex); err != nil {
		t.Fatal(err)
	}
	if err := app.RevealLocalFile(idHex); err != nil {
		t.Fatal(err)
	}
	if len(calls) != 2 || calls[0][0] != "open" || calls[1][0] != "reveal" || calls[0][1] != path || calls[1][1] != path {
		t.Fatalf("launch calls = %#v", calls)
	}

	preview, err := app.GetLocalFilePreview(idHex)
	if err != nil {
		t.Fatal(err)
	}
	want := "data:image/png;base64," + base64.StdEncoding.EncodeToString(content)
	if preview != want {
		t.Fatalf("preview = %q, want %q", preview, want)
	}
}

func TestLocalFilePreviewHandlesNonImageMissingAndCopiedPath(t *testing.T) {
	env := newAppTestEnv(t)
	app := env.app
	dir := t.TempDir()
	txt := filepath.Join(dir, "notes.txt")
	if err := os.WriteFile(txt, []byte("plain text"), 0o600); err != nil {
		t.Fatal(err)
	}
	txtMime := "text/plain"
	txtID := bytes.Repeat([]byte{0x32}, 16)
	if err := app.store.SaveTransfer(context.Background(), localstore.Transfer{
		TransferID: txtID, Direction: localstore.TransferIn, State: localstore.TransferDone,
		Name: "notes.txt", Size: 10, Mime: &txtMime, LocalPath: txt, Offer: []byte{0xa0},
		CreatedAtMs: 1, UpdatedAtMs: 2,
	}); err != nil {
		t.Fatal(err)
	}
	preview, err := app.GetLocalFilePreview(hex.EncodeToString(txtID))
	if err != nil || preview != "" {
		t.Fatalf("non-image preview = %q, %v", preview, err)
	}

	missingID := bytes.Repeat([]byte{0x33}, 16)
	if err := app.store.SaveTransfer(context.Background(), localstore.Transfer{
		TransferID: missingID, Direction: localstore.TransferIn, State: localstore.TransferDone,
		Name: "gone.png", Size: 10, Mime: &txtMime, LocalPath: filepath.Join(dir, "gone.png"),
		Offer: []byte{0xa0}, CreatedAtMs: 1, UpdatedAtMs: 2,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := app.GetLocalFilePreview(hex.EncodeToString(missingID)); err == nil {
		t.Fatal("missing saved file produced a preview")
	}

	// A representative row can be missing the path while another group copy
	// carries the completed download. Resolve through the shared origin.
	png := filepath.Join(dir, "copy.png")
	if err := os.WriteFile(png, []byte("copy-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	originDevice := bytes.Repeat([]byte{0x34}, 16)
	originID := bytes.Repeat([]byte{0x35}, 16)
	emptyID := bytes.Repeat([]byte{0x36}, 16)
	doneID := bytes.Repeat([]byte{0x37}, 16)
	pngMime := "image/png"
	for _, row := range []localstore.Transfer{
		{TransferID: emptyID, Direction: localstore.TransferIn, State: localstore.TransferDone,
			Name: "copy.png", Size: 10, Mime: &pngMime, Offer: []byte{0xa0},
			OriginDevice: originDevice, OriginID: originID, CreatedAtMs: 1, UpdatedAtMs: 2},
		{TransferID: doneID, Direction: localstore.TransferIn, State: localstore.TransferDone,
			Name: "copy.png", Size: 10, Mime: &pngMime, LocalPath: png, Offer: []byte{0xa0},
			OriginDevice: originDevice, OriginID: originID, CreatedAtMs: 1, UpdatedAtMs: 2},
	} {
		if err := app.store.SaveTransfer(context.Background(), row); err != nil {
			t.Fatal(err)
		}
	}
	preview, err = app.GetLocalFilePreview(hex.EncodeToString(emptyID))
	if err != nil || !strings.HasPrefix(preview, "data:image/png;base64,") {
		t.Fatalf("copied path preview = %q, %v", preview, err)
	}

	outgoingID := bytes.Repeat([]byte{0x38}, 16)
	if err := app.store.SaveTransfer(context.Background(), localstore.Transfer{
		TransferID: outgoingID, Direction: localstore.TransferOut, State: localstore.TransferDone,
		Name: "sent.png", Size: 10, Mime: &pngMime, LocalPath: png, Offer: []byte{0xa0},
		CreatedAtMs: 1, UpdatedAtMs: 2,
	}); err != nil {
		t.Fatal(err)
	}
	if err := app.OpenLocalFile(hex.EncodeToString(outgoingID)); err == nil {
		t.Fatal("outgoing transfer was opened through the incoming-file path")
	}
	if err := app.OpenLocalFile("not-hex"); err == nil {
		t.Fatal("invalid transfer id was accepted")
	}
}

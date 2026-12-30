package service

import (
	"context"
	"io"
	"log/slog"
	"path/filepath"
	"testing"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestLargeClipboardCaptureSucceedsWithoutActiveGroup(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	ls, err := localstore.Open(ctx, filepath.Join(root, "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer ls.Close()
	chunks, err := cas.Open(filepath.Join(root, "chunks"))
	if err != nil {
		t.Fatal(err)
	}
	id := newIdentity(t)
	svc, err := New(ctx, Options{
		Store: ls, Identity: id, Keys: MapKeyRing{}, ChunkStore: chunks,
		DownloadDir: t.TempDir(), Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	payload := make([]byte, protocol.InlineThreshold+1)
	for i := range payload {
		payload[i] = byte('a' + i%26)
	}
	ev, err := ls.InsertContent(ctx, int(protocol.KindHTML), payload, "large local", 1000)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.PublishCapturedClip(ctx, ev, CapturedClip{
		Kind: protocol.KindHTML, Payload: payload,
	}); err != nil {
		t.Fatalf("no-group large capture returned an error: %v", err)
	}
}

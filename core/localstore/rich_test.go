package localstore

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/ids"
)

func TestInsertContentAndRemoteRichKinds(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	html := []byte("<p>hello</p>")
	ev, err := st.InsertContent(ctx, 1, html, "", 1000)
	if err != nil {
		t.Fatal(err)
	}
	if ev.Kind != 1 || ev.Preview != "HTML" || ev.SizeBytes != int64(len(html)) || ev.Seq != 1 {
		t.Fatalf("local rich event = %+v", ev)
	}
	kind, payload, err := st.GetEventContent(ctx, ev.ID)
	if err != nil || kind != 1 || !bytes.Equal(payload, html) {
		t.Fatalf("GetEventContent = %d %q, %v", kind, payload, err)
	}
	detail, err := st.GetEvent(ctx, ev.ID)
	if err != nil || detail.Text != "" || detail.Preview != "HTML" {
		t.Fatalf("GetEvent rich detail = %+v, %v", detail, err)
	}
	if list, err := st.List(ctx, HistoryQuery{Query: "hello"}); err != nil || len(list) != 1 || list[0].Kind != 1 {
		t.Fatalf("rich history search = %+v, %v", list, err)
	}

	eventID := bytes.Repeat([]byte{0x41}, 16)
	origin := bytes.Repeat([]byte{0x42}, 16)
	png := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	remote, err := st.InsertRemoteContent(ctx, RemoteContent{
		EventID: eventID, Origin: origin, OriginID: bytes.Repeat([]byte{0x51}, 16), Seq: 7, ContentID: ids.ContentID(uint8(3), png),
		Kind: 3, Payload: png, Preview: "", CreatedAtMs: 2000, ReceivedAtMs: 2100,
	})
	if err != nil {
		t.Fatal(err)
	}
	if remote.Kind != 3 || remote.Preview != "PNG 图片" || remote.SizeBytes != int64(len(png)) {
		t.Fatalf("remote rich event = %+v", remote)
	}
	if _, err := st.InsertRemoteContent(ctx, RemoteContent{
		EventID: eventID, Origin: origin, OriginID: bytes.Repeat([]byte{0x51}, 16), Seq: 7, ContentID: ids.ContentID(uint8(3), png),
		Kind: 3, Payload: png, CreatedAtMs: 2000, ReceivedAtMs: 2200,
	}); !errors.Is(err, ErrDuplicateEvent) {
		t.Fatalf("duplicate remote rich content error = %v", err)
	}
	if _, err := st.InsertRemoteContent(ctx, RemoteContent{
		EventID: bytes.Repeat([]byte{0x43}, 16), Origin: origin, OriginID: bytes.Repeat([]byte{0x52}, 16), Seq: 8,
		ContentID: ids.ContentID(uint8(3), []byte("wrong")), Kind: 3, Payload: png,
		CreatedAtMs: 2000, ReceivedAtMs: 2200,
	}); err == nil {
		t.Fatal("mismatched rich content_id accepted")
	}
	if _, err := st.InsertContent(ctx, 1, nil, "", 1000); err == nil {
		t.Fatal("empty rich payload accepted")
	}
}

package localstore

import (
	"bytes"
	"context"
	"testing"

	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestHistoryFTSSearchAndFilters(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	cn, err := st.InsertText(ctx, "今天天气很好，适合散步", 1000)
	if err != nil {
		t.Fatal(err)
	}
	en, err := st.InsertText(ctx, "hello world from go", 2000)
	if err != nil {
		t.Fatal(err)
	}
	html, err := st.InsertContent(ctx, int(protocol.KindHTML), []byte("<p>隐藏文字 hello 网页</p>"), "网页", 3000)
	if err != nil {
		t.Fatal(err)
	}
	secret, err := st.InsertTextWithFlags(ctx, "ghp_secret should never be indexed", 4000,
		ContentFlags{Sensitive: true, SensitiveRule: "token_prefix"})
	if err != nil {
		t.Fatal(err)
	}
	degraded, err := st.InsertContentWithFlags(ctx, int(protocol.KindText), []byte("downgraded html body"), "", 5000,
		ContentFlags{DegradedFrom: int(protocol.KindHTML)})
	if err != nil {
		t.Fatal(err)
	}

	assertIDs := func(name string, got []Event, want ...string) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("%s returned %d events, want %d", name, len(got), len(want))
		}
		for i, id := range want {
			if got[i].ID != id {
				t.Fatalf("%s[%d] = %s, want %s", name, i, got[i].ID, id)
			}
		}
	}

	got, err := st.List(ctx, HistoryQuery{Query: "天气很"})
	if err != nil {
		t.Fatal(err)
	}
	assertIDs("trigram Chinese", got, cn.ID)
	got, err = st.List(ctx, HistoryQuery{Query: "world"})
	if err != nil {
		t.Fatal(err)
	}
	assertIDs("trigram English", got, en.ID)
	got, err = st.List(ctx, HistoryQuery{Query: "网页"})
	if err != nil {
		t.Fatal(err)
	}
	assertIDs("short fallback", got, html.ID)
	got, err = st.List(ctx, HistoryQuery{Query: "天气"})
	if err != nil {
		t.Fatal(err)
	}
	assertIDs("short Chinese fallback", got, cn.ID)
	got, err = st.List(ctx, HistoryQuery{Query: "secret should"})
	if err != nil {
		t.Fatal(err)
	}
	assertIDs("sensitive excluded from fts", got)

	kindHTML := int(protocol.KindHTML)
	got, err = st.List(ctx, HistoryQuery{Kind: &kindHTML})
	if err != nil {
		t.Fatal(err)
	}
	assertIDs("kind filter", got, html.ID)
	got, err = st.List(ctx, HistoryQuery{Origin: secret.Origin})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 5 {
		t.Fatalf("origin filter returned %d events, want 5", len(got))
	}
	got, err = st.List(ctx, HistoryQuery{SinceMs: 2000, UntilMs: 4000})
	if err != nil {
		t.Fatal(err)
	}
	assertIDs("time range", got, secret.ID, html.ID, en.ID)
	got, err = st.List(ctx, HistoryQuery{ExcludeSensitive: true})
	if err != nil {
		t.Fatal(err)
	}
	assertIDs("exclude sensitive", got, degraded.ID, html.ID, en.ID, cn.ID)

	detail, err := st.GetEvent(ctx, secret.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !detail.Sensitive || detail.SensitiveRule != "token_prefix" {
		t.Fatalf("sensitive flags = %#v", detail.Event)
	}
	detail, err = st.GetEvent(ctx, degraded.ID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.DegradedFrom != int(protocol.KindHTML) {
		t.Fatalf("degraded_from = %d", detail.DegradedFrom)
	}

	if err := st.DeleteEvent(ctx, cn.ID); err != nil {
		t.Fatal(err)
	}
	got, err = st.List(ctx, HistoryQuery{Query: "天气很"})
	if err != nil {
		t.Fatal(err)
	}
	assertIDs("fts after delete", got)
}

func TestHistoryFTSIndexesRemoteText(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	text := "remote searchable phrase"
	contentID := ids.ContentID(uint8(protocol.KindText), []byte(text))
	ev, err := st.InsertRemoteText(ctx, RemoteText{
		EventID: bytes.Repeat([]byte{1}, 16), Origin: bytes.Repeat([]byte{2}, 16),
		OriginID: bytes.Repeat([]byte{3}, 16),
		Seq:      1, ContentID: contentID, Text: text, CreatedAtMs: 1, ReceivedAtMs: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := st.List(ctx, HistoryQuery{Query: "searchable"})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].ID != ev.ID {
		t.Fatalf("remote fts result = %#v", got)
	}
	if got, _ = st.List(ctx, HistoryQuery{Query: "searchable", ExcludeSensitive: true}); len(got) != 1 {
		t.Fatalf("non-sensitive remote excluded: %#v", got)
	}
}

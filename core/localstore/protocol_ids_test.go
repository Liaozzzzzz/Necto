package localstore

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestInsertTextUsesProtocolContentID(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	text := "hello protocol content id"
	ev, err := st.InsertText(ctx, text, 1000)
	if err != nil {
		t.Fatal(err)
	}
	u, err := uuid.Parse(ev.ID)
	if err != nil {
		t.Fatal(err)
	}
	var got []byte
	if err := st.db.QueryRowContext(ctx,
		`SELECT content_id FROM clip_events WHERE event_id = ?`, u[:]).Scan(&got); err != nil {
		t.Fatal(err)
	}
	want := ids.ContentID(uint8(protocol.KindText), []byte(text))
	if !bytes.Equal(got, want) || !bytes.Equal(want, TextContentID(text)) {
		t.Fatalf("stored content_id = %x, want necto/1 BLAKE3 %x", got, want)
	}
}

func TestInsertRemoteTextIsIdempotentAndDoesNotAdvanceLocalSeq(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	text := "a remote clip"
	evUUID := uuid.New()
	origin := bytes.Repeat([]byte{0x42}, 16)
	appliedAt := int64(2500)
	in := RemoteText{
		EventID: evUUID[:], Origin: origin, OriginID: bytes.Repeat([]byte{0x44}, 16), Seq: 7,
		ContentID: TextContentID(text), Text: text,
		CreatedAtMs: 1000, ReceivedAtMs: 2000, ApplyState: 1, AppliedAtMs: &appliedAt,
	}
	ev, err := st.InsertRemoteText(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	if ev.ID != evUUID.String() || ev.Seq != 7 || ev.Origin != "42424242424242424242424242424242" ||
		ev.ApplyState != 1 || ev.AppliedAtMs != 2500 || ev.SizeBytes != int64(len(text)) {
		t.Fatalf("remote event = %+v", ev)
	}
	detail, err := st.GetEvent(ctx, ev.ID)
	if err != nil || detail.Text != text {
		t.Fatalf("GetEvent = %+v, %v", detail, err)
	}
	// Same event_id is an idempotent duplicate.
	if _, err := st.InsertRemoteText(ctx, in); !errors.Is(err, ErrDuplicateEvent) {
		t.Fatalf("duplicate event error = %v, want ErrDuplicateEvent", err)
	}
	// A new event_id with the same (origin,seq) is also a duplicate.
	otherID := uuid.New()
	dupSeq := in
	dupSeq.EventID = otherID[:]
	if _, err := st.InsertRemoteText(ctx, dupSeq); !errors.Is(err, ErrDuplicateEvent) {
		t.Fatalf("duplicate origin/seq error = %v, want ErrDuplicateEvent", err)
	}
	// A new (origin,seq) with the same event_id is a duplicate too.
	dupID := in
	dupID.Seq = 8
	if _, err := st.InsertRemoteText(ctx, dupID); !errors.Is(err, ErrDuplicateEvent) {
		t.Fatalf("duplicate event_id error = %v, want ErrDuplicateEvent", err)
	}
	list, err := st.List(ctx, HistoryQuery{})
	if err != nil || len(list) != 1 {
		t.Fatalf("history after duplicate attempts = %d, %v", len(list), err)
	}
	// Remote events must not consume the local sequence number.
	local, err := st.InsertText(ctx, "local after remote", 3000)
	if err != nil {
		t.Fatal(err)
	}
	if local.Seq != 1 {
		t.Fatalf("local seq after remote insert = %d, want 1", local.Seq)
	}
}

func TestInsertRemoteTextValidatesContentID(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	u := uuid.New()
	base := RemoteText{
		EventID: u[:], Origin: bytes.Repeat([]byte{1}, 16), OriginID: bytes.Repeat([]byte{0x45}, 16), Seq: 1,
		ContentID: TextContentID("expected"), Text: "different",
		CreatedAtMs: 1, ReceivedAtMs: 1,
	}
	if _, err := st.InsertRemoteText(ctx, base); err == nil {
		t.Fatal("mismatched content_id accepted")
	}
	base.ContentID = TextContentID(base.Text)
	base.ContentID = base.ContentID[:31]
	if _, err := st.InsertRemoteText(ctx, base); err == nil {
		t.Fatal("short content_id accepted")
	}
	base.ContentID = TextContentID(base.Text)
	base.EventID = base.EventID[:15]
	if _, err := st.InsertRemoteText(ctx, base); err == nil {
		t.Fatal("short event_id accepted")
	}
	base.EventID = u[:]
	base.ApplyState = 9
	if _, err := st.InsertRemoteText(ctx, base); err == nil {
		t.Fatal("invalid apply state accepted")
	}
}

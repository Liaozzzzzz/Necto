package localstore

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"path/filepath"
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

func TestProtocolContentIDMigrationFromV3(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "necto.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"v0001_init.sql", "v0002_sync.sql", "v0003_peers.sql"} {
		body, err := migrations.ReadFile("migrations/" + name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.ExecContext(ctx, string(body)); err != nil {
			t.Fatalf("apply %s: %v", name, err)
		}
	}
	text := "legacy clipboard text"
	inline := []byte(text)
	zeroKinds := []byte{0, 0}
	h := sha256.New()
	h.Write(zeroKinds)
	h.Write(inline)
	oldID := h.Sum(nil)
	newID := ids.ContentID(uint8(protocol.KindText), inline)
	if bytes.Equal(oldID, newID) {
		t.Fatal("test did not actually use a legacy hash")
	}
	eventBytes := bytes.Repeat([]byte{0x11}, 16)
	origin := bytes.Repeat([]byte{0x22}, 16)
	if _, err := db.ExecContext(ctx,
		`INSERT INTO clip_contents(content_id,kind,size_bytes,inline,preview,created_at_ms,last_used_ms)
		 VALUES (?,?,?,?,?,?,?)`, oldID, 0, len(inline), inline, "legacy preview", 1000, 1000); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO clip_events(event_id,origin,seq,content_id,kind,created_at_ms,received_at_ms,preview)
		 VALUES (?,?,?,?,0,?,?,?)`, eventBytes, origin, 1, oldID, 1000, 1000, "legacy preview"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO applied_fingerprints(fingerprint,content_id,expires_at_ms) VALUES (?,?,?)`,
		bytes.Repeat([]byte{0x33}, 32), oldID, 999999); err != nil {
		t.Fatal(err)
	}
	seenID := bytes.Repeat([]byte{0x44}, 16)
	if _, err := db.ExecContext(ctx,
		`INSERT INTO seen_messages(msg_id,seen_at_ms,expires_at_ms) VALUES (?,?,?)`,
		seenID, 1000, 999999); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `PRAGMA user_version = 3`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	st, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	version, err := st.SchemaVersion(ctx)
	if err != nil || version != latestLocalMigrationVersion() {
		t.Fatalf("schema version after migration = %d, %v", version, err)
	}
	var contents, oldRows, fingerprints, seen int
	if err := st.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM clip_contents`).Scan(&contents); err != nil {
		t.Fatal(err)
	}
	if err := st.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM clip_contents WHERE content_id = ?`, oldID).Scan(&oldRows); err != nil {
		t.Fatal(err)
	}
	if err := st.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM applied_fingerprints`).Scan(&fingerprints); err != nil {
		t.Fatal(err)
	}
	if err := st.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM seen_messages`).Scan(&seen); err != nil {
		t.Fatal(err)
	}
	if contents != 0 || oldRows != 0 || fingerprints != 0 || seen != 0 {
		t.Fatalf("post-migration counts contents=%d old=%d fingerprints=%d seen=%d", contents, oldRows, fingerprints, seen)
	}
	var events int
	if err := st.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM clip_events`).Scan(&events); err != nil {
		t.Fatal(err)
	}
	if events != 0 {
		t.Fatalf("clip_events after destructive migration = %d, want 0", events)
	}
	id := uuid.UUID([16]byte(eventBytes)).String()
	if _, err := st.GetEvent(ctx, id); !errors.Is(err, ErrNotFound) {
		t.Fatalf("old event survived destructive migration: %v", err)
	}
}

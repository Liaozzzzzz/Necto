package localstore

import (
	"bytes"
	"context"
	"database/sql"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// Build a schema-v13 database (the last pre-multi-group shape), attach legacy
// rows, then verify Open performs the destructive v14/v15 rebuild and starts
// the device unpaired without carrying old history or the old hub binding.
func TestLegacyV13UpgradeStartsUnpaired(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "necto.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	entries, err := migrations.ReadDir("migrations")
	if err != nil {
		t.Fatal(err)
	}
	var versions []int
	byVersion := map[int]string{}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasPrefix(name, "v") || !strings.HasSuffix(name, ".sql") {
			continue
		}
		v, parseErr := strconv.Atoi(name[1:5])
		if parseErr != nil {
			t.Fatal(parseErr)
		}
		if v > 13 {
			continue
		}
		body, readErr := migrations.ReadFile("migrations/" + name)
		if readErr != nil {
			t.Fatal(readErr)
		}
		versions = append(versions, v)
		byVersion[v] = string(body)
	}
	sort.Ints(versions)
	for _, v := range versions {
		tx, beginErr := db.BeginTx(ctx, nil)
		if beginErr != nil {
			t.Fatal(beginErr)
		}
		if _, execErr := tx.ExecContext(ctx, byVersion[v]); execErr != nil {
			_ = tx.Rollback()
			t.Fatalf("legacy v%d migration: %v", v, execErr)
		}
		if v == 4 {
			if hookErr := migrateProtocolContentIDs(ctx, tx); hookErr != nil {
				_ = tx.Rollback()
				t.Fatalf("legacy v4 content id rewrite: %v", hookErr)
			}
		}
		if _, err := tx.ExecContext(ctx, "PRAGMA user_version = "+strconv.Itoa(v)); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
	}
	contentID := bytes.Repeat([]byte{0x41}, 32)
	eventID := bytes.Repeat([]byte{0x42}, 16)
	if _, err := db.ExecContext(ctx, `
		INSERT INTO clip_contents(content_id, kind, size_bytes, inline, preview, created_at_ms, last_used_ms)
		VALUES (?, 0, 6, ?, 'legacy', 1, 1)`, contentID, []byte("legacy")); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO clip_events(event_id, origin, seq, content_id, kind, created_at_ms, received_at_ms, preview)
		VALUES (?, ?, 1, ?, 0, 1, 1, 'legacy')`, eventID, bytes.Repeat([]byte{0x43}, 16), contentID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)`,
		metaHubBinding, `{"url":"ws://legacy.invalid/ws/v1"}`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	st, err := Open(ctx, path)
	if err != nil {
		t.Fatalf("Open after legacy v13 schema: %v", err)
	}
	defer st.Close()
	if groups, err := st.ListGroups(ctx, false); err != nil || len(groups) != 0 {
		t.Fatalf("upgraded groups = %+v, %v; want none", groups, err)
	}
	if _, ok, err := st.SharedGroup(ctx, false); err != nil || ok {
		t.Fatalf("upgraded binding = ok:%v err:%v; want unpaired", ok, err)
	}
	if _, ok, err := st.GetMeta(ctx, metaHubBinding); err != nil || ok {
		t.Fatalf("legacy hub binding meta survived: ok:%v err:%v", ok, err)
	}
	var events int
	if err := st.db.QueryRowContext(ctx, `SELECT count(*) FROM clip_events`).Scan(&events); err != nil {
		t.Fatal(err)
	}
	if events != 0 {
		t.Fatalf("legacy clipboard history survived destructive upgrade: %d rows", events)
	}
	var legacyPeers int
	if err := st.db.QueryRowContext(ctx,
		`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'peers'`).Scan(&legacyPeers); err != nil {
		t.Fatal(err)
	}
	if legacyPeers != 0 {
		t.Fatal("dead pre-v0014 peers table survived the upgrade")
	}
}

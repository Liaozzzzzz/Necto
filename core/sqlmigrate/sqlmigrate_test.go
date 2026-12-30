package sqlmigrate

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"testing/fstest"

	_ "modernc.org/sqlite"
)

func openTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestApplyPendingMigrations(t *testing.T) {
	ctx := context.Background()
	db := openTestDB(t)
	fsys := fstest.MapFS{
		"migrations/v0001_init.sql": &fstest.MapFile{Data: []byte(`
			CREATE TABLE items (id INTEGER PRIMARY KEY);
		`)},
		"migrations/v0002_add_value.sql": &fstest.MapFile{Data: []byte(`
			ALTER TABLE items ADD COLUMN value TEXT;
			INSERT INTO items(id, value) VALUES (1, 'migrated');
		`)},
	}
	if err := Apply(ctx, db, fsys, "test"); err != nil {
		t.Fatal(err)
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		t.Fatal(err)
	}
	if version != 2 {
		t.Fatalf("schema version = %d, want 2", version)
	}
	var value string
	if err := db.QueryRow("SELECT value FROM items WHERE id = 1").Scan(&value); err != nil {
		t.Fatal(err)
	}
	if value != "migrated" {
		t.Fatalf("migrated value = %q", value)
	}
	// Re-running with the same migrations is an idempotent no-op.
	if err := Apply(ctx, db, fsys, "test"); err != nil {
		t.Fatal(err)
	}
}

func TestApplyRefusesNewerSchema(t *testing.T) {
	ctx := context.Background()
	db := openTestDB(t)
	if _, err := db.Exec("PRAGMA user_version = 99"); err != nil {
		t.Fatal(err)
	}
	fsys := fstest.MapFS{
		"migrations/v0001_init.sql": &fstest.MapFile{Data: []byte(`CREATE TABLE items (id INTEGER);`)},
	}
	if err := Apply(ctx, db, fsys, "test"); err == nil {
		t.Fatal("newer schema was accepted")
	}
}

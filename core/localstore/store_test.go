package localstore

import (
	"context"
	"errors"
	"io/fs"
	"strconv"
	"strings"
	"testing"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(context.Background(), t.TempDir()+"/desc/necto.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if _, err := st.EnsureDeviceID(context.Background()); err != nil {
		t.Fatal(err)
	}
	return st
}

func TestInsertListSearchAndContentPreservation(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	raw := "  first line\nsecond line  "
	first, err := st.InsertText(ctx, raw, 1000)
	if err != nil {
		t.Fatal(err)
	}
	second, err := st.InsertText(ctx, "another clipboard", 2000)
	if err != nil {
		t.Fatal(err)
	}
	third, err := st.InsertText(ctx, raw, 3000)
	if err != nil {
		t.Fatal(err)
	}
	if first.ID == "" || first.ID == third.ID || third.Seq != first.Seq+2 {
		t.Fatalf("unexpected event identity/sequence: %+v %+v", first, third)
	}

	list, err := st.List(ctx, HistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 3 || list[0].ID != third.ID || list[1].ID != second.ID {
		t.Fatalf("list not newest-first: %+v", list)
	}
	found, err := st.List(ctx, HistoryQuery{Query: "ANOTHER"})
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 1 || found[0].ID != second.ID {
		t.Fatalf("search result = %+v", found)
	}
	if len(found[0].Preview) == 0 {
		t.Fatal("preview is empty")
	}
	detail, err := st.GetEvent(ctx, first.ID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Text != raw {
		t.Fatalf("text was normalized: %q != %q", detail.Text, raw)
	}
	if _, err := st.GetEvent(ctx, "not-a-uuid"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("invalid id error = %v", err)
	}
}

func TestPinApplyDeleteAndCounts(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	ev, err := st.InsertText(ctx, "pin me", 1000)
	if err != nil {
		t.Fatal(err)
	}
	second, err := st.InsertText(ctx, "delete me", 2000)
	if err != nil {
		t.Fatal(err)
	}
	pinned, err := st.SetPinned(ctx, ev.ID, true)
	if err != nil || !pinned.Pinned {
		t.Fatalf("pin failed: %+v %v", pinned, err)
	}
	if err := st.MarkApplied(ctx, ev.ID, 1500); err != nil {
		t.Fatal(err)
	}
	detail, err := st.GetEvent(ctx, ev.ID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.ApplyState != 1 || detail.AppliedAtMs != 1500 {
		t.Fatalf("apply state = %+v", detail.Event)
	}
	counts, err := st.Counts(ctx, 2000)
	if err != nil {
		t.Fatal(err)
	}
	if counts.Total != 2 || counts.Pinned != 1 || counts.Text != 2 || counts.Today != 1 || counts.LastCapture != 2000 {
		t.Fatalf("counts = %+v", counts)
	}
	if err := st.DeleteEvent(ctx, second.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetEvent(ctx, second.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted event still found: %v", err)
	}
	all, _ := st.List(ctx, HistoryQuery{PinnedOnly: true})
	if len(all) != 1 || all[0].ID != ev.ID {
		t.Fatalf("pinned filter = %+v", all)
	}
}

func TestPruneHonorsPinnedAndRetention(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	const day = int64(24 * 60 * 60 * 1000)
	old, err := st.InsertText(ctx, "old", 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.SetPinned(ctx, old.ID, true); err != nil {
		t.Fatal(err)
	}
	for i := int64(0); i < 4; i++ {
		if _, err := st.InsertText(ctx, strings.Repeat("x", int(i+1)), 10*day+i); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.Prune(ctx, 11*day, 30, 2); err != nil {
		t.Fatal(err)
	}
	list, err := st.List(ctx, HistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 3 {
		t.Fatalf("after prune len = %d: %+v", len(list), list)
	}
	if list[len(list)-1].ID != old.ID || !list[len(list)-1].Pinned {
		t.Fatalf("pinned event was pruned: %+v", list)
	}
	if removed, err := st.DeleteUnpinned(ctx); err != nil || removed != 2 {
		t.Fatalf("DeleteUnpinned = %d, %v", removed, err)
	}
	list, _ = st.List(ctx, HistoryQuery{})
	if len(list) != 1 || list[0].ID != old.ID {
		t.Fatalf("clear removed pinned event: %+v", list)
	}
}

// latestLocalMigrationVersion reads the highest embedded migration so the
// assertions do not need editing each time a migration is added.
func latestLocalMigrationVersion() int {
	entries, _ := fs.ReadDir(migrations, "migrations")
	latest := 0
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".sql") || len(name) < 6 || name[0] != 'v' {
			continue
		}
		if v, err := strconv.Atoi(name[1:5]); err == nil && v > latest {
			latest = v
		}
	}
	return latest
}

func TestNewerSchemaRefusedAndDeviceIDStable(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	id1, err := st.EnsureDeviceID(ctx)
	if err != nil {
		t.Fatal(err)
	}
	id2, _ := st.EnsureDeviceID(ctx)
	if id1 != id2 || len(id1) != 32 {
		t.Fatalf("device id changed: %q %q", id1, id2)
	}
	version, err := st.SchemaVersion(ctx)
	if err != nil || version != latestLocalMigrationVersion() {
		t.Fatalf("schema version = %d, %v", version, err)
	}
	if _, err := st.db.ExecContext(ctx, "PRAGMA user_version = 99"); err != nil {
		t.Fatal(err)
	}
	path := st.Path()
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(ctx, path); err == nil {
		t.Fatal("newer schema was accepted")
	}
}

func TestPreviewCollapsesWhitespace(t *testing.T) {
	if got := Preview("a\n\t b  c", 100); got != "a b c" {
		t.Fatalf("Preview() = %q", got)
	}
	if got := Preview(strings.Repeat("a", 10), 4); got != "aaaa…" {
		t.Fatalf("Preview() truncation = %q", got)
	}
}

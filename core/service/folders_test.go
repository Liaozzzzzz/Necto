package service

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/foldersync"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func folderDevicePaths(t *testing.T) (aPath, bPath string) {
	t.Helper()
	aPath = filepath.Join(t.TempDir(), "folder")
	bPath = filepath.Join(t.TempDir(), "folder")
	if err := os.MkdirAll(aPath, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(bPath, 0o700); err != nil {
		t.Fatal(err)
	}
	return aPath, bPath
}

func folderOptionsTweak(id []byte, name, path string, mode transfer.Mode, role string, interval time.Duration) func(*Options) {
	return func(o *Options) {
		o.FolderInterval = interval
		o.Folders = []FolderOptions{{ID: id, Name: name, Path: path, Mode: mode, Role: role}}
	}
}

func waitFileContent(t *testing.T, path, want string) {
	t.Helper()
	waitFor(t, func() bool {
		got, err := os.ReadFile(path)
		return err == nil && string(got) == want
	}, "file "+path+" to contain "+want)
}

func startFolderPair(t *testing.T, mode transfer.Mode, roleA, roleB string, interval time.Duration) (*testHub, *device, *device, string, string, []byte) {
	t.Helper()
	h := newTestHub(t)
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Laptop A")
	addHubMember(t, h, bID, "Laptop B")
	key := bytes.Repeat([]byte{0x62}, 32)
	aPath, bPath := folderDevicePaths(t)
	folderID := foldersync.FolderID("P2 sync test")
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key,
		folderOptionsTweak(folderID, "P2 sync test", aPath, mode, roleA, interval))
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key,
		folderOptionsTweak(folderID, "P2 sync test", bPath, mode, roleB, interval))
	stopA := startService(t, a.svc)
	t.Cleanup(stopA)
	stopB := startService(t, b.svc)
	t.Cleanup(stopB)
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)
	return h, a, b, aPath, bPath, folderID
}

func TestFolderSyncBidirectionalIncrementalAndDelete(t *testing.T) {
	_, _, b, aPath, bPath, folderID := startFolderPair(t, transfer.ModeSync, "sync", "sync", 25*time.Millisecond)
	ctx := context.Background()
	if err := os.MkdirAll(filepath.Join(aPath, "docs"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(aPath, "docs", "hello.txt"), []byte("hello folder"), 0o600); err != nil {
		t.Fatal(err)
	}
	waitFileContent(t, filepath.Join(bPath, "docs", "hello.txt"), "hello folder")

	// Change on B propagates back to A (incremental content-addressed sync).
	if err := os.WriteFile(filepath.Join(bPath, "docs", "hello.txt"), []byte("hello from B"), 0o600); err != nil {
		t.Fatal(err)
	}
	waitFileContent(t, filepath.Join(aPath, "docs", "hello.txt"), "hello from B")

	// A delete carries a tombstone; B archives its copy into the recycle bin.
	if err := os.Remove(filepath.Join(aPath, "docs", "hello.txt")); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		_, err := os.Stat(filepath.Join(bPath, "docs", "hello.txt"))
		return os.IsNotExist(err)
	}, "deleted file to be removed on B")
	trashed := true
	rows, err := b.ls.ListFileVersions(ctx, folderID, "docs/hello.txt", &trashed, 10)
	if err != nil || len(rows) == 0 {
		t.Fatalf("B recycle bin rows = %#v, err=%v", rows, err)
	}
	if rows[0].Reason == "" || rows[0].ExpiresAtMs <= rows[0].CreatedAtMs {
		t.Fatalf("unexpected recycle row: %#v", rows[0])
	}
	// Restore from the recycle bin puts the file back; sync re-propagates it.
	if _, err := b.svc.RestoreFileVersion(ctx, rows[0].ID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		got, err := os.ReadFile(filepath.Join(aPath, "docs", "hello.txt"))
		return err == nil && len(got) > 0
	}, "restored file to propagate to A")
}

func TestFolderSyncConflictKeepsBothCopies(t *testing.T) {
	_, a, b, aPath, bPath, _ := startFolderPair(t, transfer.ModeSync, "sync", "sync", time.Hour)
	ctx := context.Background()
	if err := os.WriteFile(filepath.Join(aPath, "note.txt"), []byte("base"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := a.svc.SyncFoldersNow(ctx); err != nil {
		t.Fatal(err)
	}
	waitFileContent(t, filepath.Join(bPath, "note.txt"), "base")
	waitFor(t, func() bool {
		st, err := b.ls.GetFolderFile(ctx, foldersync.FolderID("P2 sync test"), "note.txt")
		return err == nil && !st.Deleted && len(st.Hash) == 32
	}, "B folder state")

	if err := os.WriteFile(filepath.Join(aPath, "note.txt"), []byte("A edit"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bPath, "note.txt"), []byte("B edit"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := a.svc.SyncFoldersNow(ctx); err != nil {
		t.Fatal(err)
	}
	if err := b.svc.SyncFoldersNow(ctx); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		return len(listRelativeFiles(t, bPath)) >= 2 && len(listRelativeFiles(t, aPath)) >= 2
	}, "conflict copies on both peers")
	// Force a scan after conflict copies appear so the new conflict file is sent.
	_ = a.svc.SyncFoldersNow(ctx)
	_ = b.svc.SyncFoldersNow(ctx)
	waitFor(t, func() bool {
		return relativeFileSetsEqual(listRelativeFiles(t, aPath), listRelativeFiles(t, bPath))
	}, "both peers to converge on the same conflict files")
	aFiles := listRelativeFiles(t, aPath)
	if len(aFiles) < 2 {
		t.Fatalf("A files = %v, want original + conflict copy", aFiles)
	}
	// Both sides may independently discover the concurrent edit, so more than
	// one conflict copy is valid; every copy must be byte-identical across
	// peers and both edits must survive in the tree.
	seen := map[string]bool{}
	for _, name := range aFiles {
		data, err := os.ReadFile(filepath.Join(aPath, filepath.FromSlash(name)))
		if err != nil {
			t.Fatal(err)
		}
		seen[string(data)] = true
	}
	if !seen["A edit"] || !seen["B edit"] {
		t.Fatalf("conflict resolution lost an edit: %v (files %v)", seen, aFiles)
	}
	conflicts := 0
	for _, name := range aFiles {
		if strings.Contains(name, "conflicted copy from") {
			conflicts++
		}
	}
	if conflicts == 0 {
		t.Fatalf("no conflict copy among %v", aFiles)
	}
	// The replaced original content is retained as a local version.
	versions, err := a.svc.ListFileVersions(ctx, foldersync.FolderID("P2 sync test"), "note.txt", nil, 10)
	if err != nil || len(versions) == 0 {
		t.Fatalf("A versions = %#v, err=%v", versions, err)
	}
}

func TestBackupModeIsOneWayAndVersioned(t *testing.T) {
	_, _, b, aPath, bPath, _ := startFolderPair(t, transfer.ModeBackup, "source", "target", 25*time.Millisecond)
	if err := os.WriteFile(filepath.Join(aPath, "backup.txt"), []byte("v1"), 0o600); err != nil {
		t.Fatal(err)
	}
	waitFileContent(t, filepath.Join(bPath, "backup.txt"), "v1")
	if err := os.WriteFile(filepath.Join(bPath, "backup.txt"), []byte("target local change"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Target changes must never be sent back to the source.
	time.Sleep(150 * time.Millisecond)
	if got, _ := os.ReadFile(filepath.Join(aPath, "backup.txt")); string(got) != "v1" {
		t.Fatalf("backup source was overwritten: %q", got)
	}
	if err := os.WriteFile(filepath.Join(aPath, "backup.txt"), []byte("v2"), 0o600); err != nil {
		t.Fatal(err)
	}
	waitFileContent(t, filepath.Join(bPath, "backup.txt"), "v2")
	waitFor(t, func() bool {
		versions, err := b.svc.ListFileVersions(context.Background(), foldersync.FolderID("P2 sync test"), "backup.txt", nil, 10)
		if err != nil {
			return false
		}
		foundV1, foundV2 := false, false
		for _, v := range versions {
			data, _ := os.ReadFile(v.ArchivedPath)
			if string(data) == "v1" {
				foundV1 = true
			}
			if string(data) == "v2" {
				foundV2 = true
			}
		}
		return foundV1 && foundV2
	}, "backup target versions v1 and v2")
}

func listRelativeFiles(t *testing.T, root string) []string {
	t.Helper()
	var out []string
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.IsDir() {
			if info.Name() == ".necto" {
				return filepath.SkipDir
			}
			return nil
		}
		rel, _ := filepath.Rel(root, path)
		out = append(out, filepath.ToSlash(rel))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(out)
	return out
}

func relativeFileSetsEqual(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

var _ = localstore.ErrNotFound

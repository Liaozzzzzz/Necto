package localstore

import (
	"bytes"
	"context"
	"errors"
	"testing"
)

func testFolderID() []byte {
	return []byte("0123456789abcdef")
}

func TestFolderFileStateRoundTrip(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	fid := testFolderID()
	hash := bytes.Repeat([]byte{7}, 32)
	state := FolderFileState{
		FolderID: fid, Path: "docs/a.txt", Size: 3, MtimeMs: 1234,
		Hash: hash, Vector: []byte{0xa0}, UpdatedAtMs: 555,
	}
	if err := st.UpsertFolderFile(ctx, state); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetFolderFile(ctx, fid, "docs/a.txt")
	if err != nil {
		t.Fatal(err)
	}
	if got.Path != state.Path || got.Size != 3 || !bytes.Equal(got.Hash, hash) || !bytes.Equal(got.Vector, state.Vector) {
		t.Fatalf("round trip = %#v", got)
	}
	state.Size = 9
	state.Hash = bytes.Repeat([]byte{8}, 32)
	if err := st.UpsertFolderFile(ctx, state); err != nil {
		t.Fatal(err)
	}
	got, _ = st.GetFolderFile(ctx, fid, "docs/a.txt")
	if got.Size != 9 || !bytes.Equal(got.Hash, state.Hash) {
		t.Fatalf("upsert did not replace: %#v", got)
	}
	if err := st.DeleteFolderFile(ctx, fid, "docs/a.txt"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetFolderFile(ctx, fid, "docs/a.txt"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted state err = %v", err)
	}
	if err := st.UpsertFolderFile(ctx, FolderFileState{FolderID: fid, Path: "../x", Hash: hash, Vector: []byte{1}, UpdatedAtMs: 1}); err == nil {
		t.Fatal("unsafe path accepted")
	}
}

func TestFileVersionsAndTrashLifecycle(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	fid := testFolderID()
	hash := bytes.Repeat([]byte{1}, 32)
	base := FileVersion{
		FolderID: fid, Path: "a.txt", Hash: hash, Size: 4, MtimeMs: 10,
		ArchivedPath: "/tmp/a-v1", Reason: "overwrite", CreatedAtMs: 100,
	}
	v1, err := st.CreateFileVersion(ctx, base)
	if err != nil {
		t.Fatal(err)
	}
	base.ArchivedPath = "/tmp/a-v2"
	base.Hash = bytes.Repeat([]byte{2}, 32)
	base.CreatedAtMs = 200
	v2, err := st.CreateFileVersion(ctx, base)
	if err != nil {
		t.Fatal(err)
	}
	if v1.ID == v2.ID {
		t.Fatal("file versions share an id")
	}
	falseVal := false
	list, err := st.ListFileVersions(ctx, fid, "a.txt", &falseVal, 10)
	if err != nil || len(list) != 2 || list[0].ID != v2.ID {
		t.Fatalf("versions = %#v, err=%v", list, err)
	}
	if err := st.SetFileVersionTrash(ctx, v1.ID, true, 500, 300); err != nil {
		t.Fatal(err)
	}
	trueVal := true
	trash, err := st.ListFileVersions(ctx, fid, "", &trueVal, 10)
	if err != nil || len(trash) != 1 || !trash[0].Trashed || trash[0].ExpiresAtMs != 500 {
		t.Fatalf("trash = %#v, err=%v", trash, err)
	}
	if purged, err := st.PurgeExpiredFileVersions(ctx, 499); err != nil || len(purged) != 0 {
		t.Fatalf("early purge = %d, %v", len(purged), err)
	}
	if purged, err := st.PurgeExpiredFileVersions(ctx, 500); err != nil || len(purged) != 1 || purged[0].ID != v1.ID {
		t.Fatalf("purge = %#v, %v", purged, err)
	}
	if _, err := st.GetFileVersion(ctx, v1.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("purged row still present: %v", err)
	}
	if _, err := st.DeleteFileVersion(ctx, v2.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DeleteFileVersion(ctx, v2.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("double delete err = %v", err)
	}
}

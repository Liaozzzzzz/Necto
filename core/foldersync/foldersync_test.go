package foldersync

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/liaozzzzzz/necto/core/manifest"
)

func TestVectorCompareMergeAndCodec(t *testing.T) {
	a := Vector{"dev-a": 1}
	b := a.Next("dev-b")
	if got := a.Compare(b); got != Before {
		t.Fatalf("a vs b = %v, want before", got)
	}
	if got := b.Compare(a); got != After {
		t.Fatalf("b vs a = %v, want after", got)
	}
	c := b.Next("dev-a")
	if got := c.Compare(a); got != After {
		t.Fatalf("successor vs ancestor = %v, want after", got)
	}
	concurrentA := a.Next("dev-a")
	concurrentB := a.Next("dev-b")
	if got := concurrentA.Compare(concurrentB); got != Concurrent {
		t.Fatalf("concurrent = %v", got)
	}
	merged := concurrentA.Merge(concurrentB)
	if merged["dev-a"] != 2 || merged["dev-b"] != 1 {
		t.Fatalf("merged = %#v", merged)
	}
	if concurrentA.Equal(concurrentB) || a.Equal(a.Clone()) == false {
		t.Fatal("vector equality is wrong")
	}

	encoded, err := merged.Encode()
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := DecodeVector(encoded)
	if err != nil {
		t.Fatal(err)
	}
	if !decoded.Equal(merged) {
		t.Fatalf("round trip = %#v", decoded)
	}
	// Encoding is deterministic regardless of map insertion order.
	a1 := Vector{"z": 2, "a": 1}
	a2 := Vector{"a": 1, "z": 2}
	e1, _ := a1.Encode()
	e2, _ := a2.Encode()
	if string(e1) != string(e2) {
		t.Fatal("vector encoding is not deterministic")
	}
	if _, err := DecodeVector([]byte{}); err == nil {
		t.Fatal("empty vector decoded")
	}
}

func TestScanAndDiff(t *testing.T) {
	root := t.TempDir()
	write := func(rel, body string) {
		t.Helper()
		p := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("a.txt", "alpha")
	write("sub/b.txt", "beta")
	write(".necto-tmp.part", "ignored")
	if err := os.Symlink(filepath.Join(root, "a.txt"), filepath.Join(root, "link.txt")); err == nil {
		t.Cleanup(func() { _ = os.Remove(filepath.Join(root, "link.txt")) })
	}
	first, err := Scan(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != 2 {
		t.Fatalf("first scan has %d entries: %#v", len(first), first)
	}
	if first["sub/b.txt"].Size != 4 || len(first["a.txt"].Hash) != 32 {
		t.Fatalf("bad scan entry: %#v", first)
	}
	write("a.txt", "ALPHA!")
	write("c.txt", "gamma")
	if err := os.Remove(filepath.Join(root, "sub", "b.txt")); err != nil {
		t.Fatal(err)
	}
	second, err := Scan(root)
	if err != nil {
		t.Fatal(err)
	}
	changes := Diff(first, second)
	if len(changes) != 3 {
		t.Fatalf("changes = %#v", changes)
	}
	want := map[string]ChangeKind{"a.txt": ChangeModified, "c.txt": ChangeAdded, "sub/b.txt": ChangeDeleted}
	for _, change := range changes {
		if want[change.Path] != change.Kind {
			t.Fatalf("change %#v does not match %v", change, want)
		}
	}
}

func TestScanMissingRootIsError(t *testing.T) {
	if _, err := Scan(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("missing root should be an error, not an empty scan")
	}
}

func TestConflictName(t *testing.T) {
	name, err := ConflictName("docs/report.final.pdf", "Alice's Phone/1", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if name != "docs/report.final (conflicted copy from Alice_s_Phone_1 1970-01-01).pdf" {
		t.Fatalf("name = %q", name)
	}
	if err := manifest.ValidateRelPath(name); err != nil {
		t.Fatal(err)
	}
	second, err := ConflictName("docs/report.final.pdf", "Alice", 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if second != "docs/report.final (conflicted copy from Alice 1970-01-01 2).pdf" {
		t.Fatalf("second name = %q", second)
	}
}

func TestFolderIDStable(t *testing.T) {
	a := FolderID("Photos")
	b := FolderID("Photos")
	c := FolderID("Work")
	if len(a) != FolderIDSize || string(a) != string(b) || string(a) == string(c) {
		t.Fatalf("unexpected ids %x %x %x", a, b, c)
	}
}

package foldersync

import (
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"lukechampine.com/blake3"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/manifest"
)

// FolderIDSize is the width of a folder identifier on the wire. It matches
// the 128-bit device ids and keeps FileOffer metadata compact.
const FolderIDSize = 16

// FolderID derives a stable 16-byte id from a configured folder name. Both
// peers must configure the same name to join the same sync scope.
func FolderID(name string) []byte {
	h := crypto.Hash([]byte("necto/1/foldersync/folder"), []byte(name))
	return append([]byte(nil), h[:FolderIDSize]...)
}

// Entry is one regular file discovered in a synced folder.
type Entry struct {
	Path    string
	Size    uint64
	MtimeMs int64
	Hash    []byte
}

// ChangeKind identifies a difference between two scans.
type ChangeKind uint8

const (
	ChangeAdded ChangeKind = iota
	ChangeModified
	ChangeDeleted
)

func (k ChangeKind) String() string {
	switch k {
	case ChangeAdded:
		return "added"
	case ChangeModified:
		return "modified"
	case ChangeDeleted:
		return "deleted"
	default:
		return fmt.Sprintf("unknown(%d)", uint8(k))
	}
}

// Change is one added/modified/deleted relative file path.
type Change struct {
	Kind  ChangeKind
	Path  string
	Entry Entry
}

// internalName reports whether a single path segment belongs to Necto's own
// staging/version machinery and must never be synced.
func internalName(name string) bool {
	return name == ".necto" || strings.HasPrefix(name, ".necto-") ||
		strings.HasSuffix(name, ".necto-part")
}

// Scan walks root and returns all regular files keyed by slash-separated
// relative path. Symlinks, devices, sockets and Necto staging names are
// skipped. File content is hashed with BLAKE3; nothing is uploaded or
// modified. A missing root is reported as an error so callers can stop
// syncing rather than treating every file as deleted.
func Scan(root string) (map[string]Entry, error) {
	out := make(map[string]Entry)
	root = filepath.Clean(root)
	info, err := os.Stat(root)
	if err != nil {
		return nil, fmt.Errorf("foldersync: stat root: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("foldersync: root %q is not a directory", root)
	}
	err = filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path == root {
			return nil
		}
		base := d.Name()
		if internalName(base) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if err := manifest.ValidateRelPath(rel); err != nil {
			// A tree may contain names that are legal locally but not safe on
			// the wire (for example a colon on macOS). Skip them explicitly
			// instead of uploading an offer that the peer must reject.
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			return nil
		}
		// DirEntry.Type can be zero without the entry being regular on some
		// filesystems; Stat is authoritative and also follows nothing for
		// symlinks because Type has ModeSymlink set.
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		fi, err := d.Info()
		if err != nil {
			return err
		}
		if !fi.Mode().IsRegular() {
			return nil
		}
		hash, err := hashFile(path)
		if err != nil {
			return err
		}
		out[rel] = Entry{
			Path: rel, Size: uint64(fi.Size()), MtimeMs: fi.ModTime().UnixMilli(), Hash: hash,
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("foldersync: scan: %w", err)
	}
	return out, nil
}

func hashFile(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	h := blake3.New(crypto.HashSize, nil)
	if _, err := io.Copy(h, f); err != nil {
		return nil, err
	}
	return h.Sum(nil), nil
}

// HashFile returns BLAKE3 and the byte size of one local file without
// modifying it. Callers use it to compare a single path during conflict
// detection without rescanning the whole folder.
func HashFile(path string) ([]byte, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, 0, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, 0, err
	}
	if !fi.Mode().IsRegular() {
		return nil, 0, fmt.Errorf("foldersync: %q is not a regular file", path)
	}
	h := blake3.New(crypto.HashSize, nil)
	n, err := io.Copy(h, f)
	if err != nil {
		return nil, 0, err
	}
	return h.Sum(nil), n, nil
}

// Diff compares a previous local scan with a new scan. Results are sorted by
// path so tests, logs and outbox messages are deterministic.
func Diff(previous, current map[string]Entry) []Change {
	out := make([]Change, 0)
	for path, cur := range current {
		old, ok := previous[path]
		if !ok {
			out = append(out, Change{Kind: ChangeAdded, Path: path, Entry: cur})
		} else if !sameEntry(old, cur) {
			out = append(out, Change{Kind: ChangeModified, Path: path, Entry: cur})
		}
	}
	for path, old := range previous {
		if _, ok := current[path]; !ok {
			out = append(out, Change{Kind: ChangeDeleted, Path: path, Entry: old})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Path != out[j].Path {
			return out[i].Path < out[j].Path
		}
		return out[i].Kind < out[j].Kind
	})
	return out
}

func sameEntry(a, b Entry) bool {
	return a.Size == b.Size && a.MtimeMs == b.MtimeMs && bytesEqual(a.Hash, b.Hash)
}

func bytesEqual(a, b []byte) bool {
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

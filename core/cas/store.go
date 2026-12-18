// Package cas is the content-addressed store for encrypted file chunks.
//
// On disk every chunk lives at chunks/<2 hex>/<2 hex>/<64 hex>, exactly as
// docs/storage.md §1.1 specifies. The address is BLAKE3(ciphertext), so the
// store never sees file plaintext. Writes go through a private temporary file
// in the destination directory and are fsynced before the atomic rename.
package cas

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/ids"
)

var (
	// ErrNotFound means no chunk exists at the requested address.
	ErrNotFound = errors.New("cas: chunk not found")
	// ErrCorrupt means stored bytes do not hash to their address.
	ErrCorrupt = errors.New("cas: corrupt chunk")
	// ErrBadAddress means an address is not a 32-byte ChunkID.
	ErrBadAddress = errors.New("cas: invalid chunk address")
)

// Store is a filesystem CAS rooted at one chunks/ directory. It is safe for
// concurrent readers and writers: publishes use unique temp files and an
// atomic rename, and identical chunk ids always carry identical bytes.
type Store struct {
	root string
}

// Open creates the sharded chunks directory if needed and returns a Store.
// The argument is the chunks/ directory itself (normally <data-root>/chunks).
func Open(root string) (*Store, error) {
	if root == "" {
		return nil, errors.New("cas: empty root")
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, fmt.Errorf("cas: resolve root: %w", err)
	}
	if err := os.MkdirAll(abs, 0o700); err != nil {
		return nil, fmt.Errorf("cas: create root: %w", err)
	}
	// Best effort on platforms without POSIX mode bits.
	_ = os.Chmod(abs, 0o700)
	info, err := os.Stat(abs)
	if err != nil {
		return nil, fmt.Errorf("cas: stat root: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("cas: root %q is not a directory", abs)
	}
	return &Store{root: abs}, nil
}

// Root returns the absolute directory backing the store.
func (s *Store) Root() string { return s.root }

// Path returns the sharded on-disk path for id. It validates the address
// length but does not require the file to exist.
func (s *Store) Path(id []byte) (string, error) {
	if len(id) != ids.ChunkIDSize {
		return "", fmt.Errorf("%w: address is %d bytes, want %d", ErrBadAddress, len(id), ids.ChunkIDSize)
	}
	name := hex.EncodeToString(id)
	return filepath.Join(s.root, name[:2], name[2:4], name), nil
}

// Put verifies that ciphertext hashes to id and durably stores it. A repeated
// write of the same bytes is a no-op; finding different bytes at the same
// address is reported as corruption rather than silently replacing them.
func (s *Store) Put(id, ciphertext []byte) error {
	path, err := s.Path(id)
	if err != nil {
		return err
	}
	if !bytes.Equal(ids.ChunkID(ciphertext), id) {
		return fmt.Errorf("%w: ciphertext does not hash to the supplied address", ErrCorrupt)
	}
	if existing, err := os.ReadFile(path); err == nil {
		if bytes.Equal(existing, ciphertext) {
			return nil
		}
		return fmt.Errorf("%w: existing bytes at chunk address differ", ErrCorrupt)
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("cas: read existing chunk: %w", err)
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("cas: create shard: %w", err)
	}
	_ = os.Chmod(dir, 0o700)
	tmp, err := os.CreateTemp(dir, ".chunk-*")
	if err != nil {
		return fmt.Errorf("cas: create temp chunk: %w", err)
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("cas: set chunk mode: %w", err)
	}
	if _, err := tmp.Write(ciphertext); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("cas: write chunk: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("cas: sync chunk: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("cas: close chunk: %w", err)
	}
	if err := os.Rename(tmpName, path); err != nil {
		// Another writer may have published the same address between our check
		// and rename. Accept it only when the bytes are identical.
		if existing, readErr := os.ReadFile(path); readErr == nil {
			if bytes.Equal(existing, ciphertext) {
				return nil
			}
			return fmt.Errorf("%w: existing bytes at chunk address differ", ErrCorrupt)
		}
		return fmt.Errorf("cas: publish chunk: %w", err)
	}
	syncDir(dir)
	return nil
}

// Get reads and verifies the chunk at id.
func (s *Store) Get(id []byte) ([]byte, error) {
	path, err := s.Path(id)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("cas: read chunk: %w", err)
	}
	if !bytes.Equal(ids.ChunkID(data), id) {
		return nil, fmt.Errorf("%w: stored bytes do not hash to their address", ErrCorrupt)
	}
	// Reading is the hub's "last used" signal for TTL-based garbage collection.
	// Best effort: an atime/c-time failure must not reject valid ciphertext.
	now := time.Now()
	_ = os.Chtimes(path, now, now)
	return data, nil
}

// Has reports whether a file exists at id. Get performs the stronger content
// verification; callers validating a received chunk should use Get.
func (s *Store) Has(id []byte) (bool, error) {
	path, err := s.Path(id)
	if err != nil {
		return false, err
	}
	if _, err := os.Stat(path); err == nil {
		return true, nil
	} else if errors.Is(err, os.ErrNotExist) {
		return false, nil
	} else {
		return false, fmt.Errorf("cas: stat chunk: %w", err)
	}
}

// Delete removes the chunk at id. A missing chunk is not an error, which makes
// cleanup after a transfer cancellation idempotent.
func (s *Store) Delete(id []byte) error {
	path, err := s.Path(id)
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("cas: delete chunk: %w", err)
	}
	return nil
}

// Sweep deletes published chunk files whose last upload/read time is strictly
// before cutoff and returns the number removed. Temporary files in progress
// are never touched. Clock skew or a zero cutoff is handled by returning 0.
func (s *Store) Sweep(cutoff time.Time) (int64, error) {
	if cutoff.IsZero() {
		return 0, nil
	}
	var removed int64
	err := filepath.WalkDir(s.root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if errors.Is(walkErr, os.ErrNotExist) {
				return nil
			}
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		name := d.Name()
		if strings.HasPrefix(name, ".") || len(name) != ids.ChunkIDSize*2 {
			return nil
		}
		if _, err := hex.DecodeString(name); err != nil {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		if !info.ModTime().Before(cutoff) {
			return nil
		}
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		removed++
		return nil
	})
	if err != nil {
		return removed, fmt.Errorf("cas: sweep: %w", err)
	}
	return removed, nil
}

// UsageBytes reports the total size of published chunk files. It is used for
// diagnostics and quota checks; temporary in-progress files are excluded.
func (s *Store) UsageBytes() (int64, error) {
	var total int64
	err := filepath.WalkDir(s.root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if errors.Is(walkErr, os.ErrNotExist) {
				return nil
			}
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		name := d.Name()
		if strings.HasPrefix(name, ".") || len(name) != ids.ChunkIDSize*2 {
			return nil
		}
		if _, err := hex.DecodeString(name); err != nil {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		total += info.Size()
		return nil
	})
	if err != nil {
		return 0, fmt.Errorf("cas: usage: %w", err)
	}
	return total, nil
}

// syncDir makes the rename durable on filesystems that support directory
// fsync. Windows does not allow syncing a directory handle; there the file
// sync and MoveFileEx semantics are the durability boundary.
func syncDir(dir string) {
	f, err := os.Open(dir)
	if err != nil {
		return
	}
	_ = f.Sync()
	_ = f.Close()
}

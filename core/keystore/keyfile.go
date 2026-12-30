package keystore

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
)

// KeyfileProvider is the explicit file-backed KEK provider allowed by
// docs/security.md §5.4 for Linux/NAS (root-owned 0600 keyfile). It is not a
// substitute for macOS Keychain or Windows DPAPI: other platforms should
// provide an OS-backed KeyProvider instead.
//
// The file contains exactly 32 raw random bytes. On first use a complete
// 0600 temporary file is written, fsynced, then published with an exclusive
// hard link; an existing keyfile is never overwritten.
type KeyfileProvider struct {
	Path string
	// Rand is optional; defaults to crypto/rand.Reader.
	Rand io.Reader
}

// MasterKey loads the keyfile or creates it atomically on first use.
func (p KeyfileProvider) MasterKey(ctx context.Context) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if p.Path == "" {
		return nil, errors.New("keystore: keyfile path is empty")
	}
	abs, err := filepath.Abs(p.Path)
	if err != nil {
		return nil, fmt.Errorf("keystore: resolve keyfile path: %w", err)
	}
	if key, err := readKeyfile(abs); err == nil {
		return key, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o700); err != nil {
		return nil, fmt.Errorf("keystore: create keyfile directory: %w", err)
	}
	_ = os.Chmod(filepath.Dir(abs), 0o700)
	r := p.Rand
	if r == nil {
		r = rand.Reader
	}
	key := make([]byte, 32)
	if _, err := io.ReadFull(r, key); err != nil {
		return nil, fmt.Errorf("keystore: generate keyfile master key: %w", err)
	}
	f, err := os.CreateTemp(filepath.Dir(abs), ".necto-kek-*")
	if err != nil {
		clear(key)
		return nil, fmt.Errorf("keystore: create temporary keyfile: %w", err)
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	if err := f.Chmod(0o600); err != nil {
		clear(key)
		_ = f.Close()
		return nil, fmt.Errorf("keystore: set temporary keyfile permissions: %w", err)
	}
	_, werr := f.Write(key)
	if werr == nil {
		werr = f.Sync()
	}
	cerr := f.Close()
	if werr == nil {
		werr = cerr
	}
	if werr != nil {
		clear(key)
		return nil, fmt.Errorf("keystore: write keyfile: %w", werr)
	}
	// link(2) publishes the fully-written file only if no keyfile exists yet.
	// This makes concurrent first starts safe: every loser reads the winner's
	// complete key instead of a partially written one.
	if err := os.Link(tmp, abs); err != nil {
		clear(key)
		if errors.Is(err, os.ErrExist) {
			return readKeyfile(abs)
		}
		return nil, fmt.Errorf("keystore: publish keyfile: %w", err)
	}
	_ = os.Chmod(abs, 0o600)
	return key, nil
}

func readKeyfile(path string) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("keystore: keyfile %s is not a regular file", path)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("keystore: keyfile %s has permissions %04o; want no group/other access", path, info.Mode().Perm())
	}
	if info.Size() != 32 {
		return nil, fmt.Errorf("keystore: keyfile is %d bytes, want 32", info.Size())
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("keystore: read keyfile: %w", err)
	}
	if len(data) != 32 {
		clear(data)
		return nil, fmt.Errorf("keystore: keyfile is %d bytes, want 32", len(data))
	}
	return data, nil
}

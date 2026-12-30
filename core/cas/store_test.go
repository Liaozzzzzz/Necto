package cas

import (
	"bytes"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/ids"
)

func testChunk(seed byte, n int) ([]byte, []byte) {
	data := make([]byte, n)
	for i := range data {
		data[i] = seed + byte(i*31)
	}
	return ids.ChunkID(data), data
}

func TestPutGetHasDeleteAndShardedPath(t *testing.T) {
	root := filepath.Join(t.TempDir(), "chunks")
	s, err := Open(root)
	if err != nil {
		t.Fatal(err)
	}
	id, data := testChunk(7, 4097)
	if ok, err := s.Has(id); err != nil || ok {
		t.Fatalf("Has before put = %v, %v", ok, err)
	}
	if _, err := s.Get(id); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get before put error = %v, want ErrNotFound", err)
	}
	if err := s.Put(id, data); err != nil {
		t.Fatal(err)
	}
	path, err := s.Path(id)
	if err != nil {
		t.Fatal(err)
	}
	hexID := hex.EncodeToString(id)
	wantPath := filepath.Join(root, hexID[:2], hexID[2:4], hexID)
	if path != wantPath {
		t.Fatalf("Path = %q, want %q", path, wantPath)
	}
	if ok, err := s.Has(id); err != nil || !ok {
		t.Fatalf("Has after put = %v, %v", ok, err)
	}
	got, err := s.Get(id)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("Get mismatch: err=%v, equal=%v", err, bytes.Equal(got, data))
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf("chunk mode = %o, want 600", perm)
		}
	}
	// Publishes are idempotent.
	if err := s.Put(id, data); err != nil {
		t.Fatalf("second Put: %v", err)
	}
	if err := s.Delete(id); err != nil {
		t.Fatal(err)
	}
	if ok, _ := s.Has(id); ok {
		t.Fatal("chunk still exists after Delete")
	}
	if err := s.Delete(id); err != nil {
		t.Fatalf("deleting missing chunk should be idempotent: %v", err)
	}
}

func TestPutRejectsWrongAddressAndInvalidAddress(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	id, data := testChunk(9, 100)
	if err := s.Put(id, append(append([]byte(nil), data...), 1)); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("Put wrong ciphertext error = %v, want ErrCorrupt", err)
	}
	if _, err := s.Path(id[:31]); !errors.Is(err, ErrBadAddress) {
		t.Fatalf("short address error = %v, want ErrBadAddress", err)
	}
	if err := s.Put(id[:31], data); !errors.Is(err, ErrBadAddress) {
		t.Fatalf("short address Put error = %v", err)
	}
}

func TestGetDetectsCorruption(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	id, data := testChunk(11, 300)
	if err := s.Put(id, data); err != nil {
		t.Fatal(err)
	}
	path, _ := s.Path(id)
	corrupt := append([]byte(nil), data...)
	corrupt[0] ^= 0xff
	if err := os.WriteFile(path, corrupt, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Get(id); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("Get corrupt error = %v, want ErrCorrupt", err)
	}
	// Put must not silently replace bytes at an occupied address with a
	// different ciphertext either. Since the id no longer matches the resident
	// bytes, the normal hash check fails first; both are ErrCorrupt.
	if err := s.Put(id, data); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("Put over corrupt bytes error = %v, want ErrCorrupt", err)
	}
	if err := s.Put(id, corrupt); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("Put wrong bytes error = %v, want ErrCorrupt", err)
	}
}

func TestConcurrentPutsOfSameChunk(t *testing.T) {
	root := t.TempDir()
	s, err := Open(root)
	if err != nil {
		t.Fatal(err)
	}
	id, data := testChunk(13, 64<<10)
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs <- s.Put(id, data)
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent Put: %v", err)
		}
	}
	got, err := s.Get(id)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("concurrent result: err=%v, equal=%v", err, bytes.Equal(got, data))
	}
	// No temporary files should be left behind in the shard.
	entries, err := os.ReadDir(filepath.Dir(mustPath(t, s, id)))
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".chunk-") {
			t.Fatalf("leftover temp file %q", entry.Name())
		}
	}
}

func mustPath(t *testing.T, s *Store, id []byte) string {
	t.Helper()
	p, err := s.Path(id)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestSweepRemovesOnlyExpiredPublishedChunks(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "chunks"))
	if err != nil {
		t.Fatal(err)
	}
	oldID, oldData := testChunk(21, 100)
	liveID, liveData := testChunk(22, 200)
	for id, data := range map[string][]byte{string(oldID): oldData, string(liveID): liveData} {
		if err := s.Put([]byte(id), data); err != nil {
			t.Fatal(err)
		}
	}
	oldPath, _ := s.Path(oldID)
	oldTime := time.Now().Add(-72 * time.Hour)
	if err := os.Chtimes(oldPath, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	if usage, err := s.UsageBytes(); err != nil || usage != int64(len(oldData)+len(liveData)) {
		t.Fatalf("UsageBytes = %d, %v", usage, err)
	}
	removed, err := s.Sweep(time.Now().Add(-24 * time.Hour))
	if err != nil || removed != 1 {
		t.Fatalf("Sweep = %d, %v, want 1", removed, err)
	}
	if ok, _ := s.Has(oldID); ok {
		t.Fatal("expired chunk survived sweep")
	}
	if ok, _ := s.Has(liveID); !ok {
		t.Fatal("fresh chunk was swept")
	}
	// Get is the hub's last-used signal: after reading an old chunk it must
	// survive the same cutoff that previously removed it.
	livePath, _ := s.Path(liveID)
	if err := os.Chtimes(livePath, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Get(liveID); err != nil {
		t.Fatal(err)
	}
	if removed, err := s.Sweep(time.Now().Add(-24 * time.Hour)); err != nil || removed != 0 {
		t.Fatalf("Sweep after Get = %d, %v, want 0", removed, err)
	}
}

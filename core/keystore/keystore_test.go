package keystore

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sync"
	"testing"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keygrant"
)

type staticProvider struct {
	key []byte
	err error
}

func (p staticProvider) MasterKey(context.Context) ([]byte, error) {
	if p.err != nil {
		return nil, p.err
	}
	return append([]byte(nil), p.key...), nil
}

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func testKEK() []byte { return seq(0x10, 32) }

func openTestKeystore(t *testing.T, path string, key []byte) *Store {
	t.Helper()
	st, err := Open(context.Background(), path, staticProvider{key: key})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestIdentityPersistenceAndReload(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "data", "keys.db")
	st, err := Open(ctx, path, staticProvider{key: testKEK()})
	if err != nil {
		t.Fatal(err)
	}
	id, created, err := st.LoadOrCreateIdentity(ctx, bytes.NewReader(seq(0x20, 64)))
	if err != nil {
		t.Fatal(err)
	}
	if !created {
		t.Fatal("first LoadOrCreateIdentity did not create")
	}
	want, err := identity.Generate(bytes.NewReader(seq(0x20, 64)))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(id.DeviceID, want.DeviceID) ||
		!bytes.Equal(id.Ed25519Public, want.Ed25519Public) ||
		!bytes.Equal(id.X25519Public, want.X25519Public) {
		t.Fatal("persisted identity differs from the generated identity")
	}
	if _, err := st.LoadIdentity(ctx); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	if runtime.GOOS != "windows" {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf("keys.db mode = %o, want 600", perm)
		}
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range [][]byte{want.Ed25519Private.Seed(), want.X25519Private} {
		if bytes.Contains(raw, secret) {
			t.Fatal("keys.db contains a plaintext identity secret")
		}
	}

	// Reopen with the same KEK and a different reader: the stored identity is
	// returned unchanged and no second identity is created.
	st2 := openTestKeystore(t, path, testKEK())
	got, err := st2.LoadIdentity(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got.DeviceID, want.DeviceID) || !bytes.Equal(got.X25519Private, want.X25519Private) {
		t.Fatal("identity changed across reopen")
	}
	again, created, err := st2.LoadOrCreateIdentity(ctx, bytes.NewReader(seq(0x70, 64)))
	if err != nil || created || !bytes.Equal(again.DeviceID, want.DeviceID) {
		t.Fatalf("second LoadOrCreateIdentity = %x, %v, %v", again.DeviceID, created, err)
	}
	if _, err := st2.SchemaVersion(ctx); err != nil {
		t.Fatal(err)
	}

	// A different KEK is reported explicitly, never treated as an empty store.
	wrong := openTestKeystore(t, path, seq(0x90, 32))
	if _, err := wrong.LoadIdentity(ctx); !errors.Is(err, ErrWrongKey) {
		t.Fatalf("wrong KEK error = %v", err)
	}
	if _, created, err := wrong.LoadOrCreateIdentity(ctx, bytes.NewReader(seq(0x80, 64))); !errors.Is(err, ErrWrongKey) || created {
		t.Fatalf("wrong KEK LoadOrCreateIdentity = %v, created=%v", err, created)
	}
}

func TestLoadIdentityRejectsStoredDeviceIDMismatch(t *testing.T) {
	ctx := context.Background()
	st := openTestKeystore(t, filepath.Join(t.TempDir(), "keys.db"), testKEK())
	id, _, err := st.LoadOrCreateIdentity(ctx, bytes.NewReader(seq(0x20, 64)))
	if err != nil {
		t.Fatal(err)
	}
	other, err := identity.Generate(bytes.NewReader(seq(0x60, 64)))
	if err != nil {
		t.Fatal(err)
	}
	// Encrypt a body for one identity but store another device_id: the body
	// itself is valid, so this specifically exercises the mismatch check.
	body, err := encodeIdentity(id)
	if err != nil {
		t.Fatal(err)
	}
	defer crypto.Wipe(body)
	nonce := seq(0x40, crypto.NonceSize)
	ct, err := crypto.Seal(testKEK(), nonce, body, identityAAD(other.DeviceID))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.ExecContext(ctx, `UPDATE device_identity SET device_id = ?, nonce = ?, ciphertext = ? WHERE id = 1`, other.DeviceID, nonce, ct); err != nil {
		t.Fatal(err)
	}
	if _, err := st.LoadIdentity(ctx); !errors.Is(err, ErrIdentityMismatch) {
		t.Fatalf("stored device_id mismatch error = %v", err)
	}
	// The inconsistent record is not silently replaced by LoadOrCreateIdentity.
	if _, created, err := st.LoadOrCreateIdentity(ctx, bytes.NewReader(seq(0x80, 64))); !errors.Is(err, ErrIdentityMismatch) || created {
		t.Fatalf("LoadOrCreateIdentity after mismatch = %v, created=%v", err, created)
	}

	// A mismatch between the encrypted body's recorded ID and its derived key
	// is also rejected.
	wrongBody, err := encodeIdentity(id)
	if err != nil {
		t.Fatal(err)
	}
	v, err := codec.Decode(wrongBody)
	if err != nil {
		t.Fatal(err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		t.Fatal(err)
	}
	m[4] = other.DeviceID
	wrongBody, err = codec.Encode(m)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodeIdentity(wrongBody); !errors.Is(err, ErrIdentityMismatch) {
		t.Fatalf("body recorded-id mismatch error = %v", err)
	}
	crypto.Wipe(wrongBody)
}

func TestGroupKeyPersistenceRotationAndIsolation(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "keys.db")
	st := openTestKeystore(t, path, testKEK())
	group1 := seq(0x01, 16)
	group2 := seq(0x02, 16)
	entries := []keygrant.KeyEntry{
		{Epoch: 1, Key: seq(0xa0, 32)},
		{Epoch: 3, Key: seq(0xc0, 32)},
	}
	if err := st.StoreGroupKeys(ctx, group1, entries); err != nil {
		t.Fatal(err)
	}
	got, err := st.LoadGroupKeys(ctx, group1)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, entries) {
		t.Fatalf("loaded keys = %x, want %x", got, entries)
	}
	if got2, err := st.LoadGroupKeys(ctx, group2); err != nil || len(got2) != 0 {
		t.Fatalf("other group keys = %x, %v", got2, err)
	}

	// Idempotent re-store and conflict rejection.
	if err := st.StoreGroupKeys(ctx, group1, entries[:1]); err != nil {
		t.Fatalf("re-store same key: %v", err)
	}
	conflict := []keygrant.KeyEntry{{Epoch: 1, Key: seq(0xb0, 32)}}
	if err := st.StoreGroupKeys(ctx, group1, conflict); !errors.Is(err, ErrKeyConflict) {
		t.Fatalf("different key for epoch 1 error = %v", err)
	}
	if err := st.StoreGroupKeys(ctx, group1, []keygrant.KeyEntry{{Epoch: 4, Key: seq(0xd0, 32)}}); err != nil {
		t.Fatal(err)
	}
	got, err = st.LoadGroupKeys(ctx, group1)
	if err != nil || len(got) != 3 || got[0].Epoch != 1 || got[1].Epoch != 3 || got[2].Epoch != 4 {
		t.Fatalf("keys after conflict/insert = %x, %v", got, err)
	}
	// Delete strictly below epoch 3 (retains 3 and 4).
	n, err := st.DeleteGroupKeysBelow(ctx, group1, 3)
	if err != nil || n != 1 {
		t.Fatalf("DeleteGroupKeysBelow = %d, %v", n, err)
	}
	got, _ = st.LoadGroupKeys(ctx, group1)
	if len(got) != 2 || got[0].Epoch != 3 || got[1].Epoch != 4 {
		t.Fatalf("keys after prune = %x", got)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if bytes.Contains(raw, e.Key) {
			t.Fatalf("keys.db contains plaintext epoch %d key", e.Epoch)
		}
	}
	st2 := openTestKeystore(t, path, testKEK())
	got, err = st2.LoadGroupKeys(ctx, group1)
	if err != nil || len(got) != 2 || !bytes.Equal(got[0].Key, entries[1].Key) {
		t.Fatalf("keys after reopen = %x, %v", got, err)
	}
	if wrong := openTestKeystore(t, path, seq(0x90, 32)); true {
		if _, err := wrong.LoadGroupKeys(ctx, group1); !errors.Is(err, ErrWrongKey) {
			t.Fatalf("wrong KEK load group keys error = %v", err)
		}
	}
	if err := st2.StoreGroupKeys(ctx, group1[:15], entries); err == nil {
		t.Fatal("short group_id accepted")
	}
	if err := st2.StoreGroupKeys(ctx, group1, nil); err == nil {
		t.Fatal("empty key list accepted")
	}
	if err := st2.StoreGroupKeys(ctx, group1, []keygrant.KeyEntry{{Epoch: 1}}); err == nil {
		t.Fatal("short key accepted")
	}
	if err := st2.StoreGroupKeys(ctx, group1, []keygrant.KeyEntry{{Epoch: 5, Key: seq(1, 32)}, {Epoch: 5, Key: seq(2, 32)}}); err == nil {
		t.Fatal("duplicate epoch accepted")
	}
}

func TestDeleteGroupKeysRemovesAllEpochs(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "keys.db")
	st := openTestKeystore(t, path, testKEK())
	group := seq(0x0a, 16)
	other := seq(0x0b, 16)
	if err := st.StoreGroupKeys(ctx, group, []keygrant.KeyEntry{
		{Epoch: 1, Key: seq(0xa1, 32)},
		{Epoch: 2, Key: seq(0xa2, 32)},
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.StoreGroupKeys(ctx, other, []keygrant.KeyEntry{
		{Epoch: 1, Key: seq(0xb1, 32)},
	}); err != nil {
		t.Fatal(err)
	}
	deleted, err := st.DeleteGroupKeys(ctx, group)
	if err != nil || deleted != 2 {
		t.Fatalf("DeleteGroupKeys = %d, %v", deleted, err)
	}
	if got, err := st.LoadGroupKeys(ctx, group); err != nil || len(got) != 0 {
		t.Fatalf("deleted group keys = %x, %v", got, err)
	}
	if got, err := st.LoadGroupKeys(ctx, other); err != nil || len(got) != 1 {
		t.Fatalf("other group keys = %x, %v", got, err)
	}
	if deleted, err := st.DeleteGroupKeys(ctx, group); err != nil || deleted != 0 {
		t.Fatalf("second DeleteGroupKeys = %d, %v", deleted, err)
	}
}

func TestKeyfileProvider(t *testing.T) {
	ctx := context.Background()
	keyPath := filepath.Join(t.TempDir(), "secret", "kek.bin")
	p := KeyfileProvider{Path: keyPath, Rand: bytes.NewReader(seq(0x30, 32))}
	got, err := p.MasterKey(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, seq(0x30, 32)) {
		t.Fatalf("generated key = %x", got)
	}
	again, err := (KeyfileProvider{Path: keyPath}).MasterKey(ctx)
	if err != nil || !bytes.Equal(again, got) {
		t.Fatalf("second MasterKey = %x, %v", again, err)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(keyPath)
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf("keyfile mode = %o, want 600", perm)
		}
	}
	if _, err := (KeyfileProvider{Path: filepath.Join(t.TempDir(), "k")}).MasterKey(context.Background()); err != nil {
		// The missing parent directories are created; this call should succeed.
		t.Fatal(err)
	}

	badPath := filepath.Join(t.TempDir(), "short")
	if err := os.WriteFile(badPath, make([]byte, 31), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := (KeyfileProvider{Path: badPath}).MasterKey(ctx); err == nil {
		t.Fatal("short keyfile accepted")
	}
	if _, err := (KeyfileProvider{}).MasterKey(ctx); err == nil {
		t.Fatal("empty keyfile path accepted")
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(keyPath, 0o640); err != nil {
			t.Fatal(err)
		}
		if _, err := (KeyfileProvider{Path: keyPath}).MasterKey(ctx); err == nil {
			t.Fatal("group-readable keyfile accepted")
		}
	}
}

func TestKeyfileProviderConcurrentFirstStart(t *testing.T) {
	ctx := context.Background()
	keyPath := filepath.Join(t.TempDir(), "kek.bin")
	const attempts = 16
	keys := make([][]byte, attempts)
	errs := make([]error, attempts)
	var wg sync.WaitGroup
	for i := 0; i < attempts; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			keys[i], errs[i] = (KeyfileProvider{
				Path: keyPath, Rand: bytes.NewReader(seq(byte(1+i), 32)),
			}).MasterKey(ctx)
		}(i)
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("attempt %d: %v", i, err)
		}
		if !bytes.Equal(keys[i], keys[0]) {
			t.Fatalf("attempt %d got a different KEK", i)
		}
	}
	onDisk, err := os.ReadFile(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(onDisk, keys[0]) {
		t.Fatal("keyfile does not contain the returned KEK")
	}
}

func TestOpenErrorsCloseAndMigration(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := filepath.Join(dir, "keys.db")
	if _, err := Open(ctx, path, staticProvider{err: errors.New("no keystore")}); err == nil {
		t.Fatal("provider error ignored")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("keys.db created even though the provider failed")
	}
	if _, err := Open(ctx, path, staticProvider{key: make([]byte, 31)}); err == nil {
		t.Fatal("short master key accepted")
	}
	if _, err := Open(ctx, path, nil); err == nil {
		t.Fatal("nil provider accepted")
	}
	if _, err := Open(ctx, "", staticProvider{key: testKEK()}); err == nil {
		t.Fatal("empty path accepted")
	}

	st := openTestKeystore(t, path, testKEK())
	if v, err := st.SchemaVersion(ctx); err != nil || v != 2 {
		t.Fatalf("schema version = %d, %v", v, err)
	}
	if _, err := st.LoadIdentity(ctx); !errors.Is(err, ErrIdentityNotFound) {
		t.Fatalf("empty keys.db LoadIdentity = %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("second Close = %v", err)
	}
	if _, err := st.LoadIdentity(ctx); !errors.Is(err, ErrClosed) {
		t.Fatalf("LoadIdentity after Close = %v", err)
	}
	if _, _, err := st.LoadOrCreateIdentity(ctx, bytes.NewReader(seq(1, 64))); !errors.Is(err, ErrClosed) {
		t.Fatalf("LoadOrCreateIdentity after Close = %v", err)
	}
	if err := st.StoreGroupKeys(ctx, seq(1, 16), []keygrant.KeyEntry{{Epoch: 1, Key: seq(2, 32)}}); !errors.Is(err, ErrClosed) {
		t.Fatalf("StoreGroupKeys after Close = %v", err)
	}

	// A future schema must be rejected instead of being overwritten.
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("PRAGMA user_version = 99"); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	if _, err := Open(ctx, path, staticProvider{key: testKEK()}); err == nil {
		t.Fatal("future schema was accepted")
	}
}

func TestDeleteGroupKeysExpiredHonorsAgeAndEpochWindow(t *testing.T) {
	ctx := context.Background()
	st := openTestKeystore(t, filepath.Join(t.TempDir(), "keys.db"), testKEK())
	defer st.Close()
	group := seq(0x31, 16)
	if err := st.StoreGroupKeys(ctx, group, []keygrant.KeyEntry{
		{Epoch: 1, Key: seq(0x11, 32)},
		{Epoch: 2, Key: seq(0x22, 32)},
		{Epoch: 3, Key: seq(0x33, 32)},
		{Epoch: 4, Key: seq(0x44, 32)},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.ExecContext(ctx, `
		UPDATE group_keys SET stored_at_ms = CASE WHEN epoch < 4 THEN 1000 ELSE 5000 END
		 WHERE group_id = ?`, group); err != nil {
		t.Fatal(err)
	}
	// Epochs 1 and 2 are both old but epoch 3 is inside the min_accepted
	// window, so only 1 and 2 may be deleted.
	n, err := st.DeleteGroupKeysExpired(ctx, group, 3, 2000)
	if err != nil || n != 2 {
		t.Fatalf("DeleteGroupKeysExpired(below=3) = %d, %v; want 2, nil", n, err)
	}
	got, err := st.LoadGroupKeys(ctx, group)
	if err != nil || len(got) != 2 || got[0].Epoch != 3 || got[1].Epoch != 4 {
		t.Fatalf("keys after first prune = %+v, %v", got, err)
	}
	// Epoch 4 is recent (stored_at_ms=5000), so a broad epoch cutoff must
	// still leave it alone.
	n, err = st.DeleteGroupKeysExpired(ctx, group, 5, 2000)
	if err != nil || n != 1 {
		t.Fatalf("DeleteGroupKeysExpired(cutoff) = %d, %v; want 1 (epoch 3), nil", n, err)
	}
	got, err = st.LoadGroupKeys(ctx, group)
	if err != nil || len(got) != 1 || got[0].Epoch != 4 {
		t.Fatalf("keys after second prune = %+v, %v", got, err)
	}
}

func TestGroupKeyStoredAt(t *testing.T) {
	ctx := context.Background()
	st := openTestKeystore(t, filepath.Join(t.TempDir(), "keys.db"), testKEK())
	defer st.Close()
	group := seq(0x32, 16)
	if err := st.StoreGroupKeys(ctx, group, []keygrant.KeyEntry{{Epoch: 2, Key: seq(0x22, 32)}}); err != nil {
		t.Fatal(err)
	}
	storedAt, ok, err := st.GroupKeyStoredAt(ctx, group, 2)
	if err != nil || !ok || storedAt <= 0 {
		t.Fatalf("GroupKeyStoredAt = %d, %v, %v; want a positive timestamp", storedAt, ok, err)
	}
	if _, ok, err := st.GroupKeyStoredAt(ctx, group, 9); err != nil || ok {
		t.Fatalf("missing epoch storedAt = ok %v, err %v; want false, nil", ok, err)
	}
	if _, _, err := st.GroupKeyStoredAt(ctx, seq(0x01, 15), 2); err == nil {
		t.Fatal("malformed group_id accepted by GroupKeyStoredAt")
	}
}

func TestLegacyV1KeystoreDropsOldGroupKeysOnUpgrade(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "keys.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	legacy, err := migrations.ReadFile("migrations/v0001_keys.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, string(legacy)); err != nil {
		t.Fatal(err)
	}
	legacyGroup := bytes.Repeat([]byte{0x61}, 16)
	if _, err := db.ExecContext(ctx, `
		INSERT INTO group_keys(group_id, epoch, nonce, ciphertext, stored_at_ms)
		VALUES (?, 1, ?, ?, 1)`,
		legacyGroup, bytes.Repeat([]byte{0x62}, 24), bytes.Repeat([]byte{0x63}, 32)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "PRAGMA user_version = 1"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	st, err := Open(ctx, path, staticProvider{key: testKEK()})
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if version, err := st.SchemaVersion(ctx); err != nil || version != 2 {
		t.Fatalf("schema version after upgrade = %d, %v; want 2", version, err)
	}
	keys, err := st.LoadGroupKeys(ctx, legacyGroup)
	if err != nil {
		t.Fatal(err)
	}
	if len(keys) != 0 {
		t.Fatalf("legacy group keys survived destructive migration: %d", len(keys))
	}
	if _, err := st.LoadIdentity(ctx); !errors.Is(err, ErrIdentityNotFound) {
		t.Fatalf("legacy keystore migration should leave no paired identity: %v", err)
	}
}

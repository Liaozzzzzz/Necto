package keystore

import (
	"bytes"
	"context"
	"errors"
	"testing"
)

func TestFileKeyEncryptedAtRestAndScoped(t *testing.T) {
	st, err := Open(context.Background(), t.TempDir()+"/keys.db", staticProvider{key: testKEK()})
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ctx := context.Background()
	id := bytes.Repeat([]byte{1}, 16)
	key := bytes.Repeat([]byte{2}, 32)
	if err := st.StoreFileKey(ctx, FileKeyScopeTransfer, id, key); err != nil {
		t.Fatal(err)
	}
	if err := st.StoreFileKey(ctx, FileKeyScopeTransfer, id, key); err != nil {
		t.Fatalf("idempotent store: %v", err)
	}
	if err := st.StoreFileKey(ctx, FileKeyScopeTransfer, id, bytes.Repeat([]byte{3}, 32)); !errors.Is(err, ErrKeyConflict) {
		t.Fatalf("conflicting store = %v", err)
	}
	got, err := st.LoadFileKey(ctx, FileKeyScopeTransfer, id)
	if err != nil || !bytes.Equal(got, key) {
		t.Fatalf("load = %x, %v", got, err)
	}
	if _, err := st.LoadFileKey(ctx, FileKeyScopeItem, id); !errors.Is(err, ErrFileKeyNotFound) {
		t.Fatalf("wrong scope load = %v", err)
	}
	var nonce, ciphertext []byte
	if err := st.db.QueryRow(`SELECT nonce, ciphertext FROM file_keys WHERE scope = 'transfer'`).Scan(&nonce, &ciphertext); err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(ciphertext, key) || bytes.Contains(nonce, key) {
		t.Fatal("plaintext file key found in keys.db")
	}
	if n, err := st.DeleteFileKey(ctx, FileKeyScopeTransfer, id); err != nil || n != 1 {
		t.Fatalf("delete = %d, %v", n, err)
	}
}

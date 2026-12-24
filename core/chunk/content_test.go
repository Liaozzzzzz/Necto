package chunk

import (
	"bytes"
	"testing"

	"github.com/liaozzzzzz/necto/core/ids"
)

func TestSealContentIsPositionIndependent(t *testing.T) {
	key := bytes.Repeat([]byte{3}, 32)
	plain := bytes.Repeat([]byte("the same content-addressed chunk "), 4000)
	a, err := SealContent(key, plain)
	if err != nil {
		t.Fatal(err)
	}
	b, err := SealContent(key, plain)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(a.ChunkID, b.ChunkID) || !bytes.Equal(a.Ciphertext, b.Ciphertext) {
		t.Fatal("content seal is not deterministic")
	}
	// The same plaintext under a different key/epoch must produce a different
	// ciphertext address, keeping dedupe scoped to one group epoch.
	otherKey := bytes.Repeat([]byte{4}, 32)
	c, err := SealContent(otherKey, plain)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(a.ChunkID, c.ChunkID) {
		t.Fatal("chunk address did not depend on the group key")
	}
	opened, err := OpenContent(key, a.Ciphertext, a.CID, a.PlainLen)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(opened, plain) {
		t.Fatal("OpenContent did not round-trip")
	}
	if _, err := OpenContent(otherKey, a.Ciphertext, a.CID, a.PlainLen); err == nil {
		t.Fatal("wrong key opened content chunk")
	}
	if _, err := OpenContent(key, a.Ciphertext, a.CID, a.PlainLen-1); err == nil {
		t.Fatal("wrong plain length opened content chunk")
	}
}

func TestSealContentMatchesCiphertextAddress(t *testing.T) {
	key := bytes.Repeat([]byte{9}, 32)
	plain := []byte("hello sync")
	s, err := SealContent(key, plain)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(s.ChunkID, ids.ChunkID(s.Ciphertext)) {
		t.Fatal("ChunkID is not BLAKE3(ciphertext)")
	}
}

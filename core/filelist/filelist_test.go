package filelist

import (
	"bytes"
	"context"
	"sync"
	"testing"

	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/transfer"
)

type memChunks struct {
	mu sync.Mutex
	m  map[string][]byte
}

func (c *memChunks) Put(id, data []byte) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil {
		c.m = map[string][]byte{}
	}
	c.m[string(id)] = append([]byte(nil), data...)
	return nil
}
func (c *memChunks) Get(id []byte) ([]byte, error) {
	return append([]byte(nil), c.m[string(id)]...), nil
}
func (c *memChunks) Has(id []byte) (bool, error) {
	_, ok := c.m[string(id)]
	return ok, nil
}

func prepared(t *testing.T, name string, data []byte) transfer.PreparedDrop {
	t.Helper()
	store := &memChunks{}
	key := bytes.Repeat([]byte{7}, 32)
	p, err := transfer.PrepareDrop(context.Background(), bytes.NewReader(data), transfer.DropOptions{
		GroupKey: key, Name: name, Epoch: 1, KeepSeed: true,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestListRoundTripAndOffer(t *testing.T) {
	p := prepared(t, "notes.txt", []byte("hello file-list"))
	list := List{Version: Version, Entries: []Entry{FromPrepared(p)}}
	encoded, err := list.Encode()
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(encoded)
	if err != nil {
		t.Fatal(err)
	}
	if decoded.Preview() != "notes.txt" {
		t.Fatalf("preview = %q", decoded.Preview())
	}
	offer, err := decoded.Entries[0].Offer()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(offer.Manifest, p.ManifestBytes) || offer.ChunkCount != uint32(len(p.Manifest.Chunks)) {
		t.Fatalf("offer = %+v", offer)
	}
	// The rebuilt offer must keep the metadata the sender's companion
	// FileOffer carries, otherwise Receiver.HandleOffer rejects the follow-up.
	if offer.KeepSeed != p.Offer.KeepSeed {
		t.Fatalf("offer.KeepSeed = %v, want %v", offer.KeepSeed, p.Offer.KeepSeed)
	}
	bid, err := list.BlobID()
	if err != nil || !bytes.Equal(bid, ids.BlobID(encoded)) {
		t.Fatalf("blob id = %x, %v", bid, err)
	}
}

func TestListRejectsMalformed(t *testing.T) {
	p := prepared(t, "notes.txt", []byte("hello"))
	e := FromPrepared(p)
	for i, mutate := range []func(*Entry){
		func(e *Entry) { e.Name = "../escape" },
		func(e *Entry) { e.BlobID = e.BlobID[:31] },
		func(e *Entry) { e.TransferID = e.TransferID[:15] },
		func(e *Entry) { e.Size++ },
		func(e *Entry) { e.ManifestBytes = []byte("not-cbor") },
	} {
		entry := e
		mutate(&entry)
		if err := entry.Validate(); err == nil {
			t.Errorf("mutation %d accepted", i)
		}
	}
	if err := (List{Version: 2, Entries: []Entry{e}}).Validate(); err == nil {
		t.Fatal("unknown version accepted")
	}
	if err := (List{Version: 1}).Validate(); err == nil {
		t.Fatal("empty file list accepted")
	}
}

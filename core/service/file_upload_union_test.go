package service

import (
	"bytes"
	"context"
	cryptorand "crypto/rand"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func fileAcceptEnvelope(t *testing.T, h *testHub, sender, recipient *identity.Identity, key []byte,
	accept transfer.FileAccept) envelope.Envelope {
	t.Helper()
	body, err := accept.Encode()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	env, err := envelope.SealCBOR(envelope.Header{
		Version: envelope.Version, GroupID: h.rt.GroupID(), Epoch: h.rt.Epoch(),
		Sender: sender.DeviceID, MsgID: bytes.Repeat([]byte{0x6a}, 16), SentAtMs: now,
		Recipients: [][]byte{recipient.DeviceID}, BodyType: protocol.MsgFileAccept,
		ThreadID: accept.TransferID,
	}, key, sender.Ed25519Private, body, cryptorand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return env
}

func TestDropHubUploadUsesUnionOfPerTargetMissingChunks(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	addHubMember(t, h, cID, "C")
	key := bytes.Repeat([]byte{0x77}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID, cID}, key, func(o *Options) {
		o.UploadPolicy = "lazy"
		o.FileRetryInterval = 20 * time.Millisecond
	})
	stop := startService(t, a.svc)
	defer stop()
	waitConnected(t, a.svc)
	waitFor(t, func() bool {
		peers, err := a.ls.ListPeers(ctx, false)
		return err == nil && len(peers) == 2
	}, "sender to learn both recipients")
	data := make([]byte, 2<<20)
	for i := range data {
		data[i] = byte(i*31 + i/251)
	}
	path := filepath.Join(t.TempDir(), "union.bin")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	row, err := a.ls.GetTransfer(ctx, tid)
	if err != nil {
		t.Fatal(err)
	}
	m, err := manifest.Decode(row.Manifest)
	if err != nil {
		t.Fatal(err)
	}
	if len(m.Chunks) < 4 {
		t.Fatalf("test needs at least four chunks, got %d", len(m.Chunks))
	}
	last := len(m.Chunks) - 1
	allHave := func(skip ...int) [][]byte {
		skipSet := map[int]bool{}
		for _, i := range skip {
			skipSet[i] = true
		}
		out := make([][]byte, 0, len(m.Chunks))
		for i, ref := range m.Chunks {
			if !skipSet[i] {
				out = append(out, append([]byte(nil), ref.ChunkID...))
			}
		}
		return out
	}
	expectedBytes := func(indexes ...int) int64 {
		var total int64
		for _, i := range indexes {
			total += int64(m.Chunks[i].Len) + 16
		}
		return total
	}
	acceptB := transfer.FileAccept{
		TransferID: tid, Accept: true, Have: allHave(0, last), Concurrency: 1,
	}
	envB := fileAcceptEnvelope(t, h, bID, aID, key, acceptB)
	if err := a.svc.handleFileAccept(ctx, envB, acceptB); err != nil {
		t.Fatal(err)
	}
	wantB := expectedBytes(0, last)
	waitFor(t, func() bool {
		usage, err := h.chunks.UsageBytes()
		return err == nil && usage == wantB
	}, "first accepted target's missing union to upload")

	acceptC := transfer.FileAccept{
		TransferID: tid, Accept: true, Have: allHave(1), Concurrency: 1,
	}
	envC := fileAcceptEnvelope(t, h, cID, aID, key, acceptC)
	if err := a.svc.handleFileAccept(ctx, envC, acceptC); err != nil {
		t.Fatal(err)
	}
	wantUnion := expectedBytes(0, 1, last)
	waitFor(t, func() bool {
		usage, err := h.chunks.UsageBytes()
		return err == nil && usage == wantUnion
	}, "second target to add only its missing chunks to the union")
	var wantPlain int64
	for _, i := range []int{0, 1, last} {
		wantPlain += int64(m.Chunks[i].Len)
	}
	waitFor(t, func() bool {
		updated, err := a.ls.GetTransfer(ctx, tid)
		return err == nil && updated.BytesDone == wantPlain
	}, "transfer bytes_done to reflect uploaded union")
	// Both targets remain non-terminal; one target finishing/rejecting must not
	// erase the other target's upload progress. The union is strictly smaller
	// than the whole file here.
	if wantUnion >= int64(len(data)) {
		t.Fatalf("test did not leave a gap between union (%d) and file size (%d)", wantUnion, len(data))
	}
	targets, err := a.ls.ListFileTargets(ctx, tid)
	if err != nil || len(targets) != 2 {
		t.Fatalf("targets = %+v, %v", targets, err)
	}
	for _, target := range targets {
		if target.State.Terminal() {
			t.Fatalf("target unexpectedly terminal: %+v", target)
		}
	}
}

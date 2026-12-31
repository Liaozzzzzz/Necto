package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"testing"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func TestReceiveFileWritesVerifiesAndHashesChunks(t *testing.T) {
	fileKey := bytes.Repeat([]byte{0x5c}, 32)
	contentID := bytes.Repeat([]byte{0x5d}, 32)
	transferID := bytes.Repeat([]byte{0x31}, 16)
	parts := [][]byte{
		bytes.Repeat([]byte{0x11}, 250_000),
		bytes.Repeat([]byte{0x22}, 300_000),
	}
	data := append(append([]byte(nil), parts[0]...), parts[1]...)
	var refs []manifest.ChunkRef
	var frames []transfer.ChunkFrame
	var offset uint64
	for index, part := range parts {
		sealed, err := chunk.Seal(fileKey, contentID, uint32(index), offset, part)
		if err != nil {
			t.Fatal(err)
		}
		refs = append(refs, manifest.ChunkRef{
			Offset: offset, Len: sealed.PlainLen, ChunkID: sealed.ChunkID,
			PlainLen: sealed.PlainLen, CID: sealed.CID,
		})
		frames = append(frames, transfer.ChunkFrame{
			TransferID: transferID, Index: uint32(index), Offset: offset,
			ChunkLen: uint32(len(sealed.Ciphertext)), Chunk: sealed.Ciphertext,
		})
		offset += uint64(len(part))
	}
	m := manifest.Manifest{
		Version: manifest.Version, Name: "receive.bin", Size: offset,
		Chunker: manifest.ChunkerFastCDC, Epoch: 1, Chunks: refs,
		Compress: manifest.CompressNone,
	}
	manifestBytes, err := m.Encode()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := receiveFiles.open(
		t.TempDir(),
		base64.StdEncoding.EncodeToString(transferID),
		base64.StdEncoding.EncodeToString(manifestBytes),
		base64.StdEncoding.EncodeToString(fileKey),
		base64.StdEncoding.EncodeToString(contentID),
	)
	if err != nil {
		t.Fatal(err)
	}
	var opened struct {
		Handle uint64 `json:"handle"`
		Size   uint64 `json:"size"`
		Path   string `json:"path"`
	}
	if err := json.Unmarshal([]byte(raw), &opened); err != nil {
		t.Fatal(err)
	}
	defer receiveFiles.remove(opened.Handle)
	if opened.Size != offset {
		t.Fatalf("size = %d, want %d", opened.Size, offset)
	}
	item := receiveFiles.findByTransferID(transferID)
	if item == nil {
		t.Fatal("receive item was not registered")
	}
	defer func() { _ = item.close() }()

	first, err := item.consume(frames[0])
	if err != nil {
		t.Fatal(err)
	}
	if first.Complete || first.ReceivedBytes != uint64(len(parts[0])) {
		t.Fatalf("first progress = %+v", first)
	}
	last, err := item.consume(frames[1])
	if err != nil {
		t.Fatal(err)
	}
	if !last.Complete || last.ReceivedChunks != 2 || last.ReceivedBytes != offset {
		t.Fatalf("last progress = %+v", last)
	}
	digest, err := base64.StdEncoding.DecodeString(last.BlobID)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(digest, ids.BlobID(data)) {
		t.Fatal("reassembled blob id mismatch")
	}
	stored, err := os.ReadFile(opened.Path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(stored, data) {
		t.Fatal("staged plaintext mismatch")
	}
}

func TestReceiveFileRestoresHaveFromPersistentSpool(t *testing.T) {
	t.Cleanup(func() { mobileTransfers.close() })
	if err := mobileTransfers.open(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	fileKey := bytes.Repeat([]byte{0x6c}, 32)
	contentID := bytes.Repeat([]byte{0x6d}, 32)
	transferID := bytes.Repeat([]byte{0x32}, 16)
	part := bytes.Repeat([]byte{0x33}, 240_000)
	sealed, err := chunk.Seal(fileKey, contentID, 0, 0, part)
	if err != nil {
		t.Fatal(err)
	}
	m := manifest.Manifest{
		Version: manifest.Version, Name: "direct-resume.bin", Size: uint64(len(part)),
		Chunker: manifest.ChunkerFastCDC, Epoch: 2,
		Chunks: []manifest.ChunkRef{{
			Offset: 0, Len: sealed.PlainLen, ChunkID: sealed.ChunkID,
			PlainLen: sealed.PlainLen, CID: sealed.CID,
		}},
		Compress: manifest.CompressNone,
	}
	manifestBytes, err := m.Encode()
	if err != nil {
		t.Fatal(err)
	}
	open := func() (string, uint64) {
		raw, err := receiveFiles.open(
			t.TempDir(),
			base64.StdEncoding.EncodeToString(transferID),
			base64.StdEncoding.EncodeToString(manifestBytes),
			base64.StdEncoding.EncodeToString(fileKey),
			base64.StdEncoding.EncodeToString(contentID),
		)
		if err != nil {
			t.Fatal(err)
		}
		var opened struct {
			Handle uint64 `json:"handle"`
		}
		if err := json.Unmarshal([]byte(raw), &opened); err != nil {
			t.Fatal(err)
		}
		return raw, opened.Handle
	}
	_, firstHandle := open()
	first := receiveFiles.findByTransferID(transferID)
	if first == nil {
		t.Fatal("first native receive item missing")
	}
	result, err := first.consume(transfer.ChunkFrame{
		TransferID: transferID, Index: 0, Offset: 0,
		ChunkLen: uint32(len(sealed.Ciphertext)), Chunk: sealed.Ciphertext,
	})
	if err != nil || !result.Complete {
		t.Fatalf("first consume = %+v, %v", result, err)
	}
	if receiveFiles.remove(firstHandle) != nil {
		_ = first.close()
	}

	raw, secondHandle := open()
	defer func() {
		if item := receiveFiles.remove(secondHandle); item != nil {
			_ = item.close()
		}
	}()
	var reopened struct {
		Handle   uint64   `json:"handle"`
		Have     []string `json:"have"`
		Complete bool     `json:"complete"`
		BlobID   string   `json:"blobId"`
	}
	if err := json.Unmarshal([]byte(raw), &reopened); err != nil {
		t.Fatal(err)
	}
	if len(reopened.Have) != 1 ||
		reopened.Have[0] != base64.StdEncoding.EncodeToString(sealed.ChunkID) {
		t.Fatalf("reopened native Have = %v, want chunk %s", reopened.Have,
			base64.StdEncoding.EncodeToString(sealed.ChunkID))
	}
	if !reopened.Complete || reopened.BlobID == "" {
		t.Fatalf("reopened native complete = %v, blob = %q", reopened.Complete, reopened.BlobID)
	}
	second := receiveFiles.findByTransferID(transferID)
	if second == nil || second.receivedBytes != uint64(len(part)) {
		t.Fatalf("reopened native receivedBytes = %+v", second)
	}
	got, err := os.ReadFile(second.path)
	if err != nil || !bytes.Equal(got, part) {
		t.Fatalf("rehydrated staged file = %d bytes, %v", len(got), err)
	}
}

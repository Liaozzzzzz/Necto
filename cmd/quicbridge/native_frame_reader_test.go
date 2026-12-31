package main

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"testing"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func frameRecord(t *testing.T, f frame.Frame) []byte {
	t.Helper()
	body, err := frame.EncodeFrame(f)
	if err != nil {
		t.Fatal(err)
	}
	out := make([]byte, 4+len(body))
	binary.BigEndian.PutUint32(out[:4], uint32(len(body)))
	copy(out[4:], body)
	return out
}

func TestNativeFrameReaderBuffersMultipleFrames(t *testing.T) {
	ping := frame.Frame{
		Type: frame.TypePing, Flags: 0,
		Payload: bytes.Repeat([]byte{7}, 8),
	}
	pong := frame.Frame{Type: frame.TypePong, Flags: 0}
	reader := &nativeFrameReader{
		stream:   1,
		buffered: append(frameRecord(t, ping), frameRecord(t, pong)...),
	}
	key := make([]byte, 32)
	for i := 0; i < 2; i++ {
		encoded, err := reader.next(key, frame.DirectionClientToServer)
		if err != nil {
			t.Fatal(err)
		}
		var got struct {
			Kind    string `json:"kind"`
			Type    uint16 `json:"type"`
			Flags   uint16 `json:"flags"`
			Payload string `json:"payload"`
		}
		if err := json.Unmarshal([]byte(encoded), &got); err != nil {
			t.Fatal(err)
		}
		if got.Kind != "frame" || got.Type != uint16(frame.TypePing)+uint16(i) || got.Flags != 0 {
			t.Fatalf("frame %d = %+v", i, got)
		}
		if i == 0 {
			payload, err := base64.StdEncoding.DecodeString(got.Payload)
			if err != nil || !bytes.Equal(payload, ping.Payload) {
				t.Fatalf("ping payload = %x, %v", payload, err)
			}
		}
	}
	if len(reader.buffered) != 0 {
		t.Fatalf("reader retained %d unexpected bytes", len(reader.buffered))
	}
}

func TestNativeFrameOutcomeStagesMatchingBlobChunk(t *testing.T) {
	recvKey := bytes.Repeat([]byte{0x41}, 32)
	fileKey := bytes.Repeat([]byte{0x42}, 32)
	contentID := bytes.Repeat([]byte{0x45}, 32)
	transferID := bytes.Repeat([]byte{0x43}, 16)
	data := bytes.Repeat([]byte{0x44}, 4096)
	sealed, err := chunk.Seal(fileKey, contentID, 0, 0, data)
	if err != nil {
		t.Fatal(err)
	}
	m := manifest.Manifest{
		Version: manifest.Version, Name: "frame.bin", Size: uint64(len(data)),
		Chunker: manifest.ChunkerFastCDC, Epoch: 1,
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
		Path   string `json:"path"`
	}
	if err := json.Unmarshal([]byte(raw), &opened); err != nil {
		t.Fatal(err)
	}
	if receiveFiles.findByTransferID(transferID) == nil {
		t.Fatal("receive session missing")
	}
	defer func() {
		if item := receiveFiles.remove(opened.Handle); item != nil {
			_ = item.close()
		}
	}()
	chunkFrame, err := (transfer.ChunkFrame{
		TransferID: transferID, Index: 0, Offset: 0,
		ChunkLen: sealed.PlainLen + 16, Chunk: sealed.Ciphertext,
	}).Encode()
	if err != nil {
		t.Fatal(err)
	}
	outer, err := frame.SealPayload(
		recvKey, frame.TypeBlobChunk, 0, chunkFrame,
		frame.DirectionClientToServer, rand.Reader,
	)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := nativeFrameOutcome(outer, recvKey, frame.DirectionClientToServer)
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Kind     string `json:"kind"`
		Progress *struct {
			TransferID string `json:"transferId"`
			Complete   bool   `json:"complete"`
			BlobID     string `json:"blobId"`
		} `json:"progress"`
	}
	if err := json.Unmarshal([]byte(encoded), &got); err != nil {
		t.Fatal(err)
	}
	if got.Kind != "progress" || got.Progress == nil || !got.Progress.Complete {
		t.Fatalf("outcome = %s", encoded)
	}
	blobID, err := base64.StdEncoding.DecodeString(got.Progress.BlobID)
	if err != nil || !bytes.Equal(blobID, ids.BlobID(data)) {
		t.Fatalf("blob id = %x, %v", blobID, err)
	}
}

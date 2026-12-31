package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/transfer"
)

type receivedPreparedFrame struct {
	index  uint32
	offset uint64
	plain  []byte
}

type preparedFrameResult struct {
	frames []receivedPreparedFrame
	err    error
}

func TestFileHashMatchesContentID(t *testing.T) {
	data := make([]byte, 1_500_000)
	for i := range data {
		data[i] = byte((i*29 + i/251) & 0xff)
	}
	path := filepath.Join(t.TempDir(), "hash.bin")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	hash, size, err := hashFileContentID(path)
	if err != nil {
		t.Fatal(err)
	}
	if size != uint64(len(data)) {
		t.Fatalf("size = %d, want %d", size, len(data))
	}
	if want := ids.BlobID(data); !bytes.Equal(hash, want) {
		t.Fatalf("hash = %x, want content_id %x", hash, want)
	}
}

func TestFilePreparationSealsChunksAndBuildsManifest(t *testing.T) {
	data := make([]byte, 750_000)
	for i := range data {
		data[i] = byte((i*17 + i/251) & 0xff)
	}
	path := filepath.Join(t.TempDir(), "clip.mp4")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	fileKey, contentID := bytes.Repeat([]byte{0x5c}, 32), bytes.Repeat([]byte{0x5d}, 32)
	transferID := bytes.Repeat([]byte{0x31}, 16)
	handle, size, err := filePreparations.open(
		path, base64.StdEncoding.EncodeToString(fileKey), base64.StdEncoding.EncodeToString(contentID),
		base64.StdEncoding.EncodeToString(transferID),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer filePreparations.close(handle)
	if size != uint64(len(data)) {
		t.Fatalf("size = %d, want %d", size, len(data))
	}
	frames := make([]transfer.ChunkFrame, 0)
	for {
		raw, err := filePreparations.next(handle)
		if err != nil {
			t.Fatal(err)
		}
		if raw == "" {
			break
		}
		var value struct {
			Frame    string `json:"frame"`
			PlainLen uint32 `json:"plainLen"`
		}
		if err := json.Unmarshal([]byte(raw), &value); err != nil {
			t.Fatal(err)
		}
		frameBytes, err := base64.StdEncoding.DecodeString(value.Frame)
		if err != nil {
			t.Fatal(err)
		}
		frame, err := transfer.DecodeChunkFrame(frameBytes)
		if err != nil {
			t.Fatal(err)
		}
		if uint32(len(frame.Chunk))-16 != value.PlainLen {
			t.Fatalf("frame plain length mismatch: %d vs %d", len(frame.Chunk)-16, value.PlainLen)
		}
		frames = append(frames, frame)
	}
	if len(frames) < 2 {
		t.Fatalf("got %d chunks, want multiple", len(frames))
	}
	rawManifest, err := filePreparations.finish(handle, "clip.mp4", "video/mp4", 3, 1_766_000_000_000)
	if err != nil {
		t.Fatal(err)
	}
	var finished struct {
		Manifest   string `json:"manifest"`
		ChunkCount uint32 `json:"chunkCount"`
		Size       uint64 `json:"size"`
	}
	if err := json.Unmarshal([]byte(rawManifest), &finished); err != nil {
		t.Fatal(err)
	}
	manifestBytes, err := base64.StdEncoding.DecodeString(finished.Manifest)
	if err != nil {
		t.Fatal(err)
	}
	m, err := manifest.Decode(manifestBytes)
	if err != nil {
		t.Fatal(err)
	}
	if m.Name != "clip.mp4" || m.Size != uint64(len(data)) || m.Epoch != 3 ||
		m.Mime == nil || *m.Mime != "video/mp4" || len(m.Chunks) != len(frames) ||
		uint32(len(m.Chunks)) != finished.ChunkCount {
		t.Fatalf("manifest = %+v", m)
	}
	var offset uint64
	for i, frame := range frames {
		ref := m.Chunks[i]
		if frame.Index != uint32(i) || frame.Offset != offset || ref.Offset != offset {
			t.Fatalf("frame %d offset/index = %d/%d, manifest offset %d", i, frame.Index, frame.Offset, ref.Offset)
		}
		plain, err := chunk.Open(fileKey, contentID, uint32(i), offset, frame.Chunk, ref.CID, ref.PlainLen)
		if err != nil {
			t.Fatalf("open chunk %d: %v", i, err)
		}
		if !bytes.Equal(plain, data[offset:offset+uint64(ref.PlainLen)]) {
			t.Fatalf("chunk %d plaintext mismatch", i)
		}
		offset += uint64(ref.PlainLen)
	}
	if offset != uint64(len(data)) {
		t.Fatalf("reassembled %d bytes, want %d", offset, len(data))
	}
	if err := filePreparations.close(handle); err != nil {
		t.Fatal(err)
	}
	if _, err := filePreparations.next(handle); err == nil {
		t.Fatal("next succeeded after close")
	}
}

func TestFilePreparationRejectsUnknownHandle(t *testing.T) {
	if _, err := filePreparations.next(999_999); err == nil {
		t.Fatal("next accepted an unknown handle")
	}
	if _, err := filePreparations.finish(999_999, "x", "", 1, 0); err == nil {
		t.Fatal("finish accepted an unknown handle")
	}
	if err := filePreparations.close(999_999); err != nil {
		t.Fatalf("close unknown handle: %v", err)
	}
}

func TestFilePreparationUploadWritesSessionSealedFrames(t *testing.T) {
	data := make([]byte, 750_000)
	for i := range data {
		data[i] = byte((i*31 + i/389) & 0xff)
	}
	path := filepath.Join(t.TempDir(), "upload.mp4")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	fileKey, contentID := bytes.Repeat([]byte{0x63}, 32), bytes.Repeat([]byte{0x64}, 32)
	transferID := bytes.Repeat([]byte{0x42}, 16)
	sendKey := bytes.Repeat([]byte{0x19}, 32)
	handle, size, err := filePreparations.open(
		path, base64.StdEncoding.EncodeToString(fileKey), base64.StdEncoding.EncodeToString(contentID),
		base64.StdEncoding.EncodeToString(transferID),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer filePreparations.close(handle)
	if size != uint64(len(data)) {
		t.Fatalf("size = %d, want %d", size, len(data))
	}
	reader := chunk.NewChunker(bytes.NewReader(data))
	expectedChunks := 0
	for {
		_, err := reader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		expectedChunks++
	}

	bridge := NewBridge()
	defer bridge.CloseAll()
	listener, addr, err := bridge.Listen("127.0.0.1:0", testALPN)
	if err != nil {
		t.Fatal(err)
	}
	clientConn, err := bridge.Dial(addr, testALPN, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	clientStream, err := bridge.OpenStream(clientConn)
	if err != nil {
		t.Fatal(err)
	}

	framesCh := make(chan preparedFrameResult, 1)
	go func() {
		conn, err := bridge.Accept(listener, 5*time.Second)
		if err != nil {
			framesCh <- preparedFrameResult{err: err}
			return
		}
		serverStream, err := bridge.AcceptStream(conn, 5*time.Second)
		if err != nil {
			framesCh <- preparedFrameResult{err: err}
			return
		}
		frames := make([]receivedPreparedFrame, 0, expectedChunks)
		for i := 0; i < expectedChunks; i++ {
			prefix := make([]byte, 4)
			if _, err := io.ReadFull(streamReader{bridge: bridge, stream: serverStream}, prefix); err != nil {
				framesCh <- preparedFrameResult{err: err}
				return
			}
			length := binary.BigEndian.Uint32(prefix)
			if length < frame.HeaderSize || length > frame.HeaderSize+frame.MaxPayload {
				framesCh <- preparedFrameResult{err: fmt.Errorf("invalid record length %d", length)}
				return
			}
			wire := make([]byte, length)
			if _, err := io.ReadFull(streamReader{bridge: bridge, stream: serverStream}, wire); err != nil {
				framesCh <- preparedFrameResult{err: err}
				return
			}
			outer, err := frame.DecodeFrame(wire)
			if err != nil {
				framesCh <- preparedFrameResult{err: err}
				return
			}
			if outer.Type != frame.TypeBlobChunk || outer.Flags != 0 {
				framesCh <- preparedFrameResult{err: fmt.Errorf("unexpected outer frame %s flags %d", outer.Type, outer.Flags)}
				return
			}
			plain, err := frame.OpenPayload(sendKey, outer, frame.DirectionClientToServer)
			if err != nil {
				framesCh <- preparedFrameResult{err: err}
				return
			}
			chunkFrame, err := transfer.DecodeChunkFrame(plain)
			if err != nil {
				framesCh <- preparedFrameResult{err: err}
				return
			}
			frames = append(frames, receivedPreparedFrame{
				index: chunkFrame.Index, offset: chunkFrame.Offset, plain: chunkFrame.Chunk,
			})
		}
		framesCh <- preparedFrameResult{frames: frames}
	}()

	chunks, uploadedBytes, err := filePreparations.upload(
		handle, clientStream, base64.StdEncoding.EncodeToString(sendKey),
		int(frame.DirectionClientToServer), bridge,
	)
	if err != nil {
		t.Fatal(err)
	}
	if int(chunks) != expectedChunks || uploadedBytes != uint64(len(data)) {
		t.Fatalf("upload returned %d chunks / %d bytes, want %d / %d",
			chunks, uploadedBytes, expectedChunks, len(data))
	}
	received := <-framesCh
	if received.err != nil {
		t.Fatal(received.err)
	}
	if len(received.frames) != expectedChunks {
		t.Fatalf("received %d frames, want %d", len(received.frames), expectedChunks)
	}

	rawManifest, err := filePreparations.finish(handle, "upload.mp4", "video/mp4", 3, 1_766_000_000_000)
	if err != nil {
		t.Fatal(err)
	}
	var finished struct {
		Manifest   string `json:"manifest"`
		ChunkCount uint32 `json:"chunkCount"`
		Size       uint64 `json:"size"`
	}
	if err := json.Unmarshal([]byte(rawManifest), &finished); err != nil {
		t.Fatal(err)
	}
	if int(finished.ChunkCount) != expectedChunks || finished.Size != uint64(len(data)) {
		t.Fatalf("manifest reported %d chunks / %d bytes", finished.ChunkCount, finished.Size)
	}
	manifestBytes, err := base64.StdEncoding.DecodeString(finished.Manifest)
	if err != nil {
		t.Fatal(err)
	}
	m, err := manifest.Decode(manifestBytes)
	if err != nil {
		t.Fatal(err)
	}
	var offset uint64
	for i, receivedFrame := range received.frames {
		ref := m.Chunks[i]
		if receivedFrame.index != uint32(i) || receivedFrame.offset != offset || ref.Offset != offset {
			t.Fatalf("frame %d index/offset = %d/%d, manifest offset %d",
				i, receivedFrame.index, receivedFrame.offset, ref.Offset)
		}
		plain, err := chunk.Open(fileKey, contentID, uint32(i), offset, receivedFrame.plain, ref.CID, ref.PlainLen)
		if err != nil {
			t.Fatalf("open chunk %d: %v", i, err)
		}
		if !bytes.Equal(plain, data[offset:offset+uint64(ref.PlainLen)]) {
			t.Fatalf("chunk %d plaintext mismatch", i)
		}
		offset += uint64(ref.PlainLen)
	}
	if offset != uint64(len(data)) {
		t.Fatalf("reassembled %d bytes, want %d", offset, len(data))
	}
}

func TestFilePreparationUploadStopsWhenCancelled(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cancel.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte{0x5a}, 300_000), 0o600); err != nil {
		t.Fatal(err)
	}
	handle, _, err := filePreparations.open(
		path,
		base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x71}, 32)),
		base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x73}, 32)),
		base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x72}, 16)),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer filePreparations.close(handle)
	if err := filePreparations.cancelUpload(handle); err != nil {
		t.Fatal(err)
	}
	bridge := NewBridge()
	defer bridge.CloseAll()
	_, _, err = filePreparations.upload(
		handle, 0,
		base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x73}, 32)),
		int(frame.DirectionClientToServer), bridge,
	)
	if !errors.Is(err, errFileUploadCancelled) {
		t.Fatalf("upload after cancel = %v, want errFileUploadCancelled", err)
	}
	chunks, uploadedBytes, err := filePreparations.uploadProgress(handle)
	if err != nil {
		t.Fatal(err)
	}
	if chunks != 0 || uploadedBytes != 0 {
		t.Fatalf("cancelled upload progress = %d chunks / %d bytes, want zero", chunks, uploadedBytes)
	}
}

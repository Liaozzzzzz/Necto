package main

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/transfer"
	"lukechampine.com/blake3"
)

// receiveFile owns a direct-peer incoming file end to end: chunk decryption,
// CID verification, sparse writing at manifest offsets, progress accounting,
// and the final full-file BLAKE3 digest. JS only handles the protocol state
// machine and display.
type receiveFile struct {
	mu            sync.Mutex
	transferID    []byte
	fileKey       []byte
	contentID     []byte
	manifest      manifest.Manifest
	file          *os.File
	path          string
	received      map[uint32]bool
	receivedBytes uint64
	blobID        []byte
	complete      bool
	closed        bool
}

type receiveFileRegistry struct {
	mu    sync.Mutex
	seq   uint64
	items map[uint64]*receiveFile
}

var receiveFiles = &receiveFileRegistry{items: make(map[uint64]*receiveFile)}

func (r *receiveFileRegistry) add(item *receiveFile) uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.seq++
	handle := r.seq
	r.items[handle] = item
	return handle
}

func (r *receiveFileRegistry) remove(handle uint64) *receiveFile {
	r.mu.Lock()
	defer r.mu.Unlock()
	item := r.items[handle]
	delete(r.items, handle)
	return item
}

func (r *receiveFileRegistry) findByTransferID(id []byte) *receiveFile {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, item := range r.items {
		if string(item.transferID) == string(id) {
			return item
		}
	}
	return nil
}

func (r *receiveFileRegistry) open(
	dir string,
	transferIDBase64 string,
	manifestBase64 string,
	fileKeyBase64 string,
	contentIDBase64 string,
) (string, error) {
	transferID, err := decodeKeyMaterial(transferIDBase64, 16, "receive transfer id")
	if err != nil {
		return "", err
	}
	fileKey, err := decodeKeyMaterial(fileKeyBase64, 32, "receive file key")
	if err != nil {
		return "", err
	}
	contentID, err := decodeKeyMaterial(contentIDBase64, 32, "receive content id")
	if err != nil {
		return "", err
	}
	rawManifest, err := base64.StdEncoding.DecodeString(manifestBase64)
	if err != nil {
		return "", fmt.Errorf("quicbridge: decode receive manifest base64: %w", err)
	}
	m, err := manifest.Decode(rawManifest)
	if err != nil {
		return "", fmt.Errorf("quicbridge: decode receive manifest: %w", err)
	}
	var offset uint64
	for _, ref := range m.Chunks {
		if ref.Offset != offset || ref.Len != ref.PlainLen ||
			offset+uint64(ref.PlainLen) > m.Size {
			return "", errors.New("quicbridge: receive manifest has invalid chunk layout")
		}
		offset += uint64(ref.PlainLen)
	}
	if offset != m.Size {
		return "", errors.New("quicbridge: receive manifest chunks do not match its size")
	}
	file, err := os.CreateTemp(dir, "necto-receive-*.part")
	if err != nil {
		return "", fmt.Errorf("quicbridge: create receive file: %w", err)
	}
	cleanup := func() {
		_ = file.Close()
		_ = os.Remove(file.Name())
	}
	if err := file.Truncate(int64(m.Size)); err != nil {
		cleanup()
		return "", fmt.Errorf("quicbridge: size receive file: %w", err)
	}
	item := &receiveFile{
		transferID: transferID,
		fileKey:    fileKey,
		contentID:  contentID,
		manifest:   m,
		file:       file,
		path:       file.Name(),
		received:   make(map[uint32]bool),
	}
	// Rebuild the direct-native received set from the persistent CAS spool.
	// A fresh process must advertise these ids in FileAccept.Have and skip
	// their ChunkFrames, just like the hub receiver.
	have := make([]string, 0)
	for index, ref := range m.Chunks {
		ciphertext, err := mobileTransfers.readSpoolChunk(ref.ChunkID)
		if err != nil {
			continue
		}
		plain, err := chunk.Open(fileKey, contentID, uint32(index), ref.Offset,
			ciphertext, ref.CID, ref.PlainLen)
		if err != nil || len(plain) != int(ref.PlainLen) {
			continue
		}
		if _, err := file.WriteAt(plain, int64(ref.Offset)); err != nil {
			cleanup()
			return "", fmt.Errorf("quicbridge: restore receive chunk: %w", err)
		}
		item.received[uint32(index)] = true
		item.receivedBytes += uint64(ref.PlainLen)
		have = append(have, base64.StdEncoding.EncodeToString(ref.ChunkID))
	}
	complete := len(m.Chunks) > 0 && len(item.received) == len(m.Chunks)
	if complete {
		if err := hashReceiveFile(item); err != nil {
			cleanup()
			return "", err
		}
		item.complete = true
	}
	handle := r.add(item)
	response := map[string]any{
		"handle": handle, "size": m.Size, "path": item.path, "have": have,
		"complete": complete,
	}
	if complete {
		response["blobId"] = base64.StdEncoding.EncodeToString(item.blobID)
	}
	encoded, err := json.Marshal(response)
	if err != nil {
		cleanup()
		return "", err
	}
	return string(encoded), nil
}

type receiveChunkResult struct {
	TransferID     string `json:"transferId"`
	Index          uint32 `json:"index"`
	ReceivedBytes  uint64 `json:"receivedBytes"`
	ReceivedChunks int    `json:"receivedChunks"`
	ChunkCount     int    `json:"chunkCount"`
	Complete       bool   `json:"complete"`
	BlobID         string `json:"blobId,omitempty"`
}

func (item *receiveFile) consume(frame transfer.ChunkFrame) (receiveChunkResult, error) {
	item.mu.Lock()
	defer item.mu.Unlock()
	if item.closed {
		return receiveChunkResult{}, errors.New("quicbridge: receive file is closed")
	}
	if int(frame.Index) >= len(item.manifest.Chunks) {
		return receiveChunkResult{}, errors.New("quicbridge: receive chunk index out of range")
	}
	ref := item.manifest.Chunks[frame.Index]
	if frame.Offset != ref.Offset || uint32(len(frame.Chunk)) != ref.PlainLen+16 ||
		frame.ChunkLen != ref.PlainLen+16 {
		return receiveChunkResult{}, errors.New("quicbridge: receive chunk metadata mismatch")
	}
	if !item.received[frame.Index] {
		plain, err := chunk.Open(
			item.fileKey, item.contentID, frame.Index, frame.Offset,
			frame.Chunk, ref.CID, ref.PlainLen,
		)
		if err != nil {
			return receiveChunkResult{}, fmt.Errorf("quicbridge: receive chunk open: %w", err)
		}
		if _, err := item.file.WriteAt(plain, int64(frame.Offset)); err != nil {
			return receiveChunkResult{}, fmt.Errorf("quicbridge: write receive chunk: %w", err)
		}
		if err := mobileTransfers.persistIncomingChunk(item.transferID, ref.ChunkID, frame.Chunk); err != nil {
			return receiveChunkResult{}, fmt.Errorf("quicbridge: persist receive chunk: %w", err)
		}
		item.received[frame.Index] = true
		item.receivedBytes += uint64(ref.PlainLen)
	}
	if len(item.received) == len(item.manifest.Chunks) {
		if item.receivedBytes != item.manifest.Size {
			return receiveChunkResult{}, errors.New("quicbridge: receive chunk sizes do not match manifest")
		}
		if !item.complete {
			if err := hashReceiveFile(item); err != nil {
				return receiveChunkResult{}, err
			}
			item.complete = true
		}
	}
	result := receiveChunkResult{
		TransferID:     hex.EncodeToString(item.transferID),
		Index:          frame.Index,
		ReceivedBytes:  item.receivedBytes,
		ReceivedChunks: len(item.received),
		ChunkCount:     len(item.manifest.Chunks),
		Complete:       item.complete,
	}
	if item.complete {
		result.BlobID = base64.StdEncoding.EncodeToString(item.blobID)
	}
	return result, nil
}

func hashReceiveFile(item *receiveFile) error {
	file, err := os.Open(item.path)
	if err != nil {
		return fmt.Errorf("quicbridge: open receive file for hash: %w", err)
	}
	defer file.Close()
	hasher := blake3.New(32, nil)
	if _, err := io.Copy(hasher, file); err != nil {
		return fmt.Errorf("quicbridge: hash receive file: %w", err)
	}
	item.blobID = append([]byte(nil), hasher.Sum(nil)...)
	return nil
}

func (item *receiveFile) close() error {
	item.mu.Lock()
	if item.closed {
		item.mu.Unlock()
		return nil
	}
	item.closed = true
	path := item.path
	file := item.file
	item.mu.Unlock()
	err := file.Close()
	if removeErr := os.Remove(path); err == nil && !errors.Is(removeErr, os.ErrNotExist) {
		err = removeErr
	}
	return err
}

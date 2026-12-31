package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
	"sync/atomic"

	"lukechampine.com/blake3"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/transfer"
)

var errFileUploadCancelled = errors.New("quicbridge: file upload cancelled")

// filePreparation owns the CPU-heavy part of an outgoing file share: FastCDC
// chunking and convergent chunk encryption. On the QUIC fast path it also
// session-seals each CBOR ChunkFrame and writes the complete record to the
// stream, so neither plaintext nor per-chunk frames cross the React Native
// bridge. The file-offer/ack/cancel state machine remains in TypeScript.
type filePreparation struct {
	mu         sync.Mutex
	file       *os.File
	chunker    *chunk.Chunker
	fileKey    []byte
	contentID  []byte
	transferID []byte
	index      uint32
	offset     uint64
	refs       []manifest.ChunkRef
	done       bool
	closed     bool
	// Upload progress and cancellation are lock-free so the UI can query or
	// cancel while the upload goroutine holds the preparation mutex.
	cancelUpload   atomic.Bool
	uploadedChunks atomic.Uint32
	uploadedBytes  atomic.Uint64
}

type filePreparationRegistry struct {
	mu    sync.Mutex
	seq   uint64
	items map[uint64]*filePreparation
}

var filePreparations = &filePreparationRegistry{items: make(map[uint64]*filePreparation)}

// hashFileContentID computes the stable full-plaintext content_id without
// sealing the file into chunks. Large shared files use this native pass
// instead of pulling every chunk through JS just to run BLAKE3 in Hermes.
func hashFileContentID(path string) ([]byte, uint64, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, 0, fmt.Errorf("quicbridge: open shared file: %w", err)
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		if err == nil {
			err = errors.New("not a regular file")
		}
		return nil, 0, fmt.Errorf("quicbridge: stat shared file: %w", err)
	}
	hash := blake3.New(32, nil)
	written, err := io.Copy(hash, file)
	if err != nil {
		return nil, 0, fmt.Errorf("quicbridge: hash shared file: %w", err)
	}
	if written != info.Size() {
		return nil, 0, fmt.Errorf("quicbridge: shared file changed while hashing: read %d of %d bytes", written, info.Size())
	}
	return hash.Sum(nil), uint64(written), nil
}

func (r *filePreparationRegistry) add(item *filePreparation) uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.seq++
	handle := r.seq
	r.items[handle] = item
	return handle
}

func (r *filePreparationRegistry) get(handle uint64) (*filePreparation, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	item := r.items[handle]
	if item == nil {
		return nil, fmt.Errorf("quicbridge: unknown file preparation handle %d", handle)
	}
	return item, nil
}

func (r *filePreparationRegistry) remove(handle uint64) *filePreparation {
	r.mu.Lock()
	defer r.mu.Unlock()
	item := r.items[handle]
	delete(r.items, handle)
	return item
}

func decodeKeyMaterial(encoded string, expected int, label string) ([]byte, error) {
	value, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(value) != expected {
		if err == nil {
			err = fmt.Errorf("got %d bytes, want %d", len(value), expected)
		}
		return nil, fmt.Errorf("quicbridge: %s must be base64 of %d bytes: %v", label, expected, err)
	}
	return value, nil
}

func (r *filePreparationRegistry) open(path, fileKeyB64, contentIDB64, transferIDB64 string) (uint64, uint64, error) {
	fileKey, err := decodeKeyMaterial(fileKeyB64, 32, "file key")
	if err != nil {
		return 0, 0, err
	}
	contentID, err := decodeKeyMaterial(contentIDB64, 32, "content id")
	if err != nil {
		crypto.Wipe(fileKey)
		return 0, 0, err
	}
	transferID, err := decodeKeyMaterial(transferIDB64, 16, "transfer id")
	if err != nil {
		crypto.Wipe(fileKey)
		return 0, 0, err
	}
	file, err := os.Open(path)
	if err != nil {
		crypto.Wipe(fileKey)
		return 0, 0, fmt.Errorf("quicbridge: open shared file: %w", err)
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = file.Close()
		crypto.Wipe(fileKey)
		if err == nil {
			err = errors.New("not a regular file")
		}
		return 0, 0, fmt.Errorf("quicbridge: stat shared file: %w", err)
	}
	item := &filePreparation{
		file: file, chunker: chunk.NewChunker(file), fileKey: fileKey,
		contentID: contentID, transferID: transferID,
	}
	return r.add(item), uint64(info.Size()), nil
}

type preparedFileFrame struct {
	Frame    string `json:"frame"`
	PlainLen uint32 `json:"plainLen"`
}

func (item *filePreparation) nextChunkLocked() ([]byte, uint32, bool, error) {
	if item.closed {
		return nil, 0, false, errors.New("quicbridge: file preparation is closed")
	}
	if item.done {
		return nil, 0, true, nil
	}
	part, err := item.chunker.Next()
	if errors.Is(err, io.EOF) {
		item.done = true
		return nil, 0, true, nil
	}
	if err != nil {
		return nil, 0, false, fmt.Errorf("quicbridge: read file chunk: %w", err)
	}
	sealed, err := chunk.Seal(item.fileKey, item.contentID, item.index, item.offset, part)
	if err != nil {
		return nil, 0, false, fmt.Errorf("quicbridge: seal file chunk: %w", err)
	}
	frameBytes, err := transfer.ChunkFrame{
		TransferID: item.transferID, Index: item.index, Offset: item.offset,
		ChunkLen: uint32(len(sealed.Ciphertext)), Chunk: sealed.Ciphertext,
	}.Encode()
	if err != nil {
		return nil, 0, false, fmt.Errorf("quicbridge: encode chunk frame: %w", err)
	}
	if err := mobileTransfers.persistIncomingChunk(item.transferID, sealed.ChunkID, sealed.Ciphertext); err != nil {
		return nil, 0, false, fmt.Errorf("quicbridge: persist prepared chunk: %w", err)
	}
	item.refs = append(item.refs, manifest.ChunkRef{
		Offset: item.offset, Len: sealed.PlainLen, ChunkID: sealed.ChunkID,
		PlainLen: sealed.PlainLen, CID: sealed.CID,
	})
	item.index++
	item.offset += uint64(sealed.PlainLen)
	return frameBytes, sealed.PlainLen, false, nil
}

func (r *filePreparationRegistry) next(handle uint64) (string, error) {
	item, err := r.get(handle)
	if err != nil {
		return "", err
	}
	item.mu.Lock()
	defer item.mu.Unlock()
	frameBytes, plainLen, eof, err := item.nextChunkLocked()
	if err != nil {
		return "", err
	}
	if eof {
		return "", nil
	}
	encoded, err := json.Marshal(preparedFileFrame{
		Frame: base64.StdEncoding.EncodeToString(frameBytes), PlainLen: plainLen,
	})
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

// upload consumes the remaining chunks, seals each one in the session layer
// and writes it as a complete length-prefixed frame record on streamHandle.
// The returned counts let the JS session check its manifest before offering it.
func (r *filePreparationRegistry) upload(
	handle, streamHandle uint64, sendKeyB64 string, direction int, bridge *Bridge,
) (uint32, uint64, error) {
	item, err := r.get(handle)
	if err != nil {
		return 0, 0, err
	}
	sendKey, err := decodeKeyMaterial(sendKeyB64, 32, "session send key")
	if err != nil {
		return 0, 0, err
	}
	defer crypto.Wipe(sendKey)
	if direction != int(frame.DirectionClientToServer) && direction != int(frame.DirectionServerToClient) {
		return 0, 0, fmt.Errorf("quicbridge: invalid session direction %d", direction)
	}
	if bridge == nil {
		return 0, 0, errors.New("quicbridge: file upload requires a bridge")
	}
	item.mu.Lock()
	defer item.mu.Unlock()
	if item.closed {
		return 0, 0, errors.New("quicbridge: file preparation is closed")
	}
	if item.done {
		return 0, 0, errors.New("quicbridge: file preparation has already reached EOF")
	}
	for {
		if item.cancelUpload.Load() {
			return item.uploadedChunks.Load(), item.uploadedBytes.Load(), errFileUploadCancelled
		}
		frameBytes, plainLen, eof, err := item.nextChunkLocked()
		if err != nil {
			return item.uploadedChunks.Load(), item.uploadedBytes.Load(), err
		}
		if eof {
			return item.uploadedChunks.Load(), item.uploadedBytes.Load(), nil
		}
		outer, err := frame.SealPayload(
			sendKey, frame.TypeBlobChunk, 0, frameBytes, byte(direction), rand.Reader,
		)
		if err != nil {
			return item.uploadedChunks.Load(), item.uploadedBytes.Load(),
				fmt.Errorf("quicbridge: seal session chunk: %w", err)
		}
		wire, err := frame.EncodeFrame(outer)
		if err != nil {
			return item.uploadedChunks.Load(), item.uploadedBytes.Load(),
				fmt.Errorf("quicbridge: encode session frame: %w", err)
		}
		record := make([]byte, 4+len(wire))
		binary.BigEndian.PutUint32(record[:4], uint32(len(wire)))
		copy(record[4:], wire)
		if _, err := bridge.Write(streamHandle, record); err != nil {
			return item.uploadedChunks.Load(), item.uploadedBytes.Load(),
				fmt.Errorf("quicbridge: write prepared chunk: %w", err)
		}
		item.uploadedChunks.Add(1)
		item.uploadedBytes.Add(uint64(plainLen))
	}
}

// cancelUpload asks a running upload to stop at its next chunk boundary. The
// upload mutex is held during the loop, so this only touches an atomic flag.
func (r *filePreparationRegistry) cancelUpload(handle uint64) error {
	item, err := r.get(handle)
	if err != nil {
		return err
	}
	item.cancelUpload.Store(true)
	return nil
}

// uploadProgress reports bytes and chunks written so far. It deliberately does
// not take the preparation mutex: a large upload holds it for its whole run.
func (r *filePreparationRegistry) uploadProgress(handle uint64) (uint32, uint64, error) {
	item, err := r.get(handle)
	if err != nil {
		return 0, 0, err
	}
	return item.uploadedChunks.Load(), item.uploadedBytes.Load(), nil
}

type preparedFileResult struct {
	Manifest   string `json:"manifest"`
	ChunkCount uint32 `json:"chunkCount"`
	Size       uint64 `json:"size"`
}

func (r *filePreparationRegistry) finish(handle uint64, name, mime string, epoch uint32, createdAtMs int64) (string, error) {
	item, err := r.get(handle)
	if err != nil {
		return "", err
	}
	item.mu.Lock()
	defer item.mu.Unlock()
	if item.closed {
		return "", errors.New("quicbridge: file preparation is closed")
	}
	if !item.done {
		return "", errors.New("quicbridge: file preparation has not reached EOF")
	}
	var mimePtr *string
	if mime != "" {
		value := mime
		mimePtr = &value
	}
	m := manifest.Manifest{
		Version: manifest.Version, Name: name, Size: item.offset,
		Chunker: manifest.ChunkerFastCDC, Epoch: epoch, Chunks: item.refs,
		Mime: mimePtr, CreatedAtMs: createdAtMs, Compress: manifest.CompressNone,
	}
	manifestBytes, err := m.Encode()
	if err != nil {
		return "", fmt.Errorf("quicbridge: encode manifest: %w", err)
	}
	if len(manifestBytes) > transfer.MaxManifestBytes {
		return "", fmt.Errorf("quicbridge: manifest is %d bytes (max %d)",
			len(manifestBytes), transfer.MaxManifestBytes)
	}
	encoded, err := json.Marshal(preparedFileResult{
		Manifest:   base64.StdEncoding.EncodeToString(manifestBytes),
		ChunkCount: uint32(len(item.refs)), Size: item.offset,
	})
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

func (r *filePreparationRegistry) close(handle uint64) error {
	item := r.remove(handle)
	if item == nil {
		return nil
	}
	item.mu.Lock()
	defer item.mu.Unlock()
	if item.closed {
		return nil
	}
	item.closed = true
	crypto.Wipe(item.fileKey)
	item.fileKey = nil
	if item.file != nil {
		return item.file.Close()
	}
	return nil
}

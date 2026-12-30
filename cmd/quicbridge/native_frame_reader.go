package main

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"sync"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/transfer"
)

const maxFrameRecordBytes = 4 + frame.HeaderSize + frame.MaxPayload

// nativeFrameReader owns the byte stream for one established QUIC connection.
// It takes over from QuicFrameReader after the handshake so regular frames no
// longer cross the JS bridge. BLOB_CHUNK frames are fully consumed here when a
// native receive session matches the transfer; other frames are returned to JS
// for the existing session state machine.
type nativeFrameReader struct {
	mu       sync.Mutex
	stream   uint64
	buffered []byte
}

type nativeFrameReaderRegistry struct {
	mu    sync.Mutex
	items map[uint64]*nativeFrameReader
}

var nativeFrameReaders = &nativeFrameReaderRegistry{items: make(map[uint64]*nativeFrameReader)}

func nativeFrameReaderInit(stream uint64, initial []byte) error {
	nativeFrameReaders.mu.Lock()
	defer nativeFrameReaders.mu.Unlock()
	if _, exists := nativeFrameReaders.items[stream]; exists {
		return errors.New("quicbridge: native frame reader already exists")
	}
	nativeFrameReaders.items[stream] = &nativeFrameReader{
		stream:   stream,
		buffered: append([]byte(nil), initial...),
	}
	return nil
}

func nativeFrameReaderClose(stream uint64) {
	nativeFrameReaders.mu.Lock()
	delete(nativeFrameReaders.items, stream)
	nativeFrameReaders.mu.Unlock()
}

func nativeFrameReaderFor(stream uint64) *nativeFrameReader {
	nativeFrameReaders.mu.Lock()
	defer nativeFrameReaders.mu.Unlock()
	return nativeFrameReaders.items[stream]
}

func (r *nativeFrameReader) next(key []byte, direction byte) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for {
		if len(r.buffered) >= 4 {
			recordLength := binary.BigEndian.Uint32(r.buffered[:4])
			if recordLength < frame.HeaderSize || recordLength > frame.HeaderSize+frame.MaxPayload {
				return "", errors.New("quicbridge: invalid frame record length")
			}
			if len(r.buffered) >= 4+int(recordLength) {
				record := append([]byte(nil), r.buffered[4:4+int(recordLength)]...)
				r.buffered = append([]byte(nil), r.buffered[4+int(recordLength):]...)
				f, err := frame.DecodeFrame(record)
				if err != nil {
					return "", err
				}
				return nativeFrameOutcome(f, key, direction)
			}
		}
		buf := make([]byte, maxFrameRecordBytes)
		n, err := defaultBridge.Read(r.stream, buf)
		if err != nil {
			return "", err
		}
		if n == 0 {
			return "", io.EOF
		}
		r.buffered = append(r.buffered, buf[:n]...)
	}
}

func nativeFrameOutcome(f frame.Frame, key []byte, direction byte) (string, error) {
	if f.Type != frame.TypeBlobChunk {
		encoded, err := json.Marshal(map[string]any{
			"kind":    "frame",
			"type":    uint16(f.Type),
			"flags":   f.Flags,
			"payload": base64.StdEncoding.EncodeToString(f.Payload),
		})
		return string(encoded), err
	}
	plaintext, err := frame.OpenPayload(key, f, direction)
	if err != nil {
		return "", err
	}
	cf, err := transfer.DecodeChunkFrame(plaintext)
	if err != nil {
		return "", err
	}
	item := receiveFiles.findByTransferID(cf.TransferID)
	if item == nil {
		encoded, err := json.Marshal(map[string]any{
			"kind":       "blob",
			"chunkFrame": base64.StdEncoding.EncodeToString(plaintext),
		})
		return string(encoded), err
	}
	progress, err := item.consume(cf)
	if err != nil {
		return "", err
	}
	encoded, err := json.Marshal(map[string]any{
		"kind":     "progress",
		"progress": progress,
	})
	return string(encoded), err
}

package quic

import (
	"encoding/binary"
	"fmt"
	"io"
	"sync"
	"time"

	quicgo "github.com/quic-go/quic-go"

	"github.com/liaozzzzzz/necto/core/frame"
)

// streamTransport carries one complete necto frame per length-prefixed record
// on a QUIC bidirectional stream. The 4-byte big-endian prefix is local to the
// QUIC binding (the WSS binding uses one binary WebSocket message per frame).
type streamTransport struct {
	stream  *quicgo.Stream
	readMu  sync.Mutex
	writeMu sync.Mutex
}

func newStreamTransport(stream *quicgo.Stream) *streamTransport {
	return &streamTransport{stream: stream}
}

func (t *streamTransport) ReadFrame() (frame.Frame, error) {
	t.readMu.Lock()
	defer t.readMu.Unlock()
	var prefix [4]byte
	if _, err := io.ReadFull(t.stream, prefix[:]); err != nil {
		return frame.Frame{}, err
	}
	n := binary.BigEndian.Uint32(prefix[:])
	if n < frame.HeaderSize || n > frame.HeaderSize+frame.MaxPayload {
		return frame.Frame{}, fmt.Errorf("quic: invalid frame length %d", n)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(t.stream, buf); err != nil {
		return frame.Frame{}, err
	}
	return frame.DecodeFrame(buf)
}

func (t *streamTransport) WriteFrame(f frame.Frame) error {
	data, err := frame.EncodeFrame(f)
	if err != nil {
		return err
	}
	if len(data) > int(^uint32(0)) {
		return fmt.Errorf("quic: frame is too large")
	}
	record := make([]byte, 4+len(data))
	binary.BigEndian.PutUint32(record[:4], uint32(len(data)))
	copy(record[4:], data)
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	_, err = t.stream.Write(record)
	return err
}

func (t *streamTransport) SetReadDeadline(deadline time.Time) error {
	return t.stream.SetReadDeadline(deadline)
}

func (t *streamTransport) SetWriteDeadline(deadline time.Time) error {
	return t.stream.SetWriteDeadline(deadline)
}

func (t *streamTransport) Close() error {
	t.stream.CancelRead(0)
	t.stream.CancelWrite(0)
	return t.stream.Close()
}

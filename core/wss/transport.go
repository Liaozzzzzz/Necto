package wss

import (
	"errors"
	"io"
	"time"

	"github.com/gorilla/websocket"

	"github.com/liaozzzzzz/necto/core/frame"
)

// FrameTransport is the small ordered frame boundary shared by WebSocket and
// QUIC connections. Every ReadFrame returns one complete necto frame and
// WriteFrame writes one complete frame; the hub logic below never needs to
// know which lower transport delivered it.
type FrameTransport interface {
	ReadFrame() (frame.Frame, error)
	WriteFrame(frame.Frame) error
	SetReadDeadline(time.Time) error
	SetWriteDeadline(time.Time) error
	Close() error
}

type websocketFrameTransport struct {
	c *websocket.Conn
}

func newWebsocketFrameTransport(c *websocket.Conn) *websocketFrameTransport {
	return &websocketFrameTransport{c: c}
}

func (t *websocketFrameTransport) ReadFrame() (frame.Frame, error) {
	typ, data, err := t.c.ReadMessage()
	if err != nil {
		if websocket.IsCloseError(err, websocket.CloseNormalClosure, websocket.CloseGoingAway) {
			return frame.Frame{}, io.EOF
		}
		return frame.Frame{}, err
	}
	if typ != websocket.BinaryMessage {
		_ = t.c.WriteControl(websocket.CloseMessage,
			websocket.FormatCloseMessage(websocket.CloseUnsupportedData, "binary necto frames only"),
			time.Now().Add(time.Second))
		return frame.Frame{}, ErrUnsupportedMessage
	}
	return frame.DecodeFrame(data)
}

func (t *websocketFrameTransport) WriteFrame(f frame.Frame) error {
	data, err := frame.EncodeFrame(f)
	if err != nil {
		return err
	}
	return t.c.WriteMessage(websocket.BinaryMessage, data)
}

func (t *websocketFrameTransport) SetReadDeadline(deadline time.Time) error {
	return t.c.SetReadDeadline(deadline)
}

func (t *websocketFrameTransport) SetWriteDeadline(deadline time.Time) error {
	return t.c.SetWriteDeadline(deadline)
}

func (t *websocketFrameTransport) Close() error {
	if t.c == nil {
		return errors.New("wss: nil websocket")
	}
	return t.c.Close()
}

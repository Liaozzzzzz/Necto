// Package sync contains the pure clipboard-sync pipeline helpers. It glues
// the message codecs, content IDs, envelope sealing and pre-send validation
// together; transport and persistence live in other packages.
package sync

import (
	"crypto/ed25519"
	"errors"
	"fmt"
	"io"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// ErrBadClipSync means a clip could not be built, sealed or opened as a
// MsgClipPut envelope.
var ErrBadClipSync = errors.New("sync: invalid clip message")

// TextClipOptions carries optional ClipPut fields for NewTextClipPut.
type TextClipOptions struct {
	Seq       uint64
	TTLMs     uint64
	Pinned    bool
	Sensitive bool
	// Preview overrides the automatic preview when non-nil. When Sensitive is
	// true and Preview is nil, no preview is generated.
	Preview *string
	// Mime defaults to "text/plain" when nil.
	Mime *string
}

// PreviewText returns at most maxRunes characters of text as a preview.
func PreviewText(text []byte, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	runes := []rune(string(text))
	if len(runes) > maxRunes {
		runes = runes[:maxRunes]
	}
	return string(runes)
}

// NewTextClipPut builds a valid, inline kind=0 ClipPut from a local text
// capture. It never trims the text; content_id is computed over the exact
// bytes. The caller supplies the device's next event_id/seq.
func NewTextClipPut(origin, eventID []byte, text []byte, nowMs int64, opts TextClipOptions) (clipboard.ClipPut, error) {
	var c clipboard.ClipPut
	if len(origin) != ids.DeviceIDSize {
		return c, fmt.Errorf("%w: origin is %d bytes", ErrBadClipSync, len(origin))
	}
	if len(eventID) != ids.MsgIDSize {
		return c, fmt.Errorf("%w: event_id is %d bytes", ErrBadClipSync, len(eventID))
	}
	inline := make([]byte, len(text))
	copy(inline, text)
	mime := "text/plain"
	if opts.Mime != nil {
		mime = *opts.Mime
	}
	var preview *string
	if opts.Preview != nil {
		p := *opts.Preview
		preview = &p
	} else if !opts.Sensitive {
		p := PreviewText(text, clipboard.MaxPreviewRunes)
		preview = &p
	}
	c = clipboard.ClipPut{
		EventID:     append([]byte(nil), eventID...),
		Origin:      append([]byte(nil), origin...),
		Seq:         opts.Seq,
		CreatedAtMs: nowMs,
		ContentID:   ids.ContentID(uint8(protocol.KindText), text),
		Kind:        protocol.KindText,
		Payload:     clipboard.PayloadRef{Inline: inline, Len: uint64(len(inline))},
		Sensitive:   opts.Sensitive,
		Preview:     preview,
		Mime:        &mime,
		Pinned:      opts.Pinned,
		TTLMs:       opts.TTLMs,
		Ts:          nowMs,
		Schema:      clipboard.ClipPutSchema,
	}
	if err := c.Validate(); err != nil {
		return clipboard.ClipPut{}, fmt.Errorf("%w: %v", ErrBadClipSync, err)
	}
	return c, nil
}

// SealClipPut seals a ClipPut body in an Envelope. The header must carry
// body_type=ClipPut and sender==clip.Origin; the envelope's signing key must
// derive that sender device_id (envelope.SealCBOR checks it).
func SealClipPut(header envelope.Header, knotKey []byte, senderKey ed25519.PrivateKey, clip clipboard.ClipPut, r io.Reader) (envelope.Envelope, error) {
	if header.BodyType != protocol.MsgClipPut {
		return envelope.Envelope{}, fmt.Errorf("%w: header body_type %s is not ClipPut", ErrBadClipSync, header.BodyType)
	}
	if !bytesEqual(header.Sender, clip.Origin) {
		return envelope.Envelope{}, fmt.Errorf("%w: header sender != clip.origin", ErrBadClipSync)
	}
	body, err := clip.Encode()
	if err != nil {
		return envelope.Envelope{}, fmt.Errorf("%w: %v", ErrBadClipSync, err)
	}
	return envelope.SealCBOR(header, knotKey, senderKey, body, r)
}

// OpenClipPut opens a MsgClipPut envelope, verifies its sender key and ensures
// the ClipPut.origin equals the envelope sender.
func OpenClipPut(env envelope.Envelope, knotKey []byte, senderPub ed25519.PublicKey) (clipboard.ClipPut, error) {
	if env.BodyType != protocol.MsgClipPut {
		return clipboard.ClipPut{}, fmt.Errorf("%w: envelope body_type %s is not ClipPut", ErrBadClipSync, env.BodyType)
	}
	body, err := env.Open(knotKey, senderPub)
	if err != nil {
		return clipboard.ClipPut{}, err
	}
	clip, err := clipboard.DecodeClipPut(body.MsgBytes)
	if err != nil {
		return clipboard.ClipPut{}, fmt.Errorf("%w: %v", ErrBadClipSync, err)
	}
	if !bytesEqual(clip.Origin, env.Sender) {
		return clipboard.ClipPut{}, fmt.Errorf("%w: clip.origin != envelope.sender", ErrBadClipSync)
	}
	return clip, nil
}

// SealClipAck seals a ClipAck body in an Envelope. Unlike ClipPut, the
// envelope sender is the receiving device that applied the event, while
// ack.Origin names the original event sender; callers explicitly address the
// envelope to ack.Origin.
func SealClipAck(header envelope.Header, knotKey []byte, senderKey ed25519.PrivateKey, ack clipboard.ClipAck, r io.Reader) (envelope.Envelope, error) {
	if header.BodyType != protocol.MsgClipAck {
		return envelope.Envelope{}, fmt.Errorf("%w: header body_type %s is not ClipAck", ErrBadClipSync, header.BodyType)
	}
	body, err := ack.Encode()
	if err != nil {
		return envelope.Envelope{}, fmt.Errorf("%w: %v", ErrBadClipSync, err)
	}
	return envelope.SealCBOR(header, knotKey, senderKey, body, r)
}

// OpenClipAck opens and validates a MsgClipAck envelope. The caller must
// check that ack.Origin is this device and relate it to an outstanding
// delivery; this function only verifies the envelope signature and codec.
func OpenClipAck(env envelope.Envelope, knotKey []byte, senderPub ed25519.PublicKey) (clipboard.ClipAck, error) {
	if env.BodyType != protocol.MsgClipAck {
		return clipboard.ClipAck{}, fmt.Errorf("%w: envelope body_type %s is not ClipAck", ErrBadClipSync, env.BodyType)
	}
	body, err := env.Open(knotKey, senderPub)
	if err != nil {
		return clipboard.ClipAck{}, err
	}
	ack, err := clipboard.DecodeClipAck(body.MsgBytes)
	if err != nil {
		return clipboard.ClipAck{}, fmt.Errorf("%w: %v", ErrBadClipSync, err)
	}
	return ack, nil
}

func bytesEqual(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

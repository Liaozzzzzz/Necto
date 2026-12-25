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
	"github.com/liaozzzzzz/necto/core/filelist"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// ErrBadClipSync means a clip could not be built, sealed or opened as a
// MsgClipPut envelope.
var ErrBadClipSync = errors.New("sync: invalid clip message")

// TextClipOptions carries optional ClipPut fields for NewClipPut and
// NewTextClipPut. The historical name is kept for API compatibility.
type TextClipOptions struct {
	// OriginID is the item identity shared by every group's copy. When empty
	// the local event id is used (single-group/test compatibility).
	OriginID  []byte
	Seq       uint64
	TTLMs     uint64
	Pinned    bool
	Sensitive bool
	// Preview overrides the automatic preview when non-nil. When Sensitive is
	// true and Preview is nil, no preview is generated.
	Preview *string
	// Mime defaults to "text/plain" when nil.
	Mime *string
	// DegradedFrom records the richer kind when a capture was downgraded
	// before sending. It is nil for a native capture.
	DegradedFrom *protocol.ClipKind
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
	return NewClipPut(origin, eventID, protocol.KindText, text, nowMs, opts)
}

// NewClipPut builds a valid inline ClipPut for text, HTML, RTF or PNG. HTML is
// canonicalized by clipboard.Normalize (CF_HTML headers are stripped before
// the content id is computed); the other payloads are preserved byte-for-byte.
// File lists need a blob payload and are intentionally not built by this
// inline helper yet.
func NewClipPut(origin, eventID []byte, kind protocol.ClipKind, payload []byte, nowMs int64, opts TextClipOptions) (clipboard.ClipPut, error) {
	var c clipboard.ClipPut
	if len(origin) != ids.DeviceIDSize {
		return c, fmt.Errorf("%w: origin is %d bytes", ErrBadClipSync, len(origin))
	}
	if len(eventID) != ids.MsgIDSize {
		return c, fmt.Errorf("%w: event_id is %d bytes", ErrBadClipSync, len(eventID))
	}
	switch kind {
	case protocol.KindText, protocol.KindHTML, protocol.KindRTF, protocol.KindImagePNG:
	default:
		return c, fmt.Errorf("%w: inline payload kind %d is not supported", ErrBadClipSync, kind)
	}
	normalized, err := clipboard.Normalize(uint8(kind), payload)
	if err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadClipSync, err)
	}
	// Keep empty payloads as non-nil inline bytes; protocol.PayloadRef uses
	// the nil/non-nil distinction to choose inline versus blob.
	inline := append([]byte{}, normalized...)
	mime := defaultClipMime(kind)
	if opts.Mime != nil {
		mime = *opts.Mime
	}
	var preview *string
	if opts.Preview != nil {
		p := *opts.Preview
		preview = &p
	} else if !opts.Sensitive && kind == protocol.KindText {
		p := PreviewText(normalized, clipboard.MaxPreviewRunes)
		preview = &p
	}
	originID := opts.OriginID
	if len(originID) == 0 {
		originID = eventID
	}
	c = clipboard.ClipPut{
		EventID:      append([]byte(nil), eventID...),
		Origin:       append([]byte(nil), origin...),
		OriginID:     append([]byte(nil), originID...),
		Seq:          opts.Seq,
		CreatedAtMs:  nowMs,
		ContentID:    ids.ContentID(uint8(kind), normalized),
		Kind:         kind,
		Payload:      clipboard.PayloadRef{Inline: inline, Len: uint64(len(inline))},
		Sensitive:    opts.Sensitive,
		DegradedFrom: opts.DegradedFrom,
		Preview:      preview,
		Mime:         &mime,
		Pinned:       opts.Pinned,
		TTLMs:        opts.TTLMs,
		Ts:           nowMs,
		Schema:       clipboard.ClipPutSchema,
	}
	if err := c.Validate(); err != nil {
		return clipboard.ClipPut{}, fmt.Errorf("%w: %v", ErrBadClipSync, err)
	}
	return c, nil
}

func defaultClipMime(kind protocol.ClipKind) string {
	switch kind {
	case protocol.KindHTML:
		return "text/html;charset=utf-8"
	case protocol.KindRTF:
		return "text/rtf"
	case protocol.KindImagePNG:
		return "image/png"
	case protocol.KindFileList:
		return "application/x-necto-file-list"
	default:
		return "text/plain"
	}
}

// NewFileListClipPut builds a kind=4 ClipPut. Payload is a blob reference to
// the canonical file-list manifest; Blob carries the manifest inline so the
// receiver can fetch each entry's chunks from the CAS without another round
// trip. ContentID is the raw BLAKE3 of that manifest (protocol.md §7.1).
func NewFileListClipPut(origin, eventID []byte, listBytes []byte, nowMs int64, opts TextClipOptions) (clipboard.ClipPut, error) {
	var c clipboard.ClipPut
	if len(origin) != ids.DeviceIDSize || len(eventID) != ids.MsgIDSize {
		return c, fmt.Errorf("%w: invalid origin or event id", ErrBadClipSync)
	}
	decodedList, err := filelist.Decode(listBytes)
	if err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadClipSync, err)
	}
	mime := defaultClipMime(protocol.KindFileList)
	if opts.Mime != nil {
		mime = *opts.Mime
	}
	var preview *string
	if opts.Preview != nil {
		p := *opts.Preview
		preview = &p
	}
	manifestRef := append([]byte(nil), listBytes...)
	contentID := decodedList.ContentID()
	originID := opts.OriginID
	if len(originID) == 0 {
		originID = eventID
	}
	c = clipboard.ClipPut{
		EventID: append([]byte(nil), eventID...), Origin: append([]byte(nil), origin...),
		OriginID: append([]byte(nil), originID...),
		Seq:      opts.Seq, CreatedAtMs: nowMs, ContentID: contentID, Kind: protocol.KindFileList,
		Payload: clipboard.PayloadRef{
			BlobID: contentID, Len: uint64(len(manifestRef)), Mime: &mime,
		},
		Blob:      &clipboard.PayloadRef{Inline: manifestRef, Len: uint64(len(manifestRef)), Mime: &mime},
		Sensitive: opts.Sensitive, DegradedFrom: opts.DegradedFrom, Preview: preview, Mime: &mime,
		Pinned: opts.Pinned, TTLMs: opts.TTLMs, Ts: nowMs, Schema: clipboard.ClipPutSchema,
	}
	if err := c.Validate(); err != nil {
		return clipboard.ClipPut{}, fmt.Errorf("%w: %v", ErrBadClipSync, err)
	}
	return c, nil
}

// SealClipPut seals a ClipPut body in an Envelope. The header must carry
// body_type=ClipPut and sender==clip.Origin; the envelope's signing key must
// derive that sender device_id (envelope.SealCBOR checks it).
func SealClipPut(header envelope.Header, groupKey []byte, senderKey ed25519.PrivateKey, clip clipboard.ClipPut, r io.Reader) (envelope.Envelope, error) {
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
	return envelope.SealCBOR(header, groupKey, senderKey, body, r)
}

// OpenClipPut opens a MsgClipPut envelope, verifies its sender key and ensures
// the ClipPut.origin equals the envelope sender.
func OpenClipPut(env envelope.Envelope, groupKey []byte, senderPub ed25519.PublicKey) (clipboard.ClipPut, error) {
	if env.BodyType != protocol.MsgClipPut {
		return clipboard.ClipPut{}, fmt.Errorf("%w: envelope body_type %s is not ClipPut", ErrBadClipSync, env.BodyType)
	}
	body, err := env.Open(groupKey, senderPub)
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
func SealClipAck(header envelope.Header, groupKey []byte, senderKey ed25519.PrivateKey, ack clipboard.ClipAck, r io.Reader) (envelope.Envelope, error) {
	if header.BodyType != protocol.MsgClipAck {
		return envelope.Envelope{}, fmt.Errorf("%w: header body_type %s is not ClipAck", ErrBadClipSync, header.BodyType)
	}
	body, err := ack.Encode()
	if err != nil {
		return envelope.Envelope{}, fmt.Errorf("%w: %v", ErrBadClipSync, err)
	}
	return envelope.SealCBOR(header, groupKey, senderKey, body, r)
}

// OpenClipAck opens and validates a MsgClipAck envelope. The caller must
// check that ack.Origin is this device and relate it to an outstanding
// delivery; this function only verifies the envelope signature and codec.
func OpenClipAck(env envelope.Envelope, groupKey []byte, senderPub ed25519.PublicKey) (clipboard.ClipAck, error) {
	if env.BodyType != protocol.MsgClipAck {
		return clipboard.ClipAck{}, fmt.Errorf("%w: envelope body_type %s is not ClipAck", ErrBadClipSync, env.BodyType)
	}
	body, err := env.Open(groupKey, senderPub)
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

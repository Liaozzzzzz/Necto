// Package clipboard implements the P0 clipboard message bodies (ClipPut,
// ClipAck, ...) from docs/protocol.md §7.1–§7.3 and their validation.
package clipboard

import (
	"bytes"
	"errors"
	"fmt"
	"unicode/utf8"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/filelist"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

const (
	// ClipPutSchema is the current ClipPut.schema value.
	ClipPutSchema uint8 = 1
	// MaxPreviewRunes bounds the optional preview string (protocol.md §7.1).
	MaxPreviewRunes = 200
)

var (
	// ErrBadMessage means a clipboard message body is structurally invalid.
	ErrBadMessage = errors.New("clipboard: invalid message")
	// ErrMessageTooLarge means an inline payload exceeds the 256 KiB threshold.
	ErrMessageTooLarge = errors.New("clipboard: inline payload exceeds 256 KiB")
	// ErrContentMismatch means content_id does not match the inline payload.
	ErrContentMismatch = errors.New("clipboard: content_id does not match inline payload")
)

// PayloadRef is the four-key payload reference used by ClipPut and friends.
// Exactly one of Inline or BlobID must be non-nil. An empty inline payload is
// represented by a non-nil zero-length slice.
type PayloadRef struct {
	Inline []byte
	BlobID []byte
	Len    uint64
	Mime   *string
}

// Validate checks that the payload reference has exactly one backing source,
// that a blob id is 32 bytes, and that inline data respects its length field and
// the 256 KiB inline threshold.
func (p PayloadRef) Validate() error {
	hasInline := p.Inline != nil
	hasBlob := p.BlobID != nil
	if hasInline == hasBlob {
		return fmt.Errorf("%w: payload must have exactly one of inline or blob_id", ErrBadMessage)
	}
	if hasInline {
		if p.Len != uint64(len(p.Inline)) {
			return fmt.Errorf("%w: payload.len %d != inline length %d", ErrBadMessage, p.Len, len(p.Inline))
		}
		if p.Len > protocol.InlineThreshold {
			return fmt.Errorf("%w: %d bytes", ErrMessageTooLarge, p.Len)
		}
	} else if len(p.BlobID) != ids.BlobIDSize {
		return fmt.Errorf("%w: blob_id is %d bytes, want %d", ErrBadMessage, len(p.BlobID), ids.BlobIDSize)
	}
	return nil
}

func optionalBytes(b []byte) any {
	if b == nil {
		return nil
	}
	return b
}

func optionalText(s *string) any {
	if s == nil {
		return nil
	}
	return *s
}

func (p PayloadRef) toMap() map[uint8]any {
	return map[uint8]any{
		1: optionalBytes(p.Inline),
		2: optionalBytes(p.BlobID),
		3: p.Len,
		4: optionalText(p.Mime),
	}
}

// Encode returns the canonical CBOR for PayloadRef.
func (p PayloadRef) Encode() ([]byte, error) {
	if err := p.Validate(); err != nil {
		return nil, err
	}
	return codec.Encode(p.toMap())
}

func decodePayloadRefMap(m map[uint8]any) (PayloadRef, error) {
	var p PayloadRef
	var err error
	if p.Inline, _, err = codec.GetOptionalBytes(m, 1); err != nil {
		return p, err
	}
	if p.BlobID, _, err = codec.GetOptionalBytes(m, 2); err != nil {
		return p, err
	}
	if p.Len, err = codec.GetUint(m, 3); err != nil {
		return p, err
	}
	if p.Mime, err = codec.GetOptionalText(m, 4); err != nil {
		return p, err
	}
	if err := p.Validate(); err != nil {
		return p, err
	}
	return p, nil
}

// DecodePayloadRef parses the canonical CBOR of a PayloadRef.
func DecodePayloadRef(data []byte) (PayloadRef, error) {
	var p PayloadRef
	v, err := codec.Decode(data)
	if err != nil {
		return p, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return p, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	p, err = decodePayloadRefMap(m)
	if err != nil {
		return p, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	return p, nil
}

// ClipPut is the body_type 0x0010 message: one new clipboard event.
//
// Sensitive is the only trace of the sender's detection result that crosses
// the wire (field 8). The matched rule id, its display name and the sender's
// whole rule set stay device-local; see docs/clipboard.md and docs/security.md.
type ClipPut struct {
	EventID      []byte
	Origin       []byte
	OriginID     []byte
	Seq          uint64
	CreatedAtMs  int64
	ContentID    []byte
	Kind         protocol.ClipKind
	Payload      PayloadRef
	Sensitive    bool
	DegradedFrom *protocol.ClipKind
	Preview      *string
	Mime         *string
	Blob         *PayloadRef
	Pinned       bool
	TTLMs        uint64
	Ts           int64
	Schema       uint8
}

// Validate checks all structural rules that do not require external state.
// For inline payloads it also recomputes content_id.
func (c ClipPut) Validate() error {
	if len(c.EventID) != ids.MsgIDSize {
		return fmt.Errorf("%w: event_id is %d bytes, want %d", ErrBadMessage, len(c.EventID), ids.MsgIDSize)
	}
	if len(c.Origin) != ids.DeviceIDSize {
		return fmt.Errorf("%w: origin is %d bytes, want %d", ErrBadMessage, len(c.Origin), ids.DeviceIDSize)
	}
	if len(c.OriginID) != ids.GroupIDSize {
		return fmt.Errorf("%w: origin_id is %d bytes, want %d", ErrBadMessage, len(c.OriginID), ids.GroupIDSize)
	}
	if len(c.ContentID) != ids.ContentIDSize {
		return fmt.Errorf("%w: content_id is %d bytes, want %d", ErrBadMessage, len(c.ContentID), ids.ContentIDSize)
	}
	if err := c.Payload.Validate(); err != nil {
		return err
	}
	if c.Blob != nil {
		if c.Kind != protocol.KindFileList && c.Payload.Inline != nil {
			return fmt.Errorf("%w: blob manifest is only valid when payload is a blob", ErrBadMessage)
		}
		if err := c.Blob.Validate(); err != nil {
			return err
		}
	}
	if c.Kind == protocol.KindFileList {
		if c.Blob == nil || c.Blob.Inline == nil {
			return fmt.Errorf("%w: file-list requires an inline blob manifest", ErrBadMessage)
		}
		if c.Payload.Inline != nil {
			return fmt.Errorf("%w: file-list payload must use blob_id, not inline", ErrBadMessage)
		}
		// Older single-group clips used the manifest ciphertext hash as the
		// content id. Multi-group fan-out needs an identity that survives
		// different per-group manifests, so accept the logical-list id too.
		logicalMatch := false
		if list, err := filelist.Decode(c.Blob.Inline); err == nil {
			logicalMatch = bytes.Equal(c.ContentID, list.ContentID())
		}
		if !logicalMatch && !bytes.Equal(c.ContentID, ids.BlobID(c.Blob.Inline)) {
			return fmt.Errorf("%w: file-list content_id is not the logical list id or manifest BLAKE3", ErrContentMismatch)
		}
		if !bytes.Equal(c.Payload.BlobID, c.ContentID) || c.Payload.Len != uint64(len(c.Blob.Inline)) {
			return fmt.Errorf("%w: file-list payload reference does not match blob manifest", ErrBadMessage)
		}
	} else if c.Payload.Inline == nil {
		if c.Blob == nil || c.Blob.Inline == nil {
			return fmt.Errorf("%w: blob payload requires an inline manifest", ErrBadMessage)
		}
	}
	if c.Schema != ClipPutSchema {
		return fmt.Errorf("%w: schema %d, want %d", ErrBadMessage, c.Schema, ClipPutSchema)
	}
	if c.Ts != c.CreatedAtMs {
		return fmt.Errorf("%w: ts %d != created_at_ms %d", ErrBadMessage, c.Ts, c.CreatedAtMs)
	}
	if c.Preview != nil && utf8.RuneCountInString(*c.Preview) > MaxPreviewRunes {
		return fmt.Errorf("%w: preview is longer than %d characters", ErrBadMessage, MaxPreviewRunes)
	}
	if c.Kind != protocol.KindFileList && c.Payload.Inline != nil &&
		!bytes.Equal(c.ContentID, ids.ContentID(uint8(c.Kind), c.Payload.Inline)) {
		return ErrContentMismatch
	}
	return nil
}

func (c ClipPut) toMap() map[uint8]any {
	var degraded any
	if c.DegradedFrom != nil {
		degraded = uint8(*c.DegradedFrom)
	}
	var blob any
	if c.Blob != nil {
		blob = c.Blob.toMap()
	}
	return map[uint8]any{
		1:  c.EventID,
		2:  c.Origin,
		3:  c.Seq,
		4:  c.CreatedAtMs,
		5:  c.ContentID,
		6:  uint8(c.Kind),
		7:  c.Payload.toMap(),
		8:  c.Sensitive,
		9:  degraded,
		10: optionalText(c.Preview),
		11: optionalText(c.Mime),
		12: blob,
		13: c.Pinned,
		14: c.TTLMs,
		15: c.Ts,
		16: c.Schema,
		17: c.OriginID,
	}
}

// Encode returns the canonical CBOR of the ClipPut message body.
func (c ClipPut) Encode() ([]byte, error) {
	if err := c.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(c.toMap())
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	return b, nil
}

// DecodeClipPut parses a canonical ClipPut body and validates it.
func DecodeClipPut(data []byte) (ClipPut, error) {
	var c ClipPut
	v, err := codec.Decode(data)
	if err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.EventID, err = codec.GetBytes(m, 1); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.Origin, err = codec.GetBytes(m, 2); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.Seq, err = codec.GetUint(m, 3); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.CreatedAtMs, err = codec.GetInt(m, 4); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.ContentID, err = codec.GetBytes(m, 5); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	kind, err := codec.GetUint8(m, 6)
	if err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	c.Kind = protocol.ClipKind(kind)
	payloadMap, err := codec.GetMap(m, 7)
	if err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.Payload, err = decodePayloadRefMap(payloadMap); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.Sensitive, err = codec.GetBool(m, 8); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if v, ok := m[9]; ok && v != nil {
		d, err := codec.AsUint8(v)
		if err != nil {
			return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
		}
		df := protocol.ClipKind(d)
		c.DegradedFrom = &df
	}
	if c.Preview, err = codec.GetOptionalText(m, 10); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.Mime, err = codec.GetOptionalText(m, 11); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if v, ok := m[12]; ok && v != nil {
		blobMap, err := codec.AsMap(v)
		if err != nil {
			return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
		}
		p, err := decodePayloadRefMap(blobMap)
		if err != nil {
			return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
		}
		c.Blob = &p
	}
	if c.Pinned, err = codec.GetBool(m, 13); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.TTLMs, err = codec.GetUint(m, 14); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.Ts, err = codec.GetInt(m, 15); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.Schema, err = codec.GetUint8(m, 16); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if c.OriginID, err = codec.GetBytes(m, 17); err != nil {
		return c, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if err := c.Validate(); err != nil {
		return c, err
	}
	return c, nil
}

// AckResult is ClipAck.result. Unknown values are preserved (protocol enum
// forward-compatibility rule) and render as "unknown".
type AckResult uint8

const (
	AckApplied AckResult = 0
	AckSkipped AckResult = 1
	AckFailed  AckResult = 2
	// AckStored means the receiver saved the clip to its local history but
	// deliberately did not write it to the system clipboard. The receiving
	// user can apply it manually. This is the acknowledgement for a
	// peer-confirmed sensitive clip.
	AckStored AckResult = 3
	// AckRejected means the receiver deliberately refused this content, for
	// example because its local permission or reconnect catch-up policy says
	// no. It is terminal and is not a transport failure.
	AckRejected AckResult = 4
)

func (r AckResult) String() string {
	switch r {
	case AckApplied:
		return "applied"
	case AckSkipped:
		return "skipped"
	case AckFailed:
		return "failed"
	case AckStored:
		return "stored"
	case AckRejected:
		return "rejected"
	default:
		return fmt.Sprintf("unknown(%d)", uint8(r))
	}
}

// ClipAck is the 0x0011 message acknowledging one clipboard event.
type ClipAck struct {
	EventID     []byte
	Origin      []byte
	OriginID    []byte
	Seq         uint64
	Result      AckResult
	Reason      *string
	AppliedAtMs int64
}

// Validate checks ClipAck field lengths.
func (a ClipAck) Validate() error {
	if len(a.EventID) != ids.MsgIDSize {
		return fmt.Errorf("%w: event_id is %d bytes, want %d", ErrBadMessage, len(a.EventID), ids.MsgIDSize)
	}
	if len(a.Origin) != ids.DeviceIDSize {
		return fmt.Errorf("%w: origin is %d bytes, want %d", ErrBadMessage, len(a.Origin), ids.DeviceIDSize)
	}
	return nil
}

// Encode returns the canonical CBOR of the ClipAck message body.
func (a ClipAck) Encode() ([]byte, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	m := map[uint8]any{
		1: a.EventID,
		2: a.Origin,
		3: a.Seq,
		4: uint8(a.Result),
		5: optionalText(a.Reason),
		6: a.AppliedAtMs,
	}
	if len(a.OriginID) != 0 {
		m[7] = a.OriginID
	}
	b, err := codec.Encode(m)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	return b, nil
}

// DecodeClipAck parses a canonical ClipAck body.
func DecodeClipAck(data []byte) (ClipAck, error) {
	var a ClipAck
	v, err := codec.Decode(data)
	if err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if a.EventID, err = codec.GetBytes(m, 1); err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if a.Origin, err = codec.GetBytes(m, 2); err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if a.Seq, err = codec.GetUint(m, 3); err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	result, err := codec.GetUint8(m, 4)
	if err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	a.Result = AckResult(result)
	if a.Reason, err = codec.GetOptionalText(m, 5); err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if a.AppliedAtMs, err = codec.GetInt(m, 6); err != nil {
		return a, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if v, ok := m[7]; ok && v != nil {
		if a.OriginID, err = codec.AsBytes(v); err != nil {
			return a, fmt.Errorf("%w: %v", ErrBadMessage, err)
		}
		if len(a.OriginID) != ids.GroupIDSize {
			return a, fmt.Errorf("%w: origin_id is %d bytes", ErrBadMessage, len(a.OriginID))
		}
	}
	if err := a.Validate(); err != nil {
		return a, err
	}
	return a, nil
}

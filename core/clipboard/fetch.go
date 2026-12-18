package clipboard

import (
	"bytes"
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// ClipFetch is the 0x0012 request for a payload that is not carried inline
// (protocol.md §7.3). BlobID is optional; WantInline asks for inline content
// in the result when available.
type ClipFetch struct {
	ContentID  []byte
	BlobID     []byte
	WantInline bool
}

// Validate checks the content id and optional blob id lengths.
func (f ClipFetch) Validate() error {
	if len(f.ContentID) != ids.ContentIDSize {
		return fmt.Errorf("%w: content_id is %d bytes", ErrBadMessage, len(f.ContentID))
	}
	if f.BlobID != nil && len(f.BlobID) != ids.BlobIDSize {
		return fmt.Errorf("%w: blob_id is %d bytes", ErrBadMessage, len(f.BlobID))
	}
	return nil
}

// Encode returns canonical CBOR for ClipFetch.
func (f ClipFetch) Encode() ([]byte, error) {
	if err := f.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{
		1: f.ContentID,
		2: optionalBytes(f.BlobID),
		3: f.WantInline,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	return b, nil
}

// DecodeClipFetch parses a canonical ClipFetch body.
func DecodeClipFetch(data []byte) (ClipFetch, error) {
	var f ClipFetch
	v, err := codec.Decode(data)
	if err != nil {
		return f, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return f, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if f.ContentID, err = codec.GetBytes(m, 1); err != nil {
		return f, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if f.BlobID, _, err = codec.GetOptionalBytes(m, 2); err != nil {
		return f, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if f.WantInline, err = codec.GetBool(m, 3); err != nil {
		return f, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if err := f.Validate(); err != nil {
		return f, err
	}
	return f, nil
}

// ClipFetchResult is the 0x0013 response. Payload is null when Found is false;
// when Found is true it must be a valid PayloadRef.
type ClipFetchResult struct {
	ContentID []byte
	Found     bool
	Payload   *PayloadRef
	Kind      protocol.ClipKind
}

// Validate checks content id, found/payload consistency, and an inline
// content_id match.
func (r ClipFetchResult) Validate() error {
	if len(r.ContentID) != ids.ContentIDSize {
		return fmt.Errorf("%w: content_id is %d bytes", ErrBadMessage, len(r.ContentID))
	}
	if !r.Found {
		if r.Payload != nil {
			return fmt.Errorf("%w: found=false must have null payload", ErrBadMessage)
		}
		return nil
	}
	if r.Payload == nil {
		return fmt.Errorf("%w: found=true requires a payload", ErrBadMessage)
	}
	if err := r.Payload.Validate(); err != nil {
		return err
	}
	if r.Payload.Inline != nil && !bytes.Equal(r.ContentID, ids.ContentID(uint8(r.Kind), r.Payload.Inline)) {
		return ErrContentMismatch
	}
	return nil
}

// Encode returns canonical CBOR for ClipFetchResult.
func (r ClipFetchResult) Encode() ([]byte, error) {
	if err := r.Validate(); err != nil {
		return nil, err
	}
	var payload any
	if r.Payload != nil {
		payload = r.Payload.toMap()
	}
	b, err := codec.Encode(map[uint8]any{
		1: r.ContentID,
		2: r.Found,
		3: payload,
		4: uint8(r.Kind),
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	return b, nil
}

// DecodeClipFetchResult parses a canonical ClipFetchResult body.
func DecodeClipFetchResult(data []byte) (ClipFetchResult, error) {
	var r ClipFetchResult
	v, err := codec.Decode(data)
	if err != nil {
		return r, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return r, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if r.ContentID, err = codec.GetBytes(m, 1); err != nil {
		return r, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if r.Found, err = codec.GetBool(m, 2); err != nil {
		return r, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if v, ok := m[3]; ok && v != nil {
		pm, err := codec.AsMap(v)
		if err != nil {
			return r, fmt.Errorf("%w: payload: %v", ErrBadMessage, err)
		}
		p, err := decodePayloadRefMap(pm)
		if err != nil {
			return r, err
		}
		r.Payload = &p
	}
	kind, err := codec.GetUint8(m, 4)
	if err != nil {
		return r, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	r.Kind = protocol.ClipKind(kind)
	if err := r.Validate(); err != nil {
		return r, err
	}
	return r, nil
}

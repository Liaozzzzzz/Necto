package clipboard

import (
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestClipFetchRoundTrip(t *testing.T) {
	cid := ids.ContentID(0, []byte("hello"))
	f := ClipFetch{ContentID: cid, BlobID: ids.BlobID([]byte("blob")), WantInline: true}
	b, err := f.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeClipFetch(b)
	if err != nil || !reflect.DeepEqual(got, f) {
		t.Fatalf("ClipFetch round trip = %#v, %v", got, err)
	}
	noBlob := ClipFetch{ContentID: cid}
	b, err = noBlob.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err = DecodeClipFetch(b)
	if err != nil || got.BlobID != nil || got.WantInline {
		t.Fatalf("ClipFetch without blob = %#v, %v", got, err)
	}
	if _, err := (ClipFetch{ContentID: cid[:31]}).Encode(); !errors.Is(err, ErrBadMessage) {
		t.Error("short content_id accepted")
	}
	if _, err := (ClipFetch{ContentID: cid, BlobID: make([]byte, 31)}).Encode(); !errors.Is(err, ErrBadMessage) {
		t.Error("short blob_id accepted")
	}
}

func TestClipFetchResultRoundTrip(t *testing.T) {
	text := []byte("hello")
	cid := ids.ContentID(0, text)
	p := PayloadRef{Inline: text, Len: uint64(len(text))}
	found := ClipFetchResult{ContentID: cid, Found: true, Payload: &p, Kind: protocol.KindText}
	b, err := found.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeClipFetchResult(b)
	if err != nil || !reflect.DeepEqual(got, found) {
		t.Fatalf("ClipFetchResult round trip = %#v, %v", got, err)
	}
	blobPayload := PayloadRef{BlobID: ids.BlobID([]byte("file")), Len: 1234}
	blob := ClipFetchResult{ContentID: make([]byte, 32), Found: true, Payload: &blobPayload, Kind: protocol.KindBinary}
	b, err = blob.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err = DecodeClipFetchResult(b)
	if err != nil || !reflect.DeepEqual(got, blob) {
		t.Fatalf("blob ClipFetchResult round trip = %#v, %v", got, err)
	}
	miss := ClipFetchResult{ContentID: cid, Found: false}
	b, err = miss.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err = DecodeClipFetchResult(b)
	if err != nil || got.Found || got.Payload != nil {
		t.Fatalf("miss ClipFetchResult round trip = %#v, %v", got, err)
	}
}

func TestClipFetchResultValidation(t *testing.T) {
	text := []byte("hello")
	cid := ids.ContentID(0, text)
	p := PayloadRef{Inline: text, Len: uint64(len(text))}
	bad := ClipFetchResult{ContentID: cid, Found: true, Payload: &p, Kind: protocol.KindText}
	if err := bad.Validate(); err != nil {
		t.Fatal(err)
	}
	p2 := p
	bad.ContentID = make([]byte, 32)
	if err := bad.Validate(); !errors.Is(err, ErrContentMismatch) {
		t.Error("mismatched inline content_id accepted")
	}
	if err := (ClipFetchResult{ContentID: cid, Found: true}).Validate(); !errors.Is(err, ErrBadMessage) {
		t.Error("found=true without payload accepted")
	}
	if err := (ClipFetchResult{ContentID: cid, Payload: &p2}).Validate(); !errors.Is(err, ErrBadMessage) {
		t.Error("found=false with payload accepted")
	}
	if err := (ClipFetchResult{ContentID: cid[:31], Found: false}).Validate(); !errors.Is(err, ErrBadMessage) {
		t.Error("short content_id accepted")
	}
}

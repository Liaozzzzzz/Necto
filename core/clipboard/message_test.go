package clipboard

import (
	"bytes"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func strptr(s string) *string { return &s }

func textPut(t *testing.T, text string) ClipPut {
	t.Helper()
	const ts = int64(1766000000000)
	return ClipPut{
		EventID:     seq(0x01, 16),
		Origin:      seq(0x10, 16),
		OriginID:    seq(0x20, 16),
		Seq:         7,
		CreatedAtMs: ts,
		ContentID:   ids.ContentID(uint8(protocol.KindText), []byte(text)),
		Kind:        protocol.KindText,
		Payload:     PayloadRef{Inline: []byte(text), Len: uint64(len(text))},
		Preview:     strptr(text),
		Mime:        strptr("text/plain"),
		TTLMs:       0,
		Ts:          ts,
		Schema:      1,
	}
}

func TestClipPutRoundTrip(t *testing.T) {
	c := textPut(t, "hello")
	b, err := c.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeClipPut(b)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, c) {
		t.Fatalf("decoded ClipPut = %#v\nwant %#v", got, c)
	}
	again, err := got.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(b, again) {
		t.Fatal("ClipPut re-encode changed bytes")
	}
}

func TestClipPutOptionalFieldsAndEmptyText(t *testing.T) {
	c := textPut(t, "")
	df := protocol.KindHTML
	c.DegradedFrom = &df
	c.Sensitive = true
	c.Pinned = true
	c.TTLMs = 604800000
	c.Seq = 0
	c.Payload.Mime = strptr("text/plain")
	b, err := c.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeClipPut(b)
	if err != nil {
		t.Fatal(err)
	}
	if got.Payload.Inline == nil || len(got.Payload.Inline) != 0 {
		t.Fatal("empty inline payload did not survive as non-nil empty bytes")
	}
	if got.DegradedFrom == nil || *got.DegradedFrom != protocol.KindHTML {
		t.Fatalf("degraded_from = %v", got.DegradedFrom)
	}
	if !reflect.DeepEqual(got, c) {
		t.Fatalf("decoded = %#v\nwant %#v", got, c)
	}
}

func TestClipPutBlobAndUnknownKind(t *testing.T) {
	c := textPut(t, "x")
	// Preserve an unknown enum value (forward compatibility).
	c.Kind = protocol.ClipKind(200)
	c.ContentID = ids.ContentID(200, c.Payload.Inline)
	c.Payload.Mime = nil
	b, err := c.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeClipPut(b)
	if err != nil {
		t.Fatal(err)
	}
	if got.Kind != protocol.ClipKind(200) {
		t.Fatalf("unknown kind = %d", got.Kind)
	}

	blobClip := textPut(t, "x")
	blobClip.Kind = protocol.KindFileList
	blobClip.ContentID = ids.BlobID([]byte("manifest"))
	blobClip.Payload = PayloadRef{BlobID: ids.BlobID([]byte("manifest")), Len: 8}
	blob := PayloadRef{Inline: []byte("manifest"), Len: 8}
	blobClip.Blob = &blob
	b, err = blobClip.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err = DecodeClipPut(b)
	if err != nil {
		t.Fatal(err)
	}
	if got.Blob == nil || !bytes.Equal(got.Blob.Inline, []byte("manifest")) {
		t.Fatalf("blob ref = %#v", got.Blob)
	}
}

func TestClipPutValidation(t *testing.T) {
	base := textPut(t, "hello")
	run := func(name string, mutate func(*ClipPut), want error) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			c := base
			c.Payload.Mime = nil
			mutate(&c)
			if err := c.Validate(); !errors.Is(err, want) {
				t.Fatalf("Validate = %v, want %v", err, want)
			}
		})
	}
	run("content mismatch", func(c *ClipPut) { c.ContentID = make([]byte, 32) }, ErrContentMismatch)
	run("payload has neither", func(c *ClipPut) { c.Payload = PayloadRef{Len: 0} }, ErrBadMessage)
	run("payload has both", func(c *ClipPut) { c.Payload.BlobID = make([]byte, 32) }, ErrBadMessage)
	run("short blob id", func(c *ClipPut) {
		c.Payload.Inline = nil
		c.Payload.BlobID = make([]byte, 31)
	}, ErrBadMessage)
	run("len mismatch", func(c *ClipPut) { c.Payload.Len = 4 }, ErrBadMessage)
	run("inline over threshold", func(c *ClipPut) {
		data := make([]byte, protocol.InlineThreshold+1)
		c.ContentID = ids.ContentID(0, data)
		c.Payload.Inline = data
		c.Payload.Len = uint64(len(data))
	}, ErrMessageTooLarge)
	run("bad origin", func(c *ClipPut) { c.Origin = c.Origin[:15] }, ErrBadMessage)
	run("bad origin id", func(c *ClipPut) { c.OriginID = c.OriginID[:15] }, ErrBadMessage)
	run("bad event id", func(c *ClipPut) { c.EventID = c.EventID[:15] }, ErrBadMessage)
	run("bad content id", func(c *ClipPut) { c.ContentID = c.ContentID[:31] }, ErrBadMessage)
	run("schema", func(c *ClipPut) { c.Schema = 2 }, ErrBadMessage)
	run("ts mismatch", func(c *ClipPut) { c.Ts++ }, ErrBadMessage)
	run("blob for non file-list", func(c *ClipPut) {
		p := PayloadRef{Inline: []byte("x"), Len: 1}
		c.Blob = &p
	}, ErrBadMessage)
	run("preview too long", func(c *ClipPut) {
		long := strings.Repeat("x", MaxPreviewRunes+1)
		c.Preview = &long
	}, ErrBadMessage)
}

func TestPayloadRefValidation(t *testing.T) {
	for i, p := range []PayloadRef{
		{},
		{Inline: []byte("a"), Len: 1, BlobID: make([]byte, 32)},
		{Inline: []byte("abc"), Len: 2},
		{BlobID: make([]byte, 31)},
	} {
		if err := p.Validate(); err == nil {
			t.Errorf("bad PayloadRef %d accepted", i)
		}
	}
	valid := []PayloadRef{
		{Inline: []byte("a"), Len: 1},
		{Inline: []byte{}, Len: 0},
		{BlobID: make([]byte, 32), Len: 123456789},
	}
	for i, p := range valid {
		if err := p.Validate(); err != nil {
			t.Errorf("valid PayloadRef %d rejected: %v", i, err)
		}
		b, err := p.Encode()
		if err != nil {
			t.Fatal(err)
		}
		got, err := DecodePayloadRef(b)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got, p) {
			t.Errorf("PayloadRef round trip = %#v, want %#v", got, p)
		}
	}
}

func TestClipAckRoundTrip(t *testing.T) {
	reason := "unsupported kind"
	cases := []ClipAck{
		{EventID: seq(1, 16), Origin: seq(2, 16), Seq: 9, Result: AckApplied, AppliedAtMs: 1766000000001},
		{EventID: seq(3, 16), Origin: seq(4, 16), Seq: 10, Result: AckSkipped, Reason: &reason, AppliedAtMs: -1},
		{EventID: seq(5, 16), Origin: seq(6, 16), Seq: 11, Result: AckStored, AppliedAtMs: 0},
		{EventID: seq(7, 16), Origin: seq(8, 16), Seq: 12, Result: 99, AppliedAtMs: 0},
	}
	for i, a := range cases {
		b, err := a.Encode()
		if err != nil {
			t.Fatalf("case %d: %v", i, err)
		}
		got, err := DecodeClipAck(b)
		if err != nil {
			t.Fatalf("case %d: %v", i, err)
		}
		if !reflect.DeepEqual(got, a) {
			t.Fatalf("case %d decoded = %#v, want %#v", i, got, a)
		}
	}
	if AckApplied.String() != "applied" || AckStored.String() != "stored" || AckResult(99).String() != "unknown(99)" {
		t.Error("unexpected AckResult.String output")
	}
	if _, err := (ClipAck{EventID: make([]byte, 15)}).Encode(); !errors.Is(err, ErrBadMessage) {
		t.Error("short ClipAck event_id accepted")
	}
}

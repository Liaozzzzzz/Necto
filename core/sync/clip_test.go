package sync

import (
	"bytes"
	"crypto/ed25519"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/identity"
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

func TestPreviewText(t *testing.T) {
	if got := PreviewText([]byte("hello"), 10); got != "hello" {
		t.Fatalf("PreviewText short = %q", got)
	}
	if got := PreviewText([]byte("abcdef"), 3); got != "abc" {
		t.Fatalf("PreviewText truncate = %q", got)
	}
	if got := PreviewText([]byte("你好世界"), 2); got != "你好" {
		t.Fatalf("PreviewText runes = %q", got)
	}
	if PreviewText([]byte("abc"), 0) != "" || PreviewText(nil, 5) != "" {
		t.Fatal("PreviewText zero cases")
	}
}

func TestNewTextClipPut(t *testing.T) {
	origin := seq(0x10, 16)
	eventID := seq(0x01, 16)
	text := []byte("  hello\r\nworld  ")
	preview := "custom"
	clip, err := NewTextClipPut(origin, eventID, text, 1766000000000, TextClipOptions{
		Seq: 7, TTLMs: 604800000, Pinned: true, Preview: &preview,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := clip.Validate(); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(clip.Payload.Inline, text) {
		t.Fatal("text was altered")
	}
	if !bytes.Equal(clip.ContentID, ids.ContentID(uint8(protocol.KindText), text)) {
		t.Fatal("content_id is not computed over the exact text")
	}
	if clip.Seq != 7 || clip.TTLMs != 604800000 || !clip.Pinned || clip.Sensitive {
		t.Fatalf("options not copied: %+v", clip)
	}
	if clip.Preview == nil || *clip.Preview != "custom" {
		t.Fatalf("preview = %v", clip.Preview)
	}
	if clip.Mime == nil || *clip.Mime != "text/plain" {
		t.Fatalf("mime = %v", clip.Mime)
	}
	if clip.Schema != 1 || clip.Ts != 1766000000000 || clip.CreatedAtMs != 1766000000000 {
		t.Fatal("schema/timestamps wrong")
	}
}

func TestNewTextClipPutDefaultsAndEmptyText(t *testing.T) {
	origin := seq(0x10, 16)
	eventID := seq(0x01, 16)
	clip, err := NewTextClipPut(origin, eventID, []byte("hello"), 123, TextClipOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if clip.Preview == nil || *clip.Preview != "hello" {
		t.Fatalf("auto preview = %v", clip.Preview)
	}
	empty, err := NewTextClipPut(origin, eventID, []byte{}, 123, TextClipOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if empty.Payload.Inline == nil || len(empty.Payload.Inline) != 0 {
		t.Fatal("empty inline payload not preserved as non-nil empty bytes")
	}
	if !bytes.Equal(empty.ContentID, ids.ContentID(0, []byte{})) {
		t.Fatal("empty text content id wrong")
	}
	sens, err := NewTextClipPut(origin, eventID, []byte("password=secret"), 123, TextClipOptions{Sensitive: true})
	if err != nil {
		t.Fatal(err)
	}
	if !sens.Sensitive || sens.Preview != nil {
		t.Fatal("sensitive clip should not auto-generate a preview")
	}
	if _, err := NewTextClipPut(origin[:15], eventID, nil, 1, TextClipOptions{}); !errors.Is(err, ErrBadClipSync) {
		t.Error("short origin accepted")
	}
	if _, err := NewTextClipPut(origin, eventID[:15], nil, 1, TextClipOptions{}); !errors.Is(err, ErrBadClipSync) {
		t.Error("short event id accepted")
	}
	if _, err := NewTextClipPut(origin, eventID, make([]byte, protocol.InlineThreshold+1), 1, TextClipOptions{}); !errors.Is(err, ErrBadClipSync) {
		t.Error("oversize inline text accepted")
	}
}

func TestSealAndOpenClipPut(t *testing.T) {
	ident, err := identity.Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	text := []byte("hello sealed clip")
	clip, err := NewTextClipPut(ident.DeviceID, seq(0x01, 16), text, 1766000000000, TextClipOptions{Seq: 9})
	if err != nil {
		t.Fatal(err)
	}
	header := envelope.Header{
		Version: envelope.Version, GroupID: seq(0x20, 16), Epoch: 3,
		Sender: ident.DeviceID, MsgID: seq(0x30, 16),
		SentAtMs: 1766000000000, TTLMs: 604800000, Recipients: [][]byte{},
		BodyType: protocol.MsgClipPut,
	}
	groupKey := seq(0x40, 32)
	env, err := SealClipPut(header, groupKey, ident.Ed25519Private, clip, bytes.NewReader(seq(0x50, 24)))
	if err != nil {
		t.Fatal(err)
	}
	if err := env.Validate(); err != nil {
		t.Fatal(err)
	}
	got, err := OpenClipPut(env, groupKey, ident.Ed25519Public)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, clip) {
		t.Fatalf("opened clip differs:\n got %#v\nwant %#v", got, clip)
	}
	// Wrong envelope body type is rejected before opening.
	wrongType := env
	wrongType.BodyType = protocol.MsgClipAck
	if _, err := OpenClipPut(wrongType, groupKey, ident.Ed25519Public); !errors.Is(err, ErrBadClipSync) {
		t.Errorf("wrong envelope body type error = %v", err)
	}
	wrongHeader := header
	wrongHeader.BodyType = protocol.MsgClipAck
	if _, err := SealClipPut(wrongHeader, groupKey, ident.Ed25519Private, clip, bytes.NewReader(seq(0x50, 24))); !errors.Is(err, ErrBadClipSync) {
		t.Errorf("wrong header body type error = %v", err)
	}
	wrongHeader = header
	wrongHeader.Sender = seq(0x60, 16)
	if _, err := SealClipPut(wrongHeader, groupKey, ident.Ed25519Private, clip, bytes.NewReader(seq(0x50, 24))); !errors.Is(err, ErrBadClipSync) {
		t.Errorf("header/clip origin mismatch error = %v", err)
	}
}

func TestSealAndOpenClipAck(t *testing.T) {
	reader, err := identity.Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	origin := seq(0x11, 16)
	reason := "already at clipboard"
	ack := clipboard.ClipAck{
		EventID: seq(0x21, 16), Origin: origin, Seq: 9,
		Result: clipboard.AckApplied, Reason: &reason, AppliedAtMs: 1766000000123,
	}
	header := envelope.Header{
		Version: envelope.Version, GroupID: seq(0x20, 16), Epoch: 3,
		Sender: reader.DeviceID, MsgID: seq(0x30, 16),
		SentAtMs: 1766000000000, TTLMs: 604800000,
		Recipients: [][]byte{origin}, BodyType: protocol.MsgClipAck,
	}
	groupKey := seq(0x40, 32)
	env, err := SealClipAck(header, groupKey, reader.Ed25519Private, ack, bytes.NewReader(seq(0x50, 24)))
	if err != nil {
		t.Fatal(err)
	}
	got, err := OpenClipAck(env, groupKey, reader.Ed25519Public)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, ack) {
		t.Fatalf("opened ack differs:\n got %#v\nwant %#v", got, ack)
	}
	wrongType := env
	wrongType.BodyType = protocol.MsgClipPut
	if _, err := OpenClipAck(wrongType, groupKey, reader.Ed25519Public); !errors.Is(err, ErrBadClipSync) {
		t.Fatalf("wrong type error = %v", err)
	}
	other, err := identity.Generate(bytes.NewReader(seq(0x60, 64)))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := SealClipAck(header, groupKey, other.Ed25519Private, ack, bytes.NewReader(seq(0x51, 24))); err == nil {
		t.Fatal("SealClipAck accepted a body signed under another sender identity")
	}
}

func TestOpenClipPutChecksOriginMatchesSender(t *testing.T) {
	ident, _ := identity.Generate(bytes.NewReader(seq(0, 64)))
	other := seq(0x99, 16)
	// Build a valid ClipPut whose origin is not the envelope sender.
	clip, err := NewTextClipPut(other, seq(0x01, 16), []byte("hi"), 1, TextClipOptions{})
	if err != nil {
		t.Fatal(err)
	}
	body, _ := clip.Encode()
	header := envelope.Header{
		Version: envelope.Version, GroupID: seq(0x20, 16), Epoch: 3,
		Sender: ident.DeviceID, MsgID: seq(0x30, 16),
		SentAtMs: 1, TTLMs: 0, BodyType: protocol.MsgClipPut,
	}
	env, err := envelope.SealCBOR(header, seq(0x40, 32), ident.Ed25519Private, body, bytes.NewReader(seq(0x50, 24)))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := OpenClipPut(env, seq(0x40, 32), ed25519.PublicKey(ident.Ed25519Public)); !errors.Is(err, ErrBadClipSync) {
		t.Fatalf("origin/sender mismatch error = %v", err)
	}
}

func TestSealClipPutSignerMismatch(t *testing.T) {
	ident, _ := identity.Generate(bytes.NewReader(seq(0, 64)))
	other, _ := identity.Generate(bytes.NewReader(seq(64, 64)))
	clip, _ := NewTextClipPut(ident.DeviceID, seq(1, 16), []byte("x"), 1, TextClipOptions{})
	header := envelope.Header{
		Version: 1, GroupID: seq(0x20, 16), Epoch: 1, Sender: ident.DeviceID,
		MsgID: seq(0x30, 16), BodyType: protocol.MsgClipPut,
	}
	if _, err := SealClipPut(header, seq(0x40, 32), other.Ed25519Private, clip, bytes.NewReader(seq(0x50, 24))); err == nil {
		t.Fatal("SealClipPut accepted a signing key that does not derive header.sender")
	}
}

func TestNewClipPutRichInlineKinds(t *testing.T) {
	origin := seq(0x10, 16)
	eventID := seq(0x01, 16)
	now := int64(1766000000000)

	htmlFragment := []byte("<b>hello</b>")
	cfHTML, err := clipboard.BuildCFHTML(htmlFragment)
	if err != nil {
		t.Fatal(err)
	}
	preview := "hello"
	degraded := protocol.KindRTF
	htmlClip, err := NewClipPut(origin, eventID, protocol.KindHTML, cfHTML, now, TextClipOptions{
		Seq: 3, Preview: &preview, DegradedFrom: &degraded,
	})
	if err != nil {
		t.Fatal(err)
	}
	if htmlClip.Kind != protocol.KindHTML || !bytes.Equal(htmlClip.Payload.Inline, htmlFragment) {
		t.Fatalf("HTML clip payload = %q, kind=%d", htmlClip.Payload.Inline, htmlClip.Kind)
	}
	if !bytes.Equal(htmlClip.ContentID, ids.ContentID(uint8(protocol.KindHTML), htmlFragment)) {
		t.Fatal("HTML content id was not computed over the CF_HTML-stripped payload")
	}
	if htmlClip.Mime == nil || *htmlClip.Mime != "text/html;charset=utf-8" ||
		htmlClip.Preview == nil || *htmlClip.Preview != preview ||
		htmlClip.DegradedFrom == nil || *htmlClip.DegradedFrom != degraded {
		t.Fatalf("HTML clip metadata = %+v", htmlClip)
	}
	body, err := htmlClip.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := clipboard.DecodeClipPut(body); err != nil {
		t.Fatalf("encoded rich ClipPut does not decode: %v", err)
	}

	rtf := []byte(`{\rtf1\ansi hello}`)
	rtfClip, err := NewClipPut(origin, eventID, protocol.KindRTF, rtf, now, TextClipOptions{})
	if err != nil || !bytes.Equal(rtfClip.Payload.Inline, rtf) || rtfClip.Mime == nil || *rtfClip.Mime != "text/rtf" {
		t.Fatalf("RTF clip = %+v, %v", rtfClip, err)
	}
	png := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, []byte("payload")...)
	pngClip, err := NewClipPut(origin, eventID, protocol.KindImagePNG, png, now, TextClipOptions{})
	if err != nil || !bytes.Equal(pngClip.Payload.Inline, png) || pngClip.Mime == nil || *pngClip.Mime != "image/png" {
		t.Fatalf("PNG clip = %+v, %v", pngClip, err)
	}
	if pngClip.Preview != nil {
		t.Fatalf("non-text clip got an automatic text preview: %v", *pngClip.Preview)
	}
}

func TestNewClipPutRejectsUnsupportedInlineKindsAndOversize(t *testing.T) {
	origin := seq(0x10, 16)
	eventID := seq(0x01, 16)
	for _, kind := range []protocol.ClipKind{protocol.KindFileList, protocol.KindBinary, 200} {
		if _, err := NewClipPut(origin, eventID, kind, []byte("x"), 1, TextClipOptions{}); !errors.Is(err, ErrBadClipSync) {
			t.Fatalf("kind %d error = %v, want ErrBadClipSync", kind, err)
		}
	}
	if _, err := NewClipPut(origin, eventID, protocol.KindHTML, make([]byte, protocol.InlineThreshold+1), 1, TextClipOptions{}); !errors.Is(err, ErrBadClipSync) {
		t.Fatalf("oversize HTML error = %v", err)
	}
	if _, err := NewClipPut(origin[:15], eventID, protocol.KindImagePNG, []byte("x"), 1, TextClipOptions{}); !errors.Is(err, ErrBadClipSync) {
		t.Fatalf("short origin error = %v", err)
	}
}

package platform

import (
	"bytes"
	"testing"

	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestRawClipPrimaryPrefersRichFormats(t *testing.T) {
	html := []byte("<b>hello</b>")
	raw := &RawClip{Text: "hello", HTML: html, RTF: []byte("rtf"), PNG: []byte("png")}
	kind, payload, mime, ok := raw.Primary()
	if !ok || kind != protocol.KindHTML || !bytes.Equal(payload, html) || mime != "text/html;charset=utf-8" {
		t.Fatalf("HTML primary = kind %d payload %q mime %q ok=%v", kind, payload, mime, ok)
	}
	payload[0] = 'x'
	if raw.HTML[0] != '<' {
		t.Fatal("Primary returned an alias of the source payload")
	}

	for _, tc := range []struct {
		raw  RawClip
		kind protocol.ClipKind
		mime string
	}{
		{RawClip{RTF: []byte("rtf"), PNG: []byte("png")}, protocol.KindRTF, "text/rtf"},
		{RawClip{PNG: []byte("png"), Text: "hello"}, protocol.KindImagePNG, "image/png"},
		{RawClip{Text: "hello"}, protocol.KindText, "text/plain"},
	} {
		kind, _, mime, ok := tc.raw.Primary()
		if !ok || kind != tc.kind || mime != tc.mime {
			t.Fatalf("Primary(%+v) = kind %d mime %q ok=%v", tc.raw, kind, mime, ok)
		}
	}
	if _, _, _, ok := (&RawClip{Sensitive: true, Text: "secret"}).Primary(); ok {
		t.Fatal("sensitive clipboard produced a primary payload")
	}
	if _, _, _, ok := (&RawClip{}).Primary(); ok {
		t.Fatal("empty clipboard produced a primary payload")
	}
}

package clipboard

import (
	"bytes"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestBuildCFHTMLAndExtract(t *testing.T) {
	fragments := [][]byte{
		[]byte("hello"),
		{},
		[]byte("<b>你好</b>\r\n<p>world</p>"),
		bytes.Repeat([]byte("x"), 10000),
	}
	for i, fragment := range fragments {
		buf, err := BuildCFHTML(fragment)
		if err != nil {
			t.Fatalf("fragment %d: %v", i, err)
		}
		off, err := parseCFHTMLHeader(buf)
		if err != nil {
			t.Fatalf("fragment %d: parse generated buffer: %v", i, err)
		}
		if !bytes.HasPrefix(buf[off.startHTML:], []byte("<html><body>")) {
			t.Fatalf("fragment %d: StartHTML does not point at <html>", i)
		}
		if !bytes.HasPrefix(buf[off.startFragment:], fragment) {
			t.Fatalf("fragment %d: StartFragment does not point at fragment", i)
		}
		if off.endFragment != off.startFragment+len(fragment) {
			t.Fatalf("fragment %d: EndFragment offset wrong", i)
		}
		if !bytes.HasPrefix(buf[off.endFragment:], []byte("<!--EndFragment-->")) {
			t.Fatalf("fragment %d: EndFragment is not before the end marker", i)
		}
		if off.endHTML != len(buf) {
			t.Fatalf("fragment %d: EndHTML = %d, buffer length = %d", i, off.endHTML, len(buf))
		}
		if off.startFragment < off.startHTML || off.endFragment > off.endHTML {
			t.Fatalf("fragment %d: offsets are not nested", i)
		}
		if off.version != "0.9" {
			t.Fatalf("fragment %d: version = %q", i, off.version)
		}
		got, err := ExtractHTMLFragment(buf)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got, fragment) {
			t.Fatalf("fragment %d: extracted %q, want %q", i, got, fragment)
		}
	}
}

func TestExtractCFHTMLUsesOffsetsNotComments(t *testing.T) {
	// No StartFragment/EndFragment comment markers at all. The offsets point
	// directly into the HTML; a comment-scraping parser would return nothing.
	const body = "<html><body>beforeFRAGMENTafter</body></html>"
	const fragment = "FRAGMENT"
	template := "Version:0.9\r\nStartHTML:%010d\r\nEndHTML:%010d\r\nStartFragment:%010d\r\nEndFragment:%010d\r\nSourceURL:https://example.test/\r\n"
	headerLen := len(fmt.Sprintf(template, 0, 0, 0, 0))
	startHTML := headerLen
	startFragment := startHTML + strings.Index(body, fragment)
	endFragment := startFragment + len(fragment)
	endHTML := startHTML + len(body)
	buf := []byte(fmt.Sprintf(template, startHTML, endHTML, startFragment, endFragment) + body)
	got, err := ExtractHTMLFragment(buf)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != fragment {
		t.Fatalf("fragment = %q, want %q", got, fragment)
	}
}

func TestCFHTMLRejectsBadInput(t *testing.T) {
	good, err := BuildCFHTML([]byte("hello"))
	if err != nil {
		t.Fatal(err)
	}
	off, _ := parseCFHTMLHeader(good)
	mutate := func(old, new string) []byte {
		return bytes.Replace(good, []byte(old), []byte(new), 1)
	}
	cases := []struct {
		name string
		in   []byte
	}{
		{"empty", nil},
		{"no header", []byte("<html><body>hello</body></html>")},
		{"missing version", mutate("Version:0.9\r\n", "")},
		{"missing offset", mutate("StartFragment:", "NoSuchField:")},
		{"bad offset", mutate(fmt.Sprintf("StartHTML:%010d", off.startHTML), "StartHTML:notanumber")},
		{"negative offset", mutate(fmt.Sprintf("StartHTML:%010d", off.startHTML), "StartHTML:-000000001")},
		{"end before start", mutate(fmt.Sprintf("EndHTML:%010d", off.endHTML), fmt.Sprintf("EndHTML:%010d", off.startHTML))},
		{"offset beyond buffer", mutate(fmt.Sprintf("EndHTML:%010d", off.endHTML), fmt.Sprintf("EndHTML:%010d", off.endHTML+1))},
		{"fragment after HTML", mutate(fmt.Sprintf("StartFragment:%010d", off.startFragment), fmt.Sprintf("StartFragment:%010d", off.endHTML+1))},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := ExtractHTMLFragment(tc.in); !errors.Is(err, ErrBadCFHTML) {
				t.Fatalf("ExtractHTMLFragment error = %v, want ErrBadCFHTML", err)
			}
		})
	}
	// A header missing its newline cannot expose the next fields.
	if _, err := ExtractHTMLFragment([]byte("Version:0.9")); !errors.Is(err, ErrBadCFHTML) {
		t.Error("header without newline accepted")
	}
}

func TestNormalizeHTMLAndNormalize(t *testing.T) {
	plain := []byte("<p>Hello</p>\r\n")
	got, err := NormalizeHTML(plain)
	if err != nil || !bytes.Equal(got, plain) {
		t.Fatalf("NormalizeHTML(plain) = %q, %v", got, err)
	}
	plain[0] = 'X'
	if got[0] != '<' {
		t.Fatal("NormalizeHTML returned an alias to its input")
	}
	cf, _ := BuildCFHTML([]byte("<b>fragment</b>"))
	got, err = NormalizeHTML(cf)
	if err != nil || string(got) != "<b>fragment</b>" {
		t.Fatalf("NormalizeHTML(CF_HTML) = %q, %v", got, err)
	}
	if _, err := NormalizeHTML([]byte("Version:0.9\r\nbroken")); !errors.Is(err, ErrBadCFHTML) {
		t.Error("broken CF_HTML with Version prefix accepted as plain HTML")
	}

	text := []byte("  keep spaces\r\nand line endings\n")
	for _, kind := range []uint8{uint8(protocol.KindText), uint8(protocol.KindRTF), uint8(protocol.KindImagePNG), 200} {
		got, err := Normalize(kind, text)
		if err != nil || !bytes.Equal(got, text) {
			t.Fatalf("Normalize(%d) changed bytes: %q, %v", kind, got, err)
		}
	}
	got, err = Normalize(uint8(protocol.KindHTML), cf)
	if err != nil || string(got) != "<b>fragment</b>" {
		t.Fatalf("Normalize(HTML) = %q, %v", got, err)
	}
}

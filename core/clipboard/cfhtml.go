package clipboard

import (
	"bytes"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/liaozzzzzz/necto/core/protocol"
)

// ErrBadCFHTML means a Windows HTML Format buffer has a malformed header or
// offsets that point outside the buffer.
var ErrBadCFHTML = errors.New("clipboard: invalid CF_HTML")

const (
	maxCFHTMLHeaderBytes = 64 << 10
	// cfHTMLMaxOffset is the largest value that fits in ten decimal digits.
	cfHTMLMaxOffset = 9_999_999_999
)

type cfhtmOffsets struct {
	version       string
	startHTML     int
	endHTML       int
	startFragment int
	endFragment   int
}

// parseCFHTMLHeader reads the ASCII header fields and validates the offsets.
// Offsets are byte offsets from the start of the whole buffer (header
// included), as documented in clipboard.md §4.3.
func parseCFHTMLHeader(data []byte) (cfhtmOffsets, error) {
	var out cfhtmOffsets
	if len(data) == 0 {
		return out, fmt.Errorf("%w: empty input", ErrBadCFHTML)
	}
	limit := len(data)
	if limit > maxCFHTMLHeaderBytes {
		limit = maxCFHTMLHeaderBytes
	}
	var (
		seenVersion, seenStartHTML, seenEndHTML bool
		seenStartFragment, seenEndFragment      bool
	)
	pos := 0
	for pos < limit {
		nl := bytes.IndexByte(data[pos:limit], '\n')
		if nl < 0 {
			break
		}
		lineEnd := pos + nl
		line := bytes.TrimSuffix(data[pos:lineEnd], []byte{'\r'})
		colon := bytes.IndexByte(line, ':')
		if colon <= 0 {
			break
		}
		key := string(line[:colon])
		val := strings.TrimSpace(string(line[colon+1:]))
		pos = lineEnd + 1
		switch key {
		case "Version":
			if seenVersion {
				return out, fmt.Errorf("%w: duplicate Version", ErrBadCFHTML)
			}
			out.version = val
			seenVersion = true
		case "StartHTML":
			n, err := parseCFHTMLOffset(val)
			if err != nil {
				return out, err
			}
			out.startHTML, seenStartHTML = n, true
		case "EndHTML":
			n, err := parseCFHTMLOffset(val)
			if err != nil {
				return out, err
			}
			out.endHTML, seenEndHTML = n, true
		case "StartFragment":
			n, err := parseCFHTMLOffset(val)
			if err != nil {
				return out, err
			}
			out.startFragment, seenStartFragment = n, true
		case "EndFragment":
			n, err := parseCFHTMLOffset(val)
			if err != nil {
				return out, err
			}
			out.endFragment, seenEndFragment = n, true
		default:
			// SourceURL and future header fields are ignored.
		}
		if seenVersion && seenStartHTML && seenEndHTML && seenStartFragment && seenEndFragment {
			break
		}
	}
	if !seenVersion || out.version == "" {
		return out, fmt.Errorf("%w: missing Version", ErrBadCFHTML)
	}
	if !seenStartHTML || !seenEndHTML || !seenStartFragment || !seenEndFragment {
		return out, fmt.Errorf("%w: missing offset field", ErrBadCFHTML)
	}
	if out.startHTML > out.endHTML || out.endHTML > len(data) {
		return out, fmt.Errorf("%w: HTML range %d..%d outside %d-byte buffer", ErrBadCFHTML, out.startHTML, out.endHTML, len(data))
	}
	if out.startFragment > out.endFragment ||
		out.startFragment < out.startHTML || out.endFragment > out.endHTML {
		return out, fmt.Errorf("%w: fragment range %d..%d outside HTML range %d..%d",
			ErrBadCFHTML, out.startFragment, out.endFragment, out.startHTML, out.endHTML)
	}
	return out, nil
}

func parseCFHTMLOffset(s string) (int, error) {
	if s == "" {
		return 0, fmt.Errorf("%w: empty offset", ErrBadCFHTML)
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < 0 || n > cfHTMLMaxOffset {
		return 0, fmt.Errorf("%w: bad offset %q", ErrBadCFHTML, s)
	}
	return int(n), nil
}

// ExtractHTMLFragment returns the fragment selected by StartFragment /
// EndFragment. It deliberately follows the offsets rather than scraping
// <!--StartFragment--> comments: some Windows producers omit the comments.
func ExtractHTMLFragment(data []byte) ([]byte, error) {
	off, err := parseCFHTMLHeader(data)
	if err != nil {
		return nil, err
	}
	out := make([]byte, off.endFragment-off.startFragment)
	copy(out, data[off.startFragment:off.endFragment])
	return out, nil
}

const cfHTMLHeaderTemplate = "Version:0.9\r\nStartHTML:%010d\r\nEndHTML:%010d\r\nStartFragment:%010d\r\nEndFragment:%010d\r\n"

const (
	cfHTMLPrefix = "<html><body>\r\n<!--StartFragment-->"
	cfHTMLSuffix = "<!--EndFragment-->\r\n</body></html>"
)

// BuildCFHTML wraps fragment in the minimal HTML envelope used before writing
// Windows "HTML Format" and recomputes all four offsets.
func BuildCFHTML(fragment []byte) ([]byte, error) {
	// The header width is constant because all four offsets are zero-padded to
	// ten decimal digits.
	headerLen := len(fmt.Sprintf(cfHTMLHeaderTemplate, 0, 0, 0, 0))
	startHTML := headerLen
	startFragment := startHTML + len(cfHTMLPrefix)
	endFragment := startFragment + len(fragment)
	endHTML := endFragment + len(cfHTMLSuffix)
	if endHTML > cfHTMLMaxOffset {
		return nil, fmt.Errorf("%w: HTML fragment is too large", ErrBadCFHTML)
	}
	header := fmt.Sprintf(cfHTMLHeaderTemplate, startHTML, endHTML, startFragment, endFragment)
	if len(header) != headerLen {
		return nil, fmt.Errorf("%w: header length changed unexpectedly", ErrBadCFHTML)
	}
	out := make([]byte, 0, endHTML)
	out = append(out, header...)
	out = append(out, cfHTMLPrefix...)
	out = append(out, fragment...)
	out = append(out, cfHTMLSuffix...)
	return out, nil
}

// NormalizeHTML returns the canonical HTML payload: if raw starts with a
// Windows CF_HTML "Version:" header the fragment is extracted, otherwise raw
// is considered already-normalized HTML and returned unchanged.
func NormalizeHTML(raw []byte) ([]byte, error) {
	if bytes.HasPrefix(raw, []byte("Version:")) {
		return ExtractHTMLFragment(raw)
	}
	return append([]byte(nil), raw...), nil
}

// Normalize returns the canonical bytes for a clipboard kind. Text, RTF, PNG
// and binary payloads are copied byte-for-byte; no whitespace or newline
// normalization is applied.
func Normalize(kind uint8, raw []byte) ([]byte, error) {
	if kind == uint8(protocol.KindHTML) {
		return NormalizeHTML(raw)
	}
	return append([]byte(nil), raw...), nil
}

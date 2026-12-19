// Package platform contains the small OS integration surface used by the
// desktop shell. The rest of the Go code depends on these interfaces rather
// than directly importing platform-specific packages.
package platform

import (
	"errors"
	"strings"

	"github.com/liaozzzzzz/necto/core/protocol"
)

// ErrClipboardUnsupported means no clipboard backend is available on this OS.
var ErrClipboardUnsupported = errors.New("platform: clipboard is not supported on this OS")

// RawClip is a minimal, normalized system-clipboard snapshot.
//
// Sensitive is true when the OS clipboard explicitly marks the content as
// excluded from clipboard-history processing. A sensitive snapshot has no
// usable text; callers must drop both the text and any metadata.
type RawClip struct {
	Text string
	HTML []byte
	RTF  []byte
	PNG  []byte
	// Files are absolute local file paths from the OS file-list clipboard
	// formats (macOS file URLs, Windows CF_HDROP, Linux text/uri-list).
	Files     []string
	Sensitive bool
}

// Primary returns the richest supported inline clipboard representation. HTML
// wins over RTF and PNG, with plain text as the final fallback.
func (r *RawClip) Primary() (protocol.ClipKind, []byte, string, bool) {
	if r == nil || r.Sensitive {
		return 0, nil, "", false
	}
	switch {
	case len(r.Files) > 0:
		// Payload is only a stable fingerprint/ordering hint. File-list
		// capture must build a canonical filelist.List from the paths.
		return protocol.KindFileList, []byte(strings.Join(r.Files, "\x00")), "application/x-necto-file-list", true
	case len(r.HTML) > 0:
		return protocol.KindHTML, append([]byte(nil), r.HTML...), "text/html;charset=utf-8", true
	case len(r.RTF) > 0:
		return protocol.KindRTF, append([]byte(nil), r.RTF...), "text/rtf", true
	case len(r.PNG) > 0:
		return protocol.KindImagePNG, append([]byte(nil), r.PNG...), "image/png", true
	case r.Text != "":
		return protocol.KindText, []byte(r.Text), "text/plain", true
	default:
		return 0, nil, "", false
	}
}

// ClipContent is one rich inline payload handed to a platform clipboard
// writer. The caller already verified and normalized the bytes.
type ClipContent struct {
	Kind    protocol.ClipKind
	Payload []byte
	// Files is used when Kind is KindFileList: local paths to expose to the
	// OS pasteboard. Other kinds ignore it.
	Files []string
}

// RichClipboard is optionally implemented by platform backends that can write
// HTML, RTF or PNG, not only plain text.
type RichClipboard interface {
	WriteClip(ClipContent) error
}

// LazyFile is one promised file on the clipboard. The bytes do not exist at
// clipboard-write time; Fetch is called only when the user pastes.
type LazyFile struct {
	Name string
	Size uint64
}

// LazyFileClipboard is implemented by backends that can expose files whose
// bytes are fetched on paste. Fetch(index) blocks until the file is available
// locally and returns its path; it may invoke the network sync engine.
type LazyFileClipboard interface {
	WriteLazyFiles(files []LazyFile, fetch func(index int) (string, error)) error
}

// ClipboardBackend reads and writes the system clipboard. The base interface
// always supports plain text; rich formats are advertised by RichClipboard.
type ClipboardBackend interface {
	// Snapshot returns nil, nil when the clipboard has no text. A missing
	// clipboard or a transient OpenClipboard failure is not an error.
	Snapshot() (*RawClip, error)
	WriteText(text string) error
}

// ClipboardRevisioner is implemented by backends that expose a cheap monotonic
// change counter (for example GetClipboardSequenceNumber on Windows). It lets
// the watcher distinguish "the user copied the same text again" from "nothing
// changed", without reading the payload first.
type ClipboardRevisioner interface {
	Revision() uint64
}

// ClipboardNotifier is optionally implemented by backends that can push an
// event when the system clipboard changes (for example Windows
// WM_CLIPBOARDUPDATE via AddClipboardFormatListener). The returned channel is
// closed when the watcher stops.
type ClipboardNotifier interface {
	SubscribeChanges() (<-chan struct{}, func())
}

// Clipboard returns the OS clipboard implementation for this build.
func Clipboard() ClipboardBackend {
	return newClipboardBackend()
}

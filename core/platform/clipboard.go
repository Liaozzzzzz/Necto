// Package platform contains the small OS integration surface used by the
// desktop shell. The rest of the Go code depends on these interfaces rather
// than directly importing platform-specific packages.
package platform

import "errors"

// ErrClipboardUnsupported means no clipboard backend is available on this OS.
var ErrClipboardUnsupported = errors.New("platform: clipboard is not supported on this OS")

// RawClip is a minimal, normalized system-clipboard snapshot.
//
// Sensitive is true when the OS clipboard explicitly marks the content as
// excluded from clipboard-history processing. A sensitive snapshot has no
// usable text; callers must drop both the text and any metadata.
type RawClip struct {
	Text      string
	Sensitive bool
}

// ClipboardBackend reads and writes the system clipboard. Implementations are
// intentionally text-only for the first desktop milestone.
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

// Clipboard returns the OS clipboard implementation for this build.
func Clipboard() ClipboardBackend {
	return newClipboardBackend()
}

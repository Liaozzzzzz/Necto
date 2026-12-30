package main

import (
	"regexp"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

var htmlTagPattern = regexp.MustCompile(`<[^>]*>`)

// detectClipboardSensitiveFlags applies the captured-content heuristics to
// text-based clipboard formats. Files and images are out of scope for the
// heuristic layer; the OS-level sensitive marker is handled before reading
// (I1 — watcher.go already returned "sensitive" for that content).
//
// Input-selection caveats pinned by design §4.3:
//
//   - HTML without a plain-text form is stripped of tags first, mirroring
//     apps/mobile/src/services/clipboard-choice.ts.
//   - RTF with no plain text is scanned as raw RTF source, control words and
//     \'hh escapes included, on both ends. The design records this as a
//     documented exception, so changing it is an I6 break and needs new
//     shared vectors.
//   - There is no detection-input cap here yet: the capture limit is
//     clipboard.max_capture_bytes (64 MiB default), so this scan can be
//     handed a very large buffer. Design §8.2 introduces a scan budget, and
//     I9 requires the scan to stop running inside the clipMu critical
//     section (see watcher.go).
//
// It must not log or return the detected text (I4).
func detectClipboardSensitiveFlags(kind protocol.ClipKind, payload []byte, plainText string) localstore.ContentFlags {
	if kind != protocol.KindText && kind != protocol.KindHTML && kind != protocol.KindRTF {
		return localstore.ContentFlags{}
	}
	detect := payload
	if kind != protocol.KindText && plainText != "" {
		detect = []byte(plainText)
	} else if kind == protocol.KindHTML {
		// The mobile clipboard detector strips markup when there is no plain
		// text representation; keep the same pre-processing for both ends.
		detect = []byte(htmlTagPattern.ReplaceAllString(string(payload), " "))
	}
	if sensitive, rule := clipboard.DetectSensitive(detect); sensitive {
		return localstore.ContentFlags{Sensitive: true, SensitiveRule: rule}
	}
	return localstore.ContentFlags{}
}

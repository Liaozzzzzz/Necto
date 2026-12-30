package foldersync

import (
	"fmt"
	"path"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/liaozzzzzz/necto/core/manifest"
)

// SanitizeDeviceName makes a peer display name safe as one filename fragment.
func SanitizeDeviceName(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		name = "unknown-device"
	}
	var b strings.Builder
	for _, r := range name {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' || r == '.':
			b.WriteRune(r)
		default:
			b.WriteRune('_')
		}
		if utf8.RuneCountInString(b.String()) >= 32 {
			break
		}
	}
	out := strings.Trim(b.String(), ". ")
	if out == "" {
		out = "unknown-device"
	}
	return out
}

// FormatDate is the UTC date form used in conflict-copy names.
func FormatDate(atMs int64) string {
	return time.UnixMilli(atMs).UTC().Format("2006-01-02")
}

// ConflictName returns the sibling name for a conflicted copy,
// "name (conflicted copy from device 2026-12-18).ext". n > 0 appends a
// numeric suffix to avoid colliding with an earlier conflict copy.
func ConflictName(relPath, deviceName string, atMs int64, n int) (string, error) {
	if err := manifest.ValidateRelPath(relPath); err != nil {
		return "", err
	}
	dir, base := path.Split(relPath)
	ext := ""
	stem := base
	if dot := strings.LastIndexByte(base, '.'); dot > 0 {
		stem, ext = base[:dot], base[dot:]
	}
	label := fmt.Sprintf(" (%s from %s %s", "conflicted copy", SanitizeDeviceName(deviceName), FormatDate(atMs))
	if n > 0 {
		label += fmt.Sprintf(" %d", n+1)
	}
	label += ")"
	candidate := dir + stem + label + ext
	if err := manifest.ValidateRelPath(candidate); err != nil {
		return "", err
	}
	return candidate, nil
}

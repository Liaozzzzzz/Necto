package protocol

import (
	"net/url"
	"regexp"
	"strings"
)

// ContentType is the user-facing content category used by per-device sync
// permissions. It is deliberately separate from ClipKind: a link and a colour
// are carried as text on the wire, and HTML and RTF are distinct categories.
type ContentType uint8

const (
	ContentTypeText ContentType = iota
	ContentTypeLink
	ContentTypeHTML
	ContentTypeRichText
	ContentTypeImage
	ContentTypeFile
	ContentTypeColor
)

const ContentTypeCount = 7

// ContentMask is the seven-bit per-device permission bit set. Bit ContentType
// allows that category.
type ContentMask uint8

const ContentMaskAll ContentMask = (1 << ContentTypeCount) - 1

func (m ContentMask) Allows(t ContentType) bool {
	return t < ContentTypeCount && m&(1<<t) != 0
}

func (m ContentMask) With(t ContentType) ContentMask {
	if t >= ContentTypeCount {
		return m
	}
	return m | (1 << t)
}

func (m ContentMask) Without(t ContentType) ContentMask {
	if t >= ContentTypeCount {
		return m
	}
	return m &^ (1 << t)
}

// String returns the stable token used in structured rejection reasons.
func (t ContentType) String() string {
	switch t {
	case ContentTypeText:
		return "text"
	case ContentTypeLink:
		return "link"
	case ContentTypeHTML:
		return "html"
	case ContentTypeRichText:
		return "rich_text"
	case ContentTypeImage:
		return "image"
	case ContentTypeFile:
		return "file"
	case ContentTypeColor:
		return "color"
	default:
		return "unknown"
	}
}

// ParseContentType is the inverse of String.
func ParseContentType(value string) (ContentType, bool) {
	for t := ContentType(0); t < ContentTypeCount; t++ {
		if t.String() == value {
			return t, true
		}
	}
	return 0, false
}

var colorPattern = regexp.MustCompile(`^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$|^(?:rgb|rgba|hsl|hsla)\([^)]*\)$`)

// ClassifyText recognises the two text-backed semantic content categories.
// Classification only affects permissions and display; the wire payload stays
// exact text and is never rewritten.
func ClassifyText(text string) ContentType {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return ContentTypeText
	}
	if colorPattern.MatchString(trimmed) {
		return ContentTypeColor
	}
	if strings.ContainsAny(trimmed, " \t\r\n") {
		return ContentTypeText
	}
	if u, err := url.Parse(trimmed); err == nil && u.Host != "" {
		switch strings.ToLower(u.Scheme) {
		case "http", "https", "ftp":
			return ContentTypeLink
		}
	}
	return ContentTypeText
}

// ContentTypeForClip maps a validated clipboard kind and its payload to the
// permission category. The mapping is intentionally presentation-independent.
func ContentTypeForClip(kind ClipKind, payload []byte) ContentType {
	switch kind {
	case KindHTML:
		return ContentTypeHTML
	case KindRTF:
		return ContentTypeRichText
	case KindImagePNG:
		return ContentTypeImage
	case KindFileList:
		return ContentTypeFile
	case KindText:
		return ClassifyText(string(payload))
	default:
		return ContentTypeFile
	}
}

// Structured rejection reason codes. Human-facing text is localized by the
// UI; senders must never depend on a free-form prose reason.
const (
	RejectReasonReceiveDisabled = "receive_disabled"
	RejectReasonCatchUpDisabled = "catch_up_disabled"
	RejectReasonSendDisabled    = "send_disabled"
	RejectReasonRecipientGone   = "recipient_removed"
)

// ReceiveDisabledReason returns the stable receive-permission rejection token.
func ReceiveDisabledReason(t ContentType) string {
	return RejectReasonReceiveDisabled + ":" + t.String()
}

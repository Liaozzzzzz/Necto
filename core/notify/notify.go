// Package notify defines the P1 notification-mirror payloads carried inside
// signed envelopes (docs/protocol.md §7.12).
//
// A phone posts one NotifyPut per notification; a receiving device may send a
// NotifyReply addressed back to the origin. Anything private (notification
// text, app name) stays inside the already encrypted Envelope body.
package notify

import (
	"errors"
	"fmt"
	"unicode/utf8"

	"github.com/liaozzzzzz/necto/core/codec"
)

var ErrBadMessage = errors.New("notify: bad message")

const (
	IDSize            = 16
	MaxAppNameBytes   = 200
	MaxPackageBytes   = 256
	MaxTitleBytes     = 512
	MaxTextBytes      = 4096
	MaxReplyTextBytes = 2048
)

// Notification is the NotifyPut body. Title/Text are optional because Android
// apps do not always publish both; AppName is always present.
type Notification struct {
	ID         []byte
	AppName    string
	Package    string
	Title      *string
	Text       *string
	PostedAtMs int64
	Replyable  bool
}

func utf8Within(s string, max int) bool {
	return utf8.ValidString(s) && len(s) <= max
}

// Validate checks field bounds and UTF-8 validity.
func (n Notification) Validate() error {
	if len(n.ID) != IDSize {
		return fmt.Errorf("%w: notification_id is %d bytes, want %d", ErrBadMessage, len(n.ID), IDSize)
	}
	if n.AppName == "" || !utf8Within(n.AppName, MaxAppNameBytes) {
		return fmt.Errorf("%w: app_name must be valid UTF-8 and 1..%d bytes", ErrBadMessage, MaxAppNameBytes)
	}
	if !utf8Within(n.Package, MaxPackageBytes) {
		return fmt.Errorf("%w: package exceeds %d bytes", ErrBadMessage, MaxPackageBytes)
	}
	if n.Title != nil && !utf8Within(*n.Title, MaxTitleBytes) {
		return fmt.Errorf("%w: title exceeds %d bytes", ErrBadMessage, MaxTitleBytes)
	}
	if n.Text != nil && !utf8Within(*n.Text, MaxTextBytes) {
		return fmt.Errorf("%w: text exceeds %d bytes", ErrBadMessage, MaxTextBytes)
	}
	if (n.Title == nil || *n.Title == "") && (n.Text == nil || *n.Text == "") {
		return fmt.Errorf("%w: title and text are both empty", ErrBadMessage)
	}
	if n.PostedAtMs < 0 {
		return fmt.Errorf("%w: posted_at_ms must not be negative", ErrBadMessage)
	}
	return nil
}

func optionalText(s *string) any {
	if s == nil {
		return nil
	}
	return *s
}

// Encode returns the canonical CBOR of a NotifyPut body.
func (n Notification) Encode() ([]byte, error) {
	if err := n.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{
		1: n.ID,
		2: n.AppName,
		3: n.Package,
		4: optionalText(n.Title),
		5: optionalText(n.Text),
		6: n.PostedAtMs,
		7: n.Replyable,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	return b, nil
}

// DecodeNotification parses a canonical NotifyPut body.
func DecodeNotification(data []byte) (Notification, error) {
	var n Notification
	v, err := codec.Decode(data)
	if err != nil {
		return n, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return n, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if n.ID, err = codec.GetBytes(m, 1); err != nil {
		return n, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if n.AppName, err = codec.GetText(m, 2); err != nil {
		return n, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if n.Package, err = codec.GetText(m, 3); err != nil {
		return n, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if n.Title, err = codec.GetOptionalText(m, 4); err != nil {
		return n, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if n.Text, err = codec.GetOptionalText(m, 5); err != nil {
		return n, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if n.PostedAtMs, err = codec.GetInt(m, 6); err != nil {
		return n, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if n.Replyable, err = codec.GetBool(m, 7); err != nil {
		return n, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if err := n.Validate(); err != nil {
		return Notification{}, err
	}
	return n, nil
}

// Reply is the NotifyReply body. It is addressed to the notification origin.
type Reply struct {
	NotificationID []byte
	Text           string
	SentAtMs       int64
}

func (r Reply) Validate() error {
	if len(r.NotificationID) != IDSize {
		return fmt.Errorf("%w: notification_id is %d bytes, want %d", ErrBadMessage, len(r.NotificationID), IDSize)
	}
	if r.Text == "" || !utf8Within(r.Text, MaxReplyTextBytes) {
		return fmt.Errorf("%w: reply text must be valid UTF-8 and 1..%d bytes", ErrBadMessage, MaxReplyTextBytes)
	}
	if r.SentAtMs < 0 {
		return fmt.Errorf("%w: sent_at_ms must not be negative", ErrBadMessage)
	}
	return nil
}

// Encode returns the canonical CBOR of a NotifyReply body.
func (r Reply) Encode() ([]byte, error) {
	if err := r.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{
		1: r.NotificationID,
		2: r.Text,
		3: r.SentAtMs,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	return b, nil
}

// DecodeReply parses a canonical NotifyReply body.
func DecodeReply(data []byte) (Reply, error) {
	var r Reply
	v, err := codec.Decode(data)
	if err != nil {
		return r, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return r, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if r.NotificationID, err = codec.GetBytes(m, 1); err != nil {
		return r, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if r.Text, err = codec.GetText(m, 2); err != nil {
		return r, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if r.SentAtMs, err = codec.GetInt(m, 3); err != nil {
		return r, fmt.Errorf("%w: %v", ErrBadMessage, err)
	}
	if err := r.Validate(); err != nil {
		return Reply{}, err
	}
	return r, nil
}

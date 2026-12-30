package notify

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func TestNotificationRoundTripWithOptionalFields(t *testing.T) {
	text := "hello"
	id := bytes.Repeat([]byte{0x11}, IDSize)
	for _, n := range []Notification{
		{ID: id, AppName: "Notes", Package: "com.example.notes", Text: &text, PostedAtMs: 1, Replyable: false},
		{ID: id, AppName: "Messages", Package: "com.example.messages", Text: &text, PostedAtMs: 2, Replyable: true},
	} {
		data, err := n.Encode()
		if err != nil {
			t.Fatal(err)
		}
		got, err := DecodeNotification(data)
		if err != nil || !bytes.Equal(got.ID, n.ID) || got.AppName != n.AppName || got.Replyable != n.Replyable {
			t.Fatalf("decode = %+v, %v", got, err)
		}
	}
}

func TestNotificationValidation(t *testing.T) {
	id := bytes.Repeat([]byte{0x22}, IDSize)
	ok := Notification{ID: id, AppName: "Notes", Package: "x", Text: strPtr("hi"), PostedAtMs: 1}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	cases := map[string]Notification{
		"short id":       {ID: id[:15], AppName: "Notes", Text: strPtr("hi")},
		"empty app":      {ID: id, Text: strPtr("hi")},
		"empty content":  {ID: id, AppName: "Notes"},
		"negative time":  {ID: id, AppName: "Notes", Text: strPtr("hi"), PostedAtMs: -1},
		"oversized text": {ID: id, AppName: "Notes", Text: strPtr(strings.Repeat("x", MaxTextBytes+1))},
	}
	for name, n := range cases {
		if err := n.Validate(); !errors.Is(err, ErrBadMessage) {
			t.Errorf("%s: Validate = %v, want ErrBadMessage", name, err)
		}
	}
	if err := (Reply{NotificationID: id[:15], Text: "ok", SentAtMs: 1}).Validate(); !errors.Is(err, ErrBadMessage) {
		t.Errorf("reply short id: %v", err)
	}
	if err := (Reply{NotificationID: id, Text: "", SentAtMs: 1}).Validate(); !errors.Is(err, ErrBadMessage) {
		t.Errorf("reply empty text: %v", err)
	}
}

func strPtr(s string) *string { return &s }

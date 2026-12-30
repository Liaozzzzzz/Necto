package vectors_test

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"

	"github.com/liaozzzzzz/necto/core/notify"
)

func TestNotifyVector(t *testing.T) {
	raw, err := os.ReadFile("notify-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		NotificationIDHex string `json:"notification_id_hex"`
		Put               struct {
			AppName    string `json:"app_name"`
			Package    string `json:"package"`
			Title      string `json:"title"`
			Text       string `json:"text"`
			PostedAtMs int64  `json:"posted_at_ms"`
			Replyable  bool   `json:"replyable"`
			CBORHex    string `json:"cbor_hex"`
		} `json:"put"`
		Reply struct {
			Text     string `json:"text"`
			SentAtMs int64  `json:"sent_at_ms"`
			CBORHex  string `json:"cbor_hex"`
		} `json:"reply"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	id := mustHex(t, v.NotificationIDHex)
	title, text := v.Put.Title, v.Put.Text
	n := notify.Notification{
		ID: id, AppName: v.Put.AppName, Package: v.Put.Package, Title: &title, Text: &text,
		PostedAtMs: v.Put.PostedAtMs, Replyable: v.Put.Replyable,
	}
	encoded, err := n.Encode()
	if err != nil {
		t.Fatalf("Notification.Encode: %v", err)
	}
	if got := hex.EncodeToString(encoded); got != v.Put.CBORHex {
		t.Fatalf("NotifyPut CBOR = %s\nwant %s", got, v.Put.CBORHex)
	}
	if decoded, err := notify.DecodeNotification(encoded); err != nil || !bytes.Equal(decoded.ID, id) ||
		decoded.AppName != n.AppName || decoded.Text == nil || *decoded.Text != text || !decoded.Replyable {
		t.Fatalf("DecodeNotification = %+v, %v", decoded, err)
	}
	r := notify.Reply{NotificationID: id, Text: v.Reply.Text, SentAtMs: v.Reply.SentAtMs}
	reply, err := r.Encode()
	if err != nil {
		t.Fatalf("Reply.Encode: %v", err)
	}
	if got := hex.EncodeToString(reply); got != v.Reply.CBORHex {
		t.Fatalf("NotifyReply CBOR = %s\nwant %s", got, v.Reply.CBORHex)
	}
	if decoded, err := notify.DecodeReply(reply); err != nil || decoded.Text != r.Text || decoded.SentAtMs != r.SentAtMs {
		t.Fatalf("DecodeReply = %+v, %v", decoded, err)
	}
}

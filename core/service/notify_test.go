package service

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/notify"
)

func TestNotificationMirrorRoundTrip(t *testing.T) {
	h := newTestHub(t)
	phoneID, laptopID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, phoneID, "Phone")
	addHubMember(t, h, laptopID, "Laptop")
	key := bytes.Repeat([]byte{0x6b}, 32)

	notifications := make(chan IncomingNotification, 4)
	replies := make(chan IncomingNotificationReply, 4)
	phone := newDevice(t, h, phoneID, []*identity.Identity{laptopID}, key, func(o *Options) {
		o.OnNotificationReply = func(r IncomingNotificationReply) { replies <- r }
	})
	laptop := newDevice(t, h, laptopID, []*identity.Identity{phoneID}, key, func(o *Options) {
		o.OnNotification = func(n IncomingNotification) { notifications <- n }
	})
	stopPhone := startService(t, phone.svc)
	defer stopPhone()
	stopLaptop := startService(t, laptop.svc)
	defer stopLaptop()
	waitConnected(t, phone.svc)
	waitConnected(t, laptop.svc)

	title, text := "Alice", "Are you there?"
	put := notify.Notification{
		ID: bytes.Repeat([]byte{0x42}, notify.IDSize), AppName: "Messages",
		Package: "com.example.messages", Title: &title, Text: &text,
		PostedAtMs: 1_766_000_000_000, Replyable: true,
	}
	if err := phone.svc.SendNotification(context.Background(), put); err != nil {
		t.Fatalf("SendNotification: %v", err)
	}
	var got IncomingNotification
	select {
	case got = <-notifications:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for the mirrored notification")
	}
	if !bytes.Equal(got.Origin, phoneID.DeviceID) || got.Notification.AppName != "Messages" ||
		got.Notification.Text == nil || *got.Notification.Text != text || !got.Notification.Replyable {
		t.Fatalf("notification = %+v origin=%x", got.Notification, got.Origin)
	}

	if err := laptop.svc.SendNotificationReply(context.Background(), got.Notification.ID, got.Origin, "On my way"); err != nil {
		t.Fatalf("SendNotificationReply: %v", err)
	}
	select {
	case reply := <-replies:
		if !bytes.Equal(reply.Origin, laptopID.DeviceID) || reply.Reply.Text != "On my way" ||
			!bytes.Equal(reply.Reply.NotificationID, put.ID) {
			t.Fatalf("reply = %+v origin=%x", reply.Reply, reply.Origin)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for the notification reply")
	}
}

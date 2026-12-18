package store

import (
	"context"
	"errors"
	"testing"
)

func TestQueueDetailTracksPerRecipientProgressAndLog(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	knot := memberID(0x01)
	sender := testMember(0x10, knot, "Alice")
	mac := testMember(0x20, knot, "Bob Mac")
	phone := testMember(0x30, knot, "Carol Phone")
	for _, m := range []Member{sender, mac, phone} {
		if err := st.CreateMember(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	now := int64(10_000)
	env := testEnvelope(sender.DeviceID, knot, memberID(0x77), nil, 100, 500)
	res, err := st.EnqueueEnvelope(ctx, env, now, 0)
	if err != nil {
		t.Fatal(err)
	}

	detail, err := st.GetQueueDetail(ctx, res.EnvelopeID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Envelope.EnvelopeID != res.EnvelopeID || detail.Envelope.RecipientCount != 2 ||
		detail.Envelope.Queued != 2 || detail.Envelope.SenderName != "Alice" {
		t.Fatalf("detail envelope = %+v", detail.Envelope)
	}
	if len(detail.Recipients) != 2 {
		t.Fatalf("recipients = %+v", detail.Recipients)
	}
	for _, recipient := range detail.Recipients {
		if recipient.State != 0 || recipient.DeliveredAtMs != nil || recipient.AckedAtMs != nil {
			t.Fatalf("initial recipient = %+v", recipient)
		}
	}
	if detail.Recipients[0].Name != "Bob Mac" || detail.Recipients[1].Name != "Carol Phone" {
		t.Fatalf("recipient order/names = %+v", detail.Recipients)
	}
	if len(detail.Events) != 1 || detail.Events[0].Kind != "queued" ||
		detail.Events[0].AtMs != now || detail.Events[0].DeviceID != "" {
		t.Fatalf("initial events = %+v", detail.Events)
	}

	if _, err := st.AckDelivered(ctx, mac.DeviceID, [][]byte{env.MsgID}, now+100); err != nil {
		t.Fatal(err)
	}
	detail, err = st.GetQueueDetail(ctx, res.EnvelopeID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Envelope.Delivered != 1 || detail.Envelope.Queued != 1 {
		t.Fatalf("envelope delivery counts = %+v", detail.Envelope)
	}
	if detail.Recipients[0].State != 1 || detail.Recipients[0].DeliveredAtMs == nil ||
		*detail.Recipients[0].DeliveredAtMs != now+100 || detail.Recipients[0].AckedAtMs != nil {
		t.Fatalf("delivered recipient = %+v", detail.Recipients[0])
	}
	if detail.Recipients[1].State != 0 {
		t.Fatalf("unrelated recipient changed = %+v", detail.Recipients[1])
	}
	var deliveredEvent *QueueEvent
	for i := range detail.Events {
		if detail.Events[i].Kind == "delivered" {
			deliveredEvent = &detail.Events[i]
		}
	}
	if deliveredEvent == nil || deliveredEvent.AtMs != now+100 ||
		deliveredEvent.DeviceID != detail.Recipients[0].DeviceID ||
		deliveredEvent.DeviceName != "Bob Mac" {
		t.Fatalf("delivered event = %+v; all = %+v", deliveredEvent, detail.Events)
	}

	if expired, err := st.ExpireEnvelopes(ctx, now+500); err != nil || expired != 1 {
		t.Fatalf("ExpireEnvelopes = %d, %v", expired, err)
	}
	detail, err = st.GetQueueDetail(ctx, res.EnvelopeID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Envelope.State != 1 || detail.Envelope.Queued != 0 ||
		detail.Envelope.Delivered != 1 || detail.Envelope.RecipientCount != 2 {
		t.Fatalf("expired envelope = %+v", detail.Envelope)
	}
	if detail.Recipients[0].State != 1 || detail.Recipients[1].State != 4 {
		t.Fatalf("expired recipients = %+v", detail.Recipients)
	}
	var recipientExpired, envelopeExpired, sawDelivered bool
	for _, event := range detail.Events {
		switch {
		case event.Kind == "delivered":
			sawDelivered = true
		case event.Kind == "expired" && event.DeviceID == detail.Recipients[1].DeviceID:
			recipientExpired = true
		case event.Kind == "expired" && event.DeviceID == "":
			envelopeExpired = true
		}
	}
	if !sawDelivered || !recipientExpired || !envelopeExpired {
		t.Fatalf("expired events = %+v", detail.Events)
	}

	if _, err := st.GetQueueDetail(ctx, 999_999); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing queue detail error = %v", err)
	}
}

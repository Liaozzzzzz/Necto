package store

import (
	"context"
	"encoding/hex"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestQueueDetailTracksPerRecipientProgressAndLog(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	group := memberID(0x01)
	sender := testMember(0x10, group, "Alice")
	mac := testMember(0x20, group, "Bob Mac")
	phone := testMember(0x30, group, "Carol Phone")
	for _, m := range []Member{sender, mac, phone} {
		if err := st.CreateMember(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	now := int64(10_000)
	env := testEnvelope(sender.DeviceID, group, memberID(0x77), nil, 100, 500)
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
		if len(recipient.Steps) != 1 {
			t.Fatalf("initial recipient steps = %+v", recipient)
		}
		step := recipient.Steps[0]
		if step.State != 0 || step.DeliveredAtMs != nil || step.AckedAtMs != nil ||
			step.MessageType != int(env.BodyType) || step.SentAtMs != env.SentAtMs {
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
	if detail.Recipients[0].Steps[0].State != 1 || detail.Recipients[0].Steps[0].DeliveredAtMs == nil ||
		*detail.Recipients[0].Steps[0].DeliveredAtMs != now+100 || detail.Recipients[0].Steps[0].AckedAtMs != nil {
		t.Fatalf("delivered recipient = %+v", detail.Recipients[0])
	}
	if detail.Recipients[1].Steps[0].State != 0 {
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
	if detail.Recipients[0].Steps[0].State != 1 || detail.Recipients[1].Steps[0].State != 4 {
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

func TestQueueThreadGroupsFileEnvelopesIntoOneRow(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	group := memberID(0x01)
	sender := testMember(0x10, group, "Alice")
	mac := testMember(0x20, group, "Bob Mac")
	phone := testMember(0x30, group, "Carol Phone")
	for _, m := range []Member{sender, mac, phone} {
		if err := st.CreateMember(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	now := int64(20_000)
	threadID := memberID(0x55)
	offer := testEnvelope(sender.DeviceID, group, memberID(0x81), nil, 100, 0)
	offer.BodyType = protocol.MsgFileOffer
	offer.ThreadID = threadID
	offerRes, err := st.EnqueueEnvelope(ctx, offer, now, 0)
	if err != nil {
		t.Fatal(err)
	}
	accept := testEnvelope(mac.DeviceID, group, memberID(0x82), [][]byte{sender.DeviceID}, now+200, 0)
	accept.BodyType = protocol.MsgFileAccept
	accept.ThreadID = threadID
	acceptRes, err := st.EnqueueEnvelope(ctx, accept, now, 0)
	if err != nil {
		t.Fatal(err)
	}
	done := testEnvelope(mac.DeviceID, group, memberID(0x83), [][]byte{sender.DeviceID}, now+300, 0)
	done.BodyType = protocol.MsgFileDone
	done.ThreadID = threadID
	doneRes, err := st.EnqueueEnvelope(ctx, done, now, 0)
	if err != nil {
		t.Fatal(err)
	}

	page, err := st.ListQueue(ctx, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("file thread should be one queue row, got %+v", page.Items)
	}
	item := page.Items[0]
	if item.EnvelopeID != offerRes.EnvelopeID || item.EnvelopeCount != 3 ||
		item.ThreadID != hex.EncodeToString(threadID) || item.BodyType != int(protocol.MsgFileOffer) ||
		item.RecipientCount != 2 {
		t.Fatalf("grouped queue item = %+v", item)
	}

	if _, err := st.AckDelivered(ctx, sender.DeviceID, [][]byte{accept.MsgID}, now+250); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AckDelivered(ctx, sender.DeviceID, [][]byte{done.MsgID}, now+350); err != nil {
		t.Fatal(err)
	}
	detail, err := st.GetQueueDetail(ctx, offerRes.EnvelopeID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Envelope.EnvelopeCount != 3 || len(detail.Recipients) != 2 ||
		detail.Recipients[0].Name != "Bob Mac" || detail.Recipients[1].Name != "Carol Phone" {
		t.Fatalf("file detail envelope/recipients = %+v %+v", detail.Envelope, detail.Recipients)
	}
	bob := detail.Recipients[0]
	if len(bob.Steps) != 3 {
		t.Fatalf("bob steps = %+v", bob.Steps)
	}
	wantTypes := []int{int(protocol.MsgFileOffer), int(protocol.MsgFileAccept), int(protocol.MsgFileDone)}
	for i, step := range bob.Steps {
		if step.MessageType != wantTypes[i] {
			t.Fatalf("bob step %d message type = %d, want %d", i, step.MessageType, wantTypes[i])
		}
	}
	if bob.Steps[0].State != 0 || bob.Steps[1].State != 1 || bob.Steps[2].State != 1 {
		t.Fatalf("bob step states = %+v", bob.Steps)
	}
	if len(detail.Recipients[1].Steps) != 1 ||
		detail.Recipients[1].Steps[0].MessageType != int(protocol.MsgFileOffer) {
		t.Fatalf("carol steps = %+v", detail.Recipients[1].Steps)
	}
	wantEventKinds := []string{"queued", "accepted", "completed"}
	wantEventTypes := []int{
		int(protocol.MsgFileOffer), int(protocol.MsgFileAccept), int(protocol.MsgFileDone),
	}
	if len(detail.Events) != len(wantEventKinds) {
		t.Fatalf("file event log should have one logical entry per step, got %+v", detail.Events)
	}
	for i, event := range detail.Events {
		if event.Kind != wantEventKinds[i] || event.MessageType != wantEventTypes[i] || event.AtMs == 0 {
			t.Fatalf("file event %d = %+v, want kind=%s type=%d", i, event, wantEventKinds[i], wantEventTypes[i])
		}
		if event.DeviceID == hex.EncodeToString(sender.DeviceID) {
			t.Fatalf("sender must not appear as a recipient delivery event: %+v", event)
		}
		if i > 0 && (event.DeviceID != bob.DeviceID || event.DeviceName != "Bob Mac") {
			t.Fatalf("operation event should be attributed to receiver Bob: %+v", event)
		}
	}

	viaAccept, err := st.GetQueueDetail(ctx, acceptRes.EnvelopeID)
	if err != nil {
		t.Fatal(err)
	}
	if viaAccept.Envelope.EnvelopeID != offerRes.EnvelopeID || len(viaAccept.Recipients) != 2 {
		t.Fatalf("detail via child envelope = %+v", viaAccept.Envelope)
	}
	for _, event := range detail.Events {
		if event.MessageType == 0 {
			t.Fatalf("event is missing its message type: %+v", event)
		}
	}
	_ = doneRes
}

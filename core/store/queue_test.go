package store

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func memberID(v byte) []byte {
	b := make([]byte, 16)
	b[0], b[15] = v, 0xaa
	return b
}

func memberKey(v byte) []byte {
	b := make([]byte, 32)
	for i := range b {
		b[i] = v + byte(i)
	}
	return b
}

func testMember(id byte, group []byte, name string) Member {
	return Member{
		DeviceID: memberID(id), GroupID: append([]byte(nil), group...), Name: name,
		Platform: 2, IDPub: memberKey(id), XPub: memberKey(id + 100),
		Capabilities: 7, JoinedAtMs: 1000,
	}
}

func testEnvelope(sender, group, msg []byte, recipients [][]byte, sentAtMs int64, ttl uint64) envelope.Envelope {
	if len(msg) == 0 {
		msg = memberID(0x90)
	}
	return envelope.Envelope{
		Header: envelope.Header{
			Version: envelope.Version, GroupID: group, Epoch: 1, Sender: sender,
			MsgID: msg, SentAtMs: sentAtMs, TTLMs: ttl, Recipients: recipients,
			BodyType: protocol.MsgClipPut,
		},
		Nonce: make([]byte, 24),
		Body:  bytes.Repeat([]byte{0x42}, 24),
	}
}

func TestMemberLifecycleAndLookup(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	group := memberID(0x01)
	otherGroup := memberID(0x02)
	a := testMember(0x10, group, "Laptop")
	b := testMember(0x20, group, "Phone")
	c := testMember(0x30, otherGroup, "Other")
	for _, m := range []Member{a, b, c} {
		if err := st.CreateMember(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.CreateMember(ctx, a); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("duplicate member error = %v", err)
	}
	got, err := st.GetMember(ctx, a.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Name != "Laptop" || got.Platform != 2 || !bytes.Equal(got.IDPub, a.IDPub) || !got.Active() {
		t.Fatalf("GetMember = %+v", got)
	}
	active, err := st.ListMembers(ctx, false)
	if err != nil || len(active) != 3 {
		t.Fatalf("ListMembers(false) = %d, %v", len(active), err)
	}
	if err := st.TouchMember(ctx, b.DeviceID, 2345); err != nil {
		t.Fatal(err)
	}
	got, _ = st.GetMember(ctx, b.DeviceID)
	if got.LastSeenMs == nil || *got.LastSeenMs != 2345 {
		t.Fatalf("LastSeenMs = %v, want 2345", got.LastSeenMs)
	}
	key, err := st.LookupActiveMemberKey(ctx, a.DeviceID)
	if err != nil || !bytes.Equal(key, a.IDPub) {
		t.Fatalf("LookupActiveMemberKey = %x, %v", key, err)
	}
	if err := st.RevokeMember(ctx, b.DeviceID, 3000, a.DeviceID); err != nil {
		t.Fatal(err)
	}
	// Revocation is idempotent and keeps the first timestamp/actor.
	if err := st.RevokeMember(ctx, b.DeviceID, 4000, c.DeviceID); err != nil {
		t.Fatal(err)
	}
	got, _ = st.GetMember(ctx, b.DeviceID)
	if got.Active() || got.RevokedAtMs == nil || *got.RevokedAtMs != 3000 ||
		!bytes.Equal(got.RevokedBy, a.DeviceID) {
		t.Fatalf("revoked member = %+v", got)
	}
	active, _ = st.ListMembers(ctx, false)
	if len(active) != 2 {
		t.Fatalf("active members after revoke = %d, want 2", len(active))
	}
	all, _ := st.ListMembers(ctx, true)
	if len(all) != 3 {
		t.Fatalf("all members after revoke = %d, want 3", len(all))
	}
	if _, err := st.LookupActiveMemberKey(ctx, b.DeviceID); !errors.Is(err, ErrMemberRevoked) {
		t.Fatalf("revoked lookup error = %v", err)
	}
	if err := st.TouchMember(ctx, b.DeviceID, 5000); !errors.Is(err, ErrMemberRevoked) {
		t.Fatalf("revoked TouchMember error = %v", err)
	}
	if err := st.RevokeMember(ctx, memberID(0x99), 5000, a.DeviceID); !errors.Is(err, ErrNotMember) {
		t.Fatalf("unknown revoke error = %v", err)
	}
	if _, err := st.GetMember(ctx, memberID(0x99)); !errors.Is(err, ErrNotMember) {
		t.Fatalf("unknown GetMember error = %v", err)
	}
}

func TestDeleteMemberRemovesRow(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	m := testMember(0x45, memberID(0x01), "Temporary")
	if err := st.CreateMember(ctx, m); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteMember(ctx, m.DeviceID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetMember(ctx, m.DeviceID); !errors.Is(err, ErrNotMember) {
		t.Fatalf("GetMember after delete = %v, want ErrNotMember", err)
	}
	if err := st.DeleteMember(ctx, m.DeviceID); !errors.Is(err, ErrNotMember) {
		t.Fatalf("second DeleteMember = %v, want ErrNotMember", err)
	}
}

func TestEnqueueBroadcastDedupeAndQueueOrder(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	group := memberID(0x01)
	sender := testMember(0x10, group, "Sender")
	recipientA := testMember(0x02, group, "A")
	recipientB := testMember(0x05, group, "B")
	outsider := testMember(0x20, memberID(0x02), "Outsider")
	for _, m := range []Member{sender, recipientA, recipientB, outsider} {
		if err := st.CreateMember(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	now := int64(10_000)
	later := testEnvelope(sender.DeviceID, group, memberID(0x72), nil, 200, 0)
	earlier := testEnvelope(sender.DeviceID, group, memberID(0x71), nil, 100, 0)
	res, err := st.EnqueueEnvelope(ctx, later, now, 6000)
	if err != nil {
		t.Fatal(err)
	}
	if res.Duplicate || len(res.Recipients) != 2 || res.TTLMs != 6000 ||
		res.ExpiresAtMs == nil || *res.ExpiresAtMs != now+6000 || res.QueuedAtMs != now {
		t.Fatalf("EnqueueEnvelope result = %+v", res)
	}
	for _, rid := range res.Recipients {
		if !bytes.Equal(rid, recipientA.DeviceID) && !bytes.Equal(rid, recipientB.DeviceID) {
			t.Fatalf("unexpected broadcast recipient %x", rid)
		}
	}
	res2, err := st.EnqueueEnvelope(ctx, earlier, now+1, 0)
	if err != nil {
		t.Fatal(err)
	}
	if res2.ExpiresAtMs != nil {
		t.Fatal("zero TTL should mean no expiry")
	}
	// Same (sender,msg_id) is idempotent even if the retry claims a different
	// TTL or recipient set; the original queue and timestamps stay intact.
	dupe := later
	dupe.TTLMs = 1
	dupe.Recipients = [][]byte{recipientA.DeviceID}
	dupeRes, err := st.EnqueueEnvelope(ctx, dupe, now+999, 0)
	if err != nil {
		t.Fatal(err)
	}
	if !dupeRes.Duplicate || dupeRes.EnvelopeID != res.EnvelopeID || dupeRes.QueuedAtMs != now ||
		len(dupeRes.Recipients) != 2 {
		t.Fatalf("duplicate result = %+v", dupeRes)
	}
	var rows int
	if err := st.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM envelopes").Scan(&rows); err != nil || rows != 2 {
		t.Fatalf("envelope rows = %d, %v", rows, err)
	}

	queued, err := st.ListQueuedEnvelopes(ctx, recipientA.DeviceID, now+10, 10)
	if err != nil || len(queued) != 2 {
		t.Fatalf("queued = %d, %v", len(queued), err)
	}
	// Queue order is the hub's receipt order (server time), not the
	// sender-supplied sent_at value a skewed or hostile client could control.
	if !bytes.Equal(queued[0].MsgID, later.MsgID) || !bytes.Equal(queued[1].MsgID, earlier.MsgID) {
		t.Fatalf("queue not ordered by receipt: %x %x", queued[0].MsgID, queued[1].MsgID)
	}
	wantBody, _ := later.Encode()
	if !bytes.Equal(queued[0].EnvelopeBytes, wantBody) ||
		queued[0].Sender == nil || !bytes.Equal(queued[0].Sender, sender.DeviceID) ||
		queued[0].EnqueuedAtMs != now {
		t.Fatalf("queued envelope fields = %+v", queued[0])
	}
	// Only the requested limit is returned.
	limited, err := st.ListQueuedEnvelopes(ctx, recipientB.DeviceID, now, 1)
	if err != nil || len(limited) != 1 || !bytes.Equal(limited[0].MsgID, later.MsgID) {
		t.Fatalf("limited queue = %+v, %v", limited, err)
	}
	fromSender, err := st.ListQueuedEnvelopes(ctx, sender.DeviceID, now, 10)
	if err != nil || len(fromSender) != 0 {
		t.Fatalf("sender inbox = %d, %v", len(fromSender), err)
	}
	page, err := st.ListQueue(ctx, 10, 0)
	if err != nil || len(page.Items) != 2 {
		t.Fatalf("list queue = %+v, %v", page, err)
	}
	for _, item := range page.Items {
		if item.SenderName != sender.Name {
			t.Fatalf("queue sender_name = %q, want %q", item.SenderName, sender.Name)
		}
	}
}

func TestTrimQueuedEnvelopesDropsOldestPerDevice(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	group := memberID(0x01)
	sender := testMember(0x10, group, "Sender")
	recipient := testMember(0x20, group, "Phone")
	for _, m := range []Member{sender, recipient} {
		if err := st.CreateMember(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	now := int64(5000)
	for i, sent := range []int64{100, 200, 300} {
		env := testEnvelope(sender.DeviceID, group, memberID(0xa0+byte(i)), [][]byte{recipient.DeviceID}, sent, 0)
		if _, err := st.EnqueueEnvelope(ctx, env, now, 0); err != nil {
			t.Fatal(err)
		}
	}
	trimmed, err := st.TrimQueuedEnvelopes(ctx, recipient.DeviceID, 2, now)
	if err != nil || trimmed != 1 {
		t.Fatalf("TrimQueuedEnvelopes = %d, %v", trimmed, err)
	}
	queued, err := st.ListQueuedEnvelopes(ctx, recipient.DeviceID, now, 10)
	if err != nil || len(queued) != 2 || queued[0].SentAtMs != 200 || queued[1].SentAtMs != 300 {
		t.Fatalf("queue after trim = %+v, %v", queued, err)
	}
	var expired int
	if err := st.db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM envelope_recipients WHERE device_id = ? AND state = 4",
		recipient.DeviceID).Scan(&expired); err != nil || expired != 1 {
		t.Fatalf("expired recipient rows = %d, %v", expired, err)
	}
	if n, err := st.TrimQueuedEnvelopes(ctx, recipient.DeviceID, 0, now); err != nil || n != 0 {
		t.Fatalf("unlimited trim = %d, %v", n, err)
	}
}

func TestEnqueueRejectsInvalidMembershipAndRecipients(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	group := memberID(0x01)
	sender := testMember(0x10, group, "Sender")
	r1 := testMember(0x20, group, "R1")
	r2 := testMember(0x30, group, "R2")
	revoked := testMember(0x40, group, "Revoked")
	outsider := testMember(0x50, memberID(0x02), "Outsider")
	for _, m := range []Member{sender, r1, r2, outsider} {
		if err := st.CreateMember(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.CreateMember(ctx, revoked); err != nil {
		t.Fatal(err)
	}
	if err := st.RevokeMember(ctx, revoked.DeviceID, 1500, sender.DeviceID); err != nil {
		t.Fatal(err)
	}
	now := int64(2000)
	cases := []struct {
		name string
		env  envelope.Envelope
		want error
	}{
		{"unknown sender", testEnvelope(memberID(0x99), group, nil, nil, now, 0), ErrNotMember},
		{"revoked sender", testEnvelope(revoked.DeviceID, group, nil, nil, now, 0), ErrMemberRevoked},
		{"wrong sender group", testEnvelope(outsider.DeviceID, group, nil, nil, now, 0), ErrGroupMismatch},
		{"unknown recipient", testEnvelope(sender.DeviceID, group, nil, [][]byte{memberID(0x98)}, now, 0), ErrNotMember},
		{"revoked recipient", testEnvelope(sender.DeviceID, group, nil, [][]byte{revoked.DeviceID}, now, 0), ErrMemberRevoked},
		{"other group recipient", testEnvelope(sender.DeviceID, group, nil, [][]byte{outsider.DeviceID}, now, 0), ErrGroupMismatch},
		{"duplicate recipient", testEnvelope(sender.DeviceID, group, nil, [][]byte{r1.DeviceID, r1.DeviceID}, now, 0), ErrInvalidEnvelope},
		{"self recipient", testEnvelope(sender.DeviceID, group, nil, [][]byte{sender.DeviceID}, now, 0), ErrInvalidEnvelope},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := st.EnqueueEnvelope(ctx, tc.env, now, 0); !errors.Is(err, tc.want) {
				t.Fatalf("error = %v, want %v", err, tc.want)
			}
		})
	}
	var rows int
	if err := st.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM envelopes").Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("failed enqueues left %d envelope rows, %v", rows, err)
	}
	// Broadcast skips the revoked same-group member.
	res, err := st.EnqueueEnvelope(ctx, testEnvelope(sender.DeviceID, group, nil, nil, now, 0), now, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Recipients) != 2 {
		t.Fatalf("broadcast recipients = %d, want only the two active same-group members", len(res.Recipients))
	}
	// A broadcast with no other active members is a valid zero-recipient queue.
	soloGroup := memberID(0x03)
	solo := testMember(0x60, soloGroup, "Solo")
	if err := st.CreateMember(ctx, solo); err != nil {
		t.Fatal(err)
	}
	soloRes, err := st.EnqueueEnvelope(ctx, testEnvelope(solo.DeviceID, soloGroup, nil, nil, now, 0), now, 0)
	if err != nil || len(soloRes.Recipients) != 0 {
		t.Fatalf("solo broadcast = %+v, %v", soloRes, err)
	}
	// TTL overflow is rejected before inserting a row.
	bad := testEnvelope(sender.DeviceID, group, memberID(0x77), [][]byte{r1.DeviceID}, now, ^uint64(0))
	if _, err := st.EnqueueEnvelope(ctx, bad, now, 0); !errors.Is(err, ErrInvalidEnvelope) {
		t.Fatalf("overflow TTL error = %v", err)
	}
}

func TestDeliveredAckExpiryAndBatches(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	group := memberID(0x01)
	sender := testMember(0x10, group, "Sender")
	r1 := testMember(0x20, group, "R1")
	r2 := testMember(0x30, group, "R2")
	for _, m := range []Member{sender, r1, r2} {
		if err := st.CreateMember(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	now := int64(20_000)
	e1 := testEnvelope(sender.DeviceID, group, memberID(0x81), nil, 100, 500)
	e2 := testEnvelope(sender.DeviceID, group, memberID(0x82), nil, 200, 500)
	if _, err := st.EnqueueEnvelope(ctx, e1, now, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := st.EnqueueEnvelope(ctx, e2, now, 0); err != nil {
		t.Fatal(err)
	}
	changed, err := st.AckDelivered(ctx, r1.DeviceID, [][]byte{e1.MsgID, e1.MsgID, memberID(0x84)}, now+10)
	if err != nil || changed != 1 {
		t.Fatalf("AckDelivered changed=%d err=%v", changed, err)
	}
	changed, err = st.AckDelivered(ctx, r1.DeviceID, [][]byte{e1.MsgID}, now+20)
	if err != nil || changed != 0 {
		t.Fatalf("repeat AckDelivered changed=%d err=%v", changed, err)
	}
	queued, _ := st.ListQueuedEnvelopes(ctx, r1.DeviceID, now+30, 10)
	if len(queued) != 1 || !bytes.Equal(queued[0].MsgID, e2.MsgID) {
		t.Fatalf("r1 queue after ack = %d", len(queued))
	}
	queued, _ = st.ListQueuedEnvelopes(ctx, r2.DeviceID, now+30, 10)
	if len(queued) != 2 {
		t.Fatalf("r2 queue should be unaffected, got %d", len(queued))
	}
	if _, err := st.AckDelivered(ctx, r1.DeviceID, [][]byte{memberID(0x83)[:15]}, now); !errors.Is(err, ErrInvalidEnvelope) {
		t.Fatalf("short msg id error = %v", err)
	}
	tooMany := make([][]byte, MaxDeliveredBatch+1)
	for i := range tooMany {
		tooMany[i] = memberID(byte(i + 1))
	}
	if _, err := st.AckDelivered(ctx, r1.DeviceID, tooMany, now); !errors.Is(err, ErrInvalidEnvelope) {
		t.Fatalf("oversize AckDelivered error = %v", err)
	}
	if err := st.RevokeMember(ctx, r2.DeviceID, now+50, sender.DeviceID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ListQueuedEnvelopes(ctx, r2.DeviceID, now, 10); !errors.Is(err, ErrMemberRevoked) {
		t.Fatalf("revoked inbox error = %v", err)
	}
	if _, err := st.AckDelivered(ctx, r2.DeviceID, [][]byte{e1.MsgID}, now); !errors.Is(err, ErrMemberRevoked) {
		t.Fatalf("revoked AckDelivered error = %v", err)
	}

	// Add another active device, then observe TTL expiry through r1's inbox.
	r3 := testMember(0x40, group, "R3")
	if err := st.CreateMember(ctx, r3); err != nil {
		t.Fatal(err)
	}
	if _, err := st.EnqueueEnvelope(ctx, testEnvelope(sender.DeviceID, group, memberID(0x83), nil, 300, 500), now, 0); err != nil {
		t.Fatal(err)
	}
	if q, err := st.ListQueuedEnvelopes(ctx, r1.DeviceID, now+499, 10); err != nil || len(q) != 2 {
		t.Fatalf("queue just before expiry = %d, %v", len(q), err)
	}
	if q, err := st.ListQueuedEnvelopes(ctx, r1.DeviceID, now+500, 10); err != nil || len(q) != 0 {
		t.Fatalf("queue at expiry = %d, %v", len(q), err)
	}
	expired, err := st.ExpireEnvelopes(ctx, now+500)
	if err != nil || expired != 3 {
		t.Fatalf("ExpireEnvelopes = %d, %v", expired, err)
	}
	expired, err = st.ExpireEnvelopes(ctx, now+500)
	if err != nil || expired != 0 {
		t.Fatalf("second ExpireEnvelopes = %d, %v", expired, err)
	}
	// Expiry keeps recipient history for the admin console: queued rows become
	// state 4, while already-delivered rows keep their state and timestamps.
	var queuedRows, deliveredRows, expiredRows int
	if err := st.db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM envelope_recipients WHERE state = 0").Scan(&queuedRows); err != nil || queuedRows != 0 {
		t.Fatalf("queued rows after expiry = %d, %v", queuedRows, err)
	}
	if err := st.db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM envelope_recipients WHERE state = 1").Scan(&deliveredRows); err != nil || deliveredRows != 1 {
		t.Fatalf("delivered rows after expiry = %d, %v", deliveredRows, err)
	}
	if err := st.db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM envelope_recipients WHERE state = 4").Scan(&expiredRows); err != nil || expiredRows != 5 {
		t.Fatalf("expired recipient rows = %d, %v", expiredRows, err)
	}
}

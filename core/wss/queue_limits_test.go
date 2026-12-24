package wss

import (
	"bytes"
	"context"
	"crypto/rand"
	"fmt"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/sync"
)

func envelopeWithTTL(t *testing.T, f *wssFixture, senderID []byte, private []byte, seq uint64, ttl uint64) (envelope.Envelope, []byte) {
	t.Helper()
	now := time.Now().UnixMilli()
	msgID, err := ids.NewMsgID(now)
	if err != nil {
		t.Fatal(err)
	}
	clip, err := sync.NewTextClipPut(senderID, msgID, []byte(fmt.Sprintf("ttl %d", seq)), now, sync.TextClipOptions{Seq: seq})
	if err != nil {
		t.Fatal(err)
	}
	env, err := sync.SealClipPut(envelope.Header{
		Version: envelope.Version, GroupID: f.rt.GroupID(), Epoch: f.rt.Epoch(),
		Sender: senderID, MsgID: msgID, SentAtMs: now, TTLMs: ttl,
		BodyType: protocol.MsgClipPut,
	}, bytes.Repeat([]byte{0x5a}, 32), private, clip, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	body, err := env.Encode()
	if err != nil {
		t.Fatal(err)
	}
	return env, body
}

func TestOnlineEnqueueRespectsDeliveryWindow(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.QueueBatch = 8 })
	aID := f.newIdentity()
	bID := f.newIdentity()
	f.addMember(t, aID, "Laptop")
	f.addMember(t, bID, "Phone")
	a := f.connect(t, aID)
	b := f.connect(t, bID)

	const total = 20
	for i := 0; i < total; i++ {
		_, body := envelopeWithTTL(t, f, aID.DeviceID, aID.Ed25519Private, uint64(i+1), 60_000)
		a.sendMessage(t, frame.Message{Kind: frame.SealedEnvelope, Payload: body})
		// Drain the sender's EnvelopeAck so its inbound stream stays small.
		assertAck(t, a)
	}
	// B has not acknowledged anything, so only the 8-envelope window may be
	// outstanding even though the sender enqueued all 20 while B was online.
	for i := 0; i < 8; i++ {
		m := b.readMessage(t)
		if m.Kind != frame.SealedEnvelope {
			t.Fatalf("message %d kind = %s, want envelope", i, m.Kind)
		}
	}
	b.sendControl(t, protocol.MsgPing, map[uint8]any{1: []byte{1, 2, 3, 4, 5, 6, 7, 8}, 2: int64(1)})
	if m := b.readMessage(t); m.Kind != frame.SealedControl {
		t.Fatalf("server pushed beyond the online delivery window before DeliveredAck: %s", m.Kind)
	}
}

func TestQueueCapDropsOldestAndUsesLiveTTL(t *testing.T) {
	f := newWSSFixture(t, nil)
	aID := f.newIdentity()
	bID := f.newIdentity()
	f.addMember(t, aID, "Laptop")
	f.addMember(t, bID, "Phone")
	f.srv.SetQueueSettings(8, 60_000, 2)
	a := f.connect(t, aID)

	nowMs := time.Now().UnixMilli()
	for i := 0; i < 3; i++ {
		_, body := envelopeWithTTL(t, f, aID.DeviceID, aID.Ed25519Private, uint64(i+1), 0)
		a.sendMessage(t, frame.Message{Kind: frame.SealedEnvelope, Payload: body})
		assertAck(t, a)
	}
	queued, err := f.st.ListQueuedEnvelopes(context.Background(), bID.DeviceID, nowMs, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(queued) != 2 {
		t.Fatalf("queued envelopes after cap = %d, want 2", len(queued))
	}
	if queued[0].SentAtMs > queued[1].SentAtMs {
		t.Fatalf("queue not ordered oldest-first: %d then %d", queued[0].SentAtMs, queued[1].SentAtMs)
	}
	for _, item := range queued {
		if item.ExpiresAtMs == nil {
			t.Fatalf("TTL from SetQueueSettings was not applied to %x", item.MsgID)
		}
		remaining := *item.ExpiresAtMs - time.Now().UnixMilli()
		if remaining < 30_000 || remaining > 90_000 {
			t.Fatalf("expires in %d ms, want about 60s from the live queue settings", remaining)
		}
	}
}

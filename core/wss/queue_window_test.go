package wss

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// TestQueuedEnvelopeWindowAcknowledgesEachOnce covers the reconnect catch-up
// path with a batch larger than one. Every DeliveredAck must move the delivery
// window forward rather than re-offering the still-unacknowledged tail of the
// batch that was just sent.
func TestQueuedEnvelopeWindowAcknowledgesEachOnce(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.QueueBatch = 8 })
	aID := f.newIdentity()
	bID := f.newIdentity()
	f.addMember(t, aID, "Laptop")
	f.addMember(t, bID, "Phone")

	const n = 20
	for i := 0; i < n; i++ {
		env, _ := f.envelopeFor(t, aID, fmt.Sprintf("backlog %d", i), uint64(i+1))
		if _, err := f.st.EnqueueEnvelope(context.Background(), env, time.Now().UnixMilli(), 0); err != nil {
			t.Fatal(err)
		}
	}

	b := f.connect(t, bID)
	seen := make(map[string]int, n)
	total := 0
	for len(seen) < n {
		m := b.readMessage(t)
		if m.Kind != frame.SealedEnvelope {
			continue
		}
		env, err := envelope.Decode(m.Payload)
		if err != nil {
			t.Fatal(err)
		}
		seen[string(env.MsgID)]++
		total++
		ack := mustTestControl(t, frame.Control{
			Type: protocol.MsgDeliveredAck,
			Msg:  map[uint8]any{1: bID.DeviceID, 2: []any{env.MsgID}},
		})
		b.sendMessage(t, frame.Message{Kind: frame.SealedControl, Payload: ack})
	}
	// A Ping/Pong round trip after the last ack drains everything the server
	// had already queued in response to earlier acks.
	b.sendControl(t, protocol.MsgPing, map[uint8]any{
		1: []byte{1, 2, 3, 4, 5, 6, 7, 8}, 2: int64(1),
	})
	for {
		m := b.readMessage(t)
		if m.Kind == frame.SealedControl {
			c, err := frame.DecodeControl(m.Payload)
			if err != nil {
				t.Fatal(err)
			}
			if c.Type == protocol.MsgPong {
				break
			}
			continue
		}
		if m.Kind != frame.SealedEnvelope {
			continue
		}
		env, err := envelope.Decode(m.Payload)
		if err != nil {
			t.Fatal(err)
		}
		seen[string(env.MsgID)]++
		total++
	}
	for id, count := range seen {
		if count != 1 {
			t.Fatalf("message %x delivered %d times, want 1", id, count)
		}
	}
	if total != n {
		t.Fatalf("delivered %d envelopes for %d queued rows", total, n)
	}
	if q, err := f.st.ListQueuedEnvelopes(context.Background(), bID.DeviceID, time.Now().UnixMilli(), 10); err != nil || len(q) != 0 {
		t.Fatalf("queued envelopes after catch-up = %d, %v", len(q), err)
	}
}

// TestQueuedEnvelopeWindowStaysBounded verifies the hub does not push more
// than QueueBatch envelopes ahead of the receiver's DeliveredAck.
func TestQueuedEnvelopeWindowStaysBounded(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.QueueBatch = 8 })
	aID := f.newIdentity()
	bID := f.newIdentity()
	f.addMember(t, aID, "Laptop")
	f.addMember(t, bID, "Phone")

	const n = 20
	for i := 0; i < n; i++ {
		env, _ := f.envelopeFor(t, aID, fmt.Sprintf("window %d", i), uint64(i+1))
		if _, err := f.st.EnqueueEnvelope(context.Background(), env, time.Now().UnixMilli(), 0); err != nil {
			t.Fatal(err)
		}
	}
	b := f.connect(t, bID)
	var first []*envelope.Envelope
	for i := 0; i < 8; i++ {
		m := b.readMessage(t)
		if m.Kind != frame.SealedEnvelope {
			t.Fatalf("unexpected message kind %s while filling window", m.Kind)
		}
		env, err := envelope.Decode(m.Payload)
		if err != nil {
			t.Fatal(err)
		}
		first = append(first, &env)
	}
	// With the window full the server must not have queued a ninth envelope:
	// a Ping is answered directly, so any envelope before the Pong means the
	// server exceeded QueueBatch.
	_ = b.conn.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	for {
		typ, data, err := b.conn.ReadMessage()
		if err != nil {
			if ne, ok := err.(*websocket.CloseError); ok {
				t.Fatalf("read before pong: %v", ne)
			}
			// Expected timeout: no extra envelope was pushed.
			break
		}
		if typ != websocket.BinaryMessage {
			continue
		}
		fr, err := frame.DecodeFrame(data)
		if err != nil {
			t.Fatal(err)
		}
		if fr.Type != frame.TypeSealed {
			continue
		}
		m, err := b.sess.Open(fr)
		if err != nil {
			t.Fatal(err)
		}
		if m.Kind == frame.SealedEnvelope {
			t.Fatal("server pushed beyond the QueueBatch window before any DeliveredAck")
		}
	}
}

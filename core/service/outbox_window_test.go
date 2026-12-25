package service

import (
	"context"
	"crypto/rand"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// countingHubClient records every Envelope handed to the transport. The test
// drives handleControl directly so the order of acks is deterministic.
type countingHubClient struct {
	sent     int
	msgIDs   [][]byte
	payloads [][]byte
}

func (c *countingHubClient) Result() *handshake.Result                             { return nil }
func (c *countingHubClient) Close() error                                          { return nil }
func (c *countingHubClient) SendMessage(frame.Message) error                       { return nil }
func (c *countingHubClient) SendControl(protocol.MessageType, map[uint8]any) error { return nil }
func (c *countingHubClient) SendDeliveredAck([][]byte) error                       { return nil }
func (c *countingHubClient) SetChunkHandler(func([]byte) error)                    {}
func (c *countingHubClient) SendChunkFrame([]byte) error                           { return nil }
func (c *countingHubClient) ReadMessage() (frame.Message, error)                   { select {} }
func (c *countingHubClient) SetReadDeadline(time.Time) error                       { return nil }

func (c *countingHubClient) SendEnvelope(p []byte) error {
	c.sent++
	c.payloads = append(c.payloads, append([]byte(nil), p...))
	if env, err := envelope.Decode(p); err == nil {
		c.msgIDs = append(c.msgIDs, append([]byte(nil), env.MsgID...))
	}
	return nil
}

func (c *countingHubClient) envelopeIDs() [][]byte {
	return append([][]byte(nil), c.msgIDs...)
}

// TestOutboxAckDoesNotResendInFlightWindow reproduces the reconnect scenario:
// many clipboard events are queued while offline, the first connection flushes
// the first 64, and each EnvelopeAck must only expose rows that have not been
// sent yet. Before the send lease, every ack re-selected the still-pending tail
// of the batch and re-sent it, turning 100 rows into tens of thousands of sends.
func TestOutboxAckDoesNotResendInFlightWindow(t *testing.T) {
	h := newTestHub(t)
	aID := newIdentity(t)
	bID := newIdentity(t)
	addHubMember(t, h, aID, "Laptop")
	addHubMember(t, h, bID, "Phone")
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)

	const rows = 100
	for i := 0; i < rows; i++ {
		if _, err := a.svc.PublishText(context.Background(), "queued while offline"); err != nil {
			t.Fatal(err)
		}
	}
	pending, err := a.ls.PendingOutbox(context.Background(), time.Now().UnixMilli(), 500)
	if err != nil || len(pending) != rows {
		t.Fatalf("pending outbox = %d, %v", len(pending), err)
	}

	fake := &countingHubClient{}
	a.svc.mu.Lock()
	a.svc.client = fake
	a.svc.connected = true
	a.svc.mu.Unlock()
	if err := a.svc.flushOutbox(context.Background()); err != nil {
		t.Fatal(err)
	}
	if fake.sent != 64 {
		t.Fatalf("first flush sent %d envelopes, want 64", fake.sent)
	}

	ack := func(msgID []byte) {
		t.Helper()
		c := frame.Control{Type: protocol.MsgEnvelopeAck, Msg: map[uint8]any{1: msgID}}
		if err := a.svc.handleControl(context.Background(), fake, c); err != nil {
			t.Fatal(err)
		}
	}
	first := fake.envelopeIDs()[0]
	// One ack frees exactly one slot, so only one new row may enter the window.
	ack(first)
	if fake.sent != 65 {
		t.Fatalf("after one ack sent %d envelopes, want 65 (window %d)", fake.sent, 64)
	}
	// A duplicate ack must be a no-op, not another flush.
	ack(first)
	if fake.sent != 65 {
		t.Fatalf("duplicate ack sent %d extra envelopes", fake.sent-65)
	}
	// Drain like the hub would: acknowledge every offered envelope in order.
	// handleControl appends newly topped-up rows to fake.msgIDs as it goes.
	for i := 0; i < len(fake.envelopeIDs()); i++ {
		ack(fake.envelopeIDs()[i])
	}

	counts := make(map[string]int, rows)
	for _, id := range fake.envelopeIDs() {
		counts[string(id)]++
	}
	for id, n := range counts {
		if n != 1 {
			t.Fatalf("outbox envelope %x sent %d times, want 1", id, n)
		}
	}
	if len(counts) != rows || fake.sent != rows {
		t.Fatalf("sent %d envelopes for %d unique rows, want %d", fake.sent, len(counts), rows)
	}
}

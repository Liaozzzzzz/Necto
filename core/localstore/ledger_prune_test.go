package localstore

import (
	"bytes"
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestInsertRemoteTextAcceptsNewContentOnReusedSeq(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	origin := []byte{0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x60}
	ev1 := uuid.New()
	text1 := "first after install"
	in1 := RemoteText{
		EventID: ev1[:], Origin: origin, OriginID: bytes.Repeat([]byte{0x46}, 16), Seq: 3,
		ContentID: TextContentID(text1), Text: text1, CreatedAtMs: 1000,
	}
	if _, err := st.InsertRemoteText(ctx, in1); err != nil {
		t.Fatal(err)
	}
	// The sender reinstalled and restarted its sequence counter: same
	// (origin, seq) but a different event and content is genuinely new and
	// must be stored instead of being dropped as a duplicate.
	ev2 := uuid.New()
	text2 := "second after reinstall"
	in2 := in1
	in2.EventID = ev2[:]
	in2.OriginID = bytes.Repeat([]byte{0x47}, 16)
	in2.Text = text2
	in2.ContentID = TextContentID(text2)
	in2.CreatedAtMs = 2000
	if _, err := st.InsertRemoteText(ctx, in2); err != nil {
		t.Fatalf("reused seq with new content rejected: %v", err)
	}
	// An exact replay is still a duplicate.
	if _, err := st.InsertRemoteText(ctx, in1); !errors.Is(err, ErrDuplicateEvent) {
		t.Fatalf("exact replay error = %v, want ErrDuplicateEvent", err)
	}
	list, err := st.List(ctx, HistoryQuery{})
	if err != nil || len(list) != 2 {
		t.Fatalf("history after seq reuse = %d, %v", len(list), err)
	}
}

func TestInsertRemoteTextAllowsSameSeqContentForAnotherItem(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	origin := bytes.Repeat([]byte{0x61}, 16)
	text := "same content from another item"
	content := TextContentID(text)
	ev1 := uuid.New()
	in1 := RemoteText{
		EventID: ev1[:], Origin: origin, OriginID: bytes.Repeat([]byte{0x62}, 16), Seq: 9,
		ContentID: content, Text: text, CreatedAtMs: 1000,
	}
	if _, err := st.InsertRemoteText(ctx, in1); err != nil {
		t.Fatal(err)
	}
	// The sequence counter that was skipped for another group can catch up
	// and reuse the same (origin, seq, content_id) for a different item.
	ev2 := uuid.New()
	in2 := in1
	in2.EventID = ev2[:]
	in2.OriginID = bytes.Repeat([]byte{0x63}, 16)
	in2.CreatedAtMs = 2000
	if _, err := st.InsertRemoteText(ctx, in2); err != nil {
		t.Fatalf("same seq/content for another item was rejected: %v", err)
	}
	list, err := st.List(ctx, HistoryQuery{})
	if err != nil || len(list) != 2 {
		t.Fatalf("history after another item reused seq = %d, %v", len(list), err)
	}
}

func TestPruneSettledLedgersKeepsPendingRows(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	now := time.Now().UnixMilli()
	old := now - 40*24*int64(time.Hour/time.Millisecond)

	msgAcked := []byte("0123456789abcdef")
	msgPending := []byte("fedcba9876543210")
	if err := st.EnqueueOutbox(ctx, OutboxEntry{
		MsgID: msgAcked, GroupID: bytes.Repeat([]byte{0x71}, 16), Kind: "clip",
		Payload: []byte("acked"), CreatedAtMs: old,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.EnqueueOutbox(ctx, OutboxEntry{
		MsgID: msgPending, GroupID: bytes.Repeat([]byte{0x72}, 16), Kind: "clip",
		Payload: []byte("pending"), CreatedAtMs: old,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.AckOutbox(ctx, msgAcked); err != nil {
		t.Fatal(err)
	}
	n, err := st.PruneSettledLedgers(ctx, LedgerCutoff(now, DefaultLedgerRetentionDays))
	if err != nil || n != 1 {
		t.Fatalf("prune = %d, %v", n, err)
	}
	if _, err := st.GetOutbox(ctx, msgAcked); !errors.Is(err, ErrOutboxNotFound) {
		t.Fatalf("settled outbox row survived prune: %v", err)
	}
	if _, err := st.GetOutbox(ctx, msgPending); err != nil {
		t.Fatalf("pending outbox row was pruned: %v", err)
	}
	// A freshly acked row is retained for the audit window.
	msgRecent := []byte("aaaaaaaaaaaaaaaa")
	if err := st.EnqueueOutbox(ctx, OutboxEntry{
		MsgID: msgRecent, GroupID: bytes.Repeat([]byte{0x73}, 16), Kind: "clip",
		Payload: []byte("recent"), CreatedAtMs: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.AckOutbox(ctx, msgRecent); err != nil {
		t.Fatal(err)
	}
	if n, err := st.PruneSettledLedgers(ctx, LedgerCutoff(now, DefaultLedgerRetentionDays)); err != nil || n != 0 {
		t.Fatalf("prune recent = %d, %v", n, err)
	}
	if _, err := st.GetOutbox(ctx, msgRecent); err != nil {
		t.Fatalf("recent acked row pruned: %v", err)
	}
}

func TestPruneSettledLedgersDropsExpiredOutboxPayloads(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	now := time.Now().UnixMilli()
	old := now - 40*24*int64(time.Hour/time.Millisecond)
	msgExpired := []byte("bbbbbbbbbbbbbbbb")
	if err := st.EnqueueOutbox(ctx, OutboxEntry{
		MsgID: msgExpired, GroupID: bytes.Repeat([]byte{0x74}, 16), Kind: "clip",
		Payload: []byte("expired-copy"), CreatedAtMs: old, ExpiresAtMs: old + 1,
	}); err != nil {
		t.Fatal(err)
	}
	if n, err := st.ExpireOutbox(ctx, now); err != nil || n != 1 {
		t.Fatalf("expire outbox = %d, %v", n, err)
	}
	if n, err := st.PruneSettledLedgers(ctx, LedgerCutoff(now, DefaultLedgerRetentionDays)); err != nil || n != 1 {
		t.Fatalf("prune expired outbox = %d, %v", n, err)
	}
	if _, err := st.GetOutbox(ctx, msgExpired); !errors.Is(err, ErrOutboxNotFound) {
		t.Fatalf("expired outbox payload survived prune: %v", err)
	}
}

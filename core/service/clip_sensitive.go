package service

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// handleSensitiveRemoteClip stores a peer-confirmed sensitive ClipPut in
// local history but never writes it to the system clipboard automatically.
// The sender gets ClipAck(stored) so it can show that the content arrived;
// the receiving user can still apply the entry manually from history (the
// "手动优于自动" rule).
//
// Behavior notes:
//
//   - this branch is taken solely on the sender's boolean, so a peer that
//     disabled detection can still get content auto-applied on the other
//     path. There is no receiver-side local re-check yet, so only
//     peer-flagged clips are held for manual confirmation.
//   - "peer" below is a device-local label. Nothing describing the
//     sender's rules is stored beyond it, and the Ack reasons must not grow
//     one either.
func (s *Service) handleSensitiveRemoteClip(ctx context.Context, client hubClient, env envelope.Envelope,
	clip clipboard.ClipPut, key []byte, nowMs int64) error {
	if clip.Payload.Inline == nil || clip.Kind == protocol.KindFileList {
		_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
			"sensitive content needs manual confirmation", 0)
	}
	var ev localstore.Event
	var err error
	switch clip.Kind {
	case protocol.KindText:
		ev, err = s.store.InsertRemoteText(ctx, localstore.RemoteText{
			EventID: clip.EventID, Origin: clip.Origin, OriginID: clip.OriginID, GroupID: env.GroupID, Seq: clip.Seq, ContentID: clip.ContentID,
			Text: string(clip.Payload.Inline), CreatedAtMs: clip.CreatedAtMs, ReceivedAtMs: nowMs,
			// I4: local-only label meaning "the sender flagged this"; it is
			// deliberately distinct from a locally matched rule id.
			ApplyState: 2, Sensitive: true, SensitiveRule: "peer",
			DegradedFrom: degradedKind(clip.DegradedFrom),
		})
	case protocol.KindHTML, protocol.KindRTF, protocol.KindImagePNG:
		preview := ""
		if clip.Preview != nil {
			preview = *clip.Preview
		}
		ev, err = s.store.InsertRemoteContent(ctx, localstore.RemoteContent{
			EventID: clip.EventID, Origin: clip.Origin, OriginID: clip.OriginID, GroupID: env.GroupID, Seq: clip.Seq, ContentID: clip.ContentID,
			Kind: int(clip.Kind), Payload: clip.Payload.Inline, Preview: preview,
			CreatedAtMs: clip.CreatedAtMs, ReceivedAtMs: nowMs, ApplyState: 2,
			Sensitive: true, SensitiveRule: "peer", DegradedFrom: degradedKind(clip.DegradedFrom),
		})
	default:
		_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
			"sensitive content needs manual confirmation", 0)
	}
	if errors.Is(err, localstore.ErrDuplicateEvent) {
		_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
		result, reason, appliedAtMs, _, outcomeErr := s.clipAckOutcomeForStoredClip(ctx, clip)
		if outcomeErr != nil {
			return outcomeErr
		}
		return s.completeClipEnvelope(ctx, client, env, clip, key, result, reason, appliedAtMs)
	}
	if err != nil {
		return err
	}
	_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
	_ = s.applyPendingItemStates(ctx, clip.Origin, clip.OriginID, nowMs)
	if s.onEvent != nil {
		s.onEvent(ev)
	}
	return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckStored,
		"sensitive: stored; manual confirmation required", 0)
}

// RepublishEvent explicitly publishes an already stored local clipboard event.
// It is used for the user's one-shot "确认发送" action on a sensitive capture
// and for re-sending an event after the user changes their mind. The decision
// is not remembered for future captures.
//
// Design invariant I7: this path judges only the stored Sensitive marker and
// intentionally does not re-run detection, so a later rule change cannot
// rewrite what an old record carries. apps/mobile/.../runtime.ts
// confirmSendHistoryEntry currently diverges (it re-runs the live policy and
// ORs the result); design §6.5 standardises on the behaviour implemented here.
func (s *Service) RepublishEvent(ctx context.Context, eventID string) error {
	u, err := uuid.Parse(eventID)
	if err != nil {
		return err
	}
	detail, err := s.store.GetEvent(ctx, eventID)
	if err != nil {
		return err
	}
	kind, payload, err := s.store.GetEventContent(ctx, eventID)
	if err != nil {
		return err
	}
	if len(payload) == 0 {
		return errors.New("service: clipboard event has no inline payload")
	}
	preview := detail.Preview
	clip := CapturedClip{
		Kind: protocol.ClipKind(kind), Payload: payload, Preview: &preview,
		Sensitive: detail.Sensitive,
	}
	if detail.DegradedFrom > 0 {
		df := protocol.ClipKind(detail.DegradedFrom)
		clip.DegradedFrom = &df
	}
	_ = u
	return s.PublishCapturedClip(ctx, detail.Event, clip)
}

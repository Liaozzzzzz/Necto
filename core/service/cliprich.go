package service

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	clipsync "github.com/liaozzzzzz/necto/core/sync"
)

// CapturedClip is a local rich-inline capture ready to publish.
type CapturedClip struct {
	Kind         protocol.ClipKind
	Payload      []byte
	Mime         *string
	Preview      *string
	Sensitive    bool
	DegradedFrom *protocol.ClipKind
}

func inlineClipKindSupported(kind protocol.ClipKind) bool {
	switch kind {
	case protocol.KindText, protocol.KindHTML, protocol.KindRTF, protocol.KindImagePNG:
		return true
	default:
		return false
	}
}

func largeRichClipKindSupported(kind protocol.ClipKind) bool {
	switch kind {
	case protocol.KindText, protocol.KindHTML, protocol.KindRTF, protocol.KindImagePNG:
		return true
	default:
		return false
	}
}

// PublishCapturedClip publishes an already stored local rich clipboard event.
// The event must have been written with localstore.InsertContent and the same
// kind/payload. Text captures keep using PublishCaptured.
func (s *Service) PublishCapturedClip(ctx context.Context, ev localstore.Event, in CapturedClip) error {
	if int(in.Kind) != ev.Kind {
		return fmt.Errorf("%w: event kind %d does not match clip kind %d", ErrInvalidConfig, ev.Kind, in.Kind)
	}
	if !inlineClipKindSupported(in.Kind) || len(in.Payload) == 0 {
		return fmt.Errorf("%w: unsupported or empty inline clip kind %d", ErrInvalidConfig, in.Kind)
	}
	if len(in.Payload) > protocol.InlineThreshold {
		return s.publishCapturedBlob(ctx, ev, in)
	}
	u, err := uuid.Parse(ev.ID)
	if err != nil {
		return fmt.Errorf("service: parse local event id: %w", err)
	}
	createdAt := ev.CreatedAtMs
	if createdAt <= 0 {
		createdAt = s.now().UnixMilli()
	}
	clip, err := clipsync.NewClipPut(s.identity.DeviceID, u[:], in.Kind, in.Payload, createdAt,
		clipsync.TextClipOptions{
			Seq: ev.Seq, OriginID: eventOriginID(ev), Sensitive: in.Sensitive, Preview: in.Preview, Mime: in.Mime,
			DegradedFrom: in.DegradedFrom,
		})
	if err != nil {
		return err
	}
	return s.publishClip(ctx, ev, u[:], clip)
}

// handleRichClip stores and applies a verified non-text ClipPut after the
// shared guard and sensitive checks in handleEnvelope.
func (s *Service) handleRichClip(ctx context.Context, client hubClient, env envelope.Envelope, clip clipboard.ClipPut, key []byte, nowMs int64) error {
	preview := ""
	if clip.Preview != nil {
		preview = *clip.Preview
	}
	ev, err := s.store.InsertRemoteContent(ctx, localstore.RemoteContent{
		EventID: clip.EventID, Origin: clip.Origin, OriginID: clip.OriginID, GroupID: env.GroupID, Seq: clip.Seq, ContentID: clip.ContentID,
		Kind: int(clip.Kind), Payload: clip.Payload.Inline, Preview: preview,
		CreatedAtMs: clip.CreatedAtMs, ReceivedAtMs: nowMs, ApplyState: 0,
		Sensitive: clip.Sensitive, DegradedFrom: degradedKind(clip.DegradedFrom),
	})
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
	if err := s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq); err != nil {
		return err
	}
	if err := s.applyPendingItemStates(ctx, clip.Origin, clip.OriginID, nowMs); err != nil {
		return err
	}
	if !s.clipAutoApplyAllowed(clip.CreatedAtMs) {
		if s.onEvent != nil {
			s.onEvent(ev)
		}
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckStored, staleClipReason, 0)
	}
	var applyErr error = ErrClipboardUnsupported
	if s.applyClip != nil {
		applyErr = s.applyClip(ctx, clip)
	}
	if applyErr != nil {
		// HTML has a well-defined lossy fallback: write its visible text when
		// the platform has no rich HTML writer. Mark the event degraded so
		// history is explicit rather than silently pretending nothing changed.
		if errors.Is(applyErr, ErrClipboardUnsupported) && clip.Kind == protocol.KindHTML &&
			len(clip.Payload.Inline) > 0 && s.apply != nil {
			if text, ok := htmlToPlainText(clip.Payload.Inline); ok && strings.TrimSpace(text) != "" {
				if fallbackErr := s.apply(ctx, text); fallbackErr == nil {
					appliedAtMs := s.now().UnixMilli()
					if err := s.store.MarkAppliedDegraded(ctx, ev.ID, int(clip.Kind), appliedAtMs); err != nil {
						return err
					}
					_ = s.guard.RecordApplied(ctx, env.GroupID, clip.ContentID)
					ev.ApplyState = 1
					ev.AppliedAtMs = appliedAtMs
					ev.DegradedFrom = int(clip.Kind)
					if s.onEvent != nil {
						s.onEvent(ev)
					}
					return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckApplied,
						"degraded to text", appliedAtMs)
				}
			}
		}
		s.logger.Warn("apply remote rich clip failed", "kind", clip.Kind, "error", applyErr)
		if s.onEvent != nil {
			s.onEvent(ev)
		}
		if s.applyClip == nil {
			return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
				"no clipboard applier configured", 0)
		}
		if errors.Is(applyErr, ErrClipboardUnsupported) {
			return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
				"clipboard format unsupported", 0)
		}
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckFailed,
			"clipboard apply failed", 0)
	}
	appliedAtMs := s.now().UnixMilli()
	if err := s.store.MarkApplied(ctx, ev.ID, appliedAtMs); err != nil {
		return err
	}
	_ = s.guard.RecordApplied(ctx, env.GroupID, clip.ContentID)
	ev.ApplyState = 1
	ev.AppliedAtMs = appliedAtMs
	if s.onEvent != nil {
		s.onEvent(ev)
	}
	return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckApplied, "", appliedAtMs)
}

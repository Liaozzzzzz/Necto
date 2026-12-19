package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func (s *Service) clipControlRecipients(ctx context.Context) ([][]byte, error) {
	peers, err := s.store.ListPeers(ctx, false)
	if err != nil {
		return nil, err
	}
	var out [][]byte
	for _, peer := range peers {
		if peer.State != localstore.PeerActive || bytes.Equal(peer.DeviceID, s.identity.DeviceID) {
			continue
		}
		out = append(out, append([]byte(nil), peer.DeviceID...))
	}
	return out, nil
}

func (s *Service) publishClipControl(ctx context.Context, typ protocol.MessageType, eventID []byte, body []byte) error {
	recipients, err := s.clipControlRecipients(ctx)
	if err != nil {
		return err
	}
	if len(recipients) == 0 {
		return nil
	}
	return s.sendFileEnvelopeTo(ctx, recipients, typ, body, "clip_control", eventID)
}

// SetPinned updates the local event and broadcasts a ClipPin envelope to all
// active peers. The local change is kept even if the broadcast cannot be
// queued; the returned error reports that the remote peers were not notified.
func (s *Service) SetPinned(ctx context.Context, eventID string, pinned bool) (localstore.Event, error) {
	ev, err := s.store.SetPinned(ctx, eventID, pinned)
	if err != nil {
		return ev, err
	}
	u, err := uuid.Parse(eventID)
	if err != nil {
		return ev, err
	}
	body, err := clipboard.PinMessage{EventID: append([]byte(nil), u[:]...), Pinned: pinned}.Encode()
	if err != nil {
		return ev, err
	}
	if err := s.publishClipControl(ctx, protocol.MsgClipPin, u[:], body); err != nil {
		return ev, fmt.Errorf("service: pin saved locally but broadcast not queued: %w", err)
	}
	if s.onClipControl != nil {
		s.onClipControl()
	}
	return ev, nil
}

// DeleteClipboardEvent removes one event locally and broadcasts ClipDelete to
// active peers. Clear-history and retention pruning stay local.
func (s *Service) DeleteClipboardEvent(ctx context.Context, eventID string) error {
	u, err := uuid.Parse(eventID)
	if err != nil {
		return err
	}
	if err := s.store.DeleteEvent(ctx, eventID); err != nil {
		return err
	}
	body, err := clipboard.DeleteMessage{EventID: append([]byte(nil), u[:]...)}.Encode()
	if err != nil {
		return err
	}
	if err := s.publishClipControl(ctx, protocol.MsgClipDelete, u[:], body); err != nil {
		return fmt.Errorf("service: event deleted locally but broadcast not queued: %w", err)
	}
	if s.onClipControl != nil {
		s.onClipControl()
	}
	return nil
}

// handleClipControlEnvelope verifies and applies a signed ClipPin or
// ClipDelete. Both controls are idempotent; unknown event ids are ignored.
func (s *Service) handleClipControlEnvelope(ctx context.Context, client hubClient, env envelope.Envelope,
	key []byte, peer localstore.Peer) error {
	opened, err := env.Open(key, ed25519.PublicKey(peer.IDPub))
	if err != nil {
		return s.settleUnusable(ctx, client, env.MsgID, "clipboard control verification failed")
	}
	switch env.BodyType {
	case protocol.MsgClipPin:
		msg, err := clipboard.DecodePinMessage(opened.MsgBytes)
		if err != nil {
			return s.settleUnusable(ctx, client, env.MsgID, "malformed ClipPin")
		}
		eventID, err := uuid.FromBytes(msg.EventID)
		if err != nil {
			return s.settleUnusable(ctx, client, env.MsgID, "ClipPin event id")
		}
		ev, err := s.store.SetPinned(ctx, eventID.String(), msg.Pinned)
		if err != nil && !errors.Is(err, localstore.ErrNotFound) {
			return err
		}
		if err == nil && s.onEvent != nil {
			s.onEvent(ev)
		}
	case protocol.MsgClipDelete:
		msg, err := clipboard.DecodeDeleteMessage(opened.MsgBytes)
		if err != nil {
			return s.settleUnusable(ctx, client, env.MsgID, "malformed ClipDelete")
		}
		eventID, err := uuid.FromBytes(msg.EventID)
		if err != nil {
			return s.settleUnusable(ctx, client, env.MsgID, "ClipDelete event id")
		}
		if err := s.store.DeleteEvent(ctx, eventID.String()); err != nil && !errors.Is(err, localstore.ErrNotFound) {
			return err
		}
	default:
		return s.settleUnusable(ctx, client, env.MsgID, "unknown clip control")
	}
	if s.onClipControl != nil {
		s.onClipControl()
	}
	return s.sendDeliveredAck(ctx, client, env.MsgID)
}

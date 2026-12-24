package service

import (
	"context"
	"fmt"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/notify"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// IncomingNotification is one verified NotifyPut envelope. Origin is the
// authenticated envelope sender. Callbacks run on the sync goroutine and must
// not block.
type IncomingNotification struct {
	Notification notify.Notification
	Origin       []byte
	ReceivedAtMs int64
}

// IncomingNotificationReply is one verified NotifyReply envelope. Origin is
// the peer that wrote the reply (not necessarily the notification origin).
type IncomingNotificationReply struct {
	Reply        notify.Reply
	Origin       []byte
	ReceivedAtMs int64
}

func (s *Service) handleNotificationEnvelope(ctx context.Context, client hubClient, env *envelope.Envelope, body []byte) error {
	switch env.BodyType {
	case protocol.MsgNotifyPut:
		n, err := notify.DecodeNotification(body)
		if err != nil {
			s.logger.Debug("ignoring malformed NotifyPut", "error", err)
			return nil
		}
		if s.onNotification != nil {
			s.onNotification(IncomingNotification{
				Notification: n, Origin: append([]byte(nil), env.Sender...),
				ReceivedAtMs: s.now().UnixMilli(),
			})
		}
	case protocol.MsgNotifyReply:
		r, err := notify.DecodeReply(body)
		if err != nil {
			s.logger.Debug("ignoring malformed NotifyReply", "error", err)
			return nil
		}
		if s.onNotificationReply != nil {
			s.onNotificationReply(IncomingNotificationReply{
				Reply: r, Origin: append([]byte(nil), env.Sender...),
				ReceivedAtMs: s.now().UnixMilli(),
			})
		}
	}
	_ = ctx
	_ = client
	return nil
}

// SendNotification publishes a notification mirror to all other members. It
// is a direct envelope send (not stored in the clipboard outbox): a phone that
// is offline simply does not get it. Callers get an error if no hub connection
// is currently available.
func (s *Service) SendNotification(ctx context.Context, n notify.Notification) error {
	body, err := n.Encode()
	if err != nil {
		return err
	}
	return s.sendNotificationEnvelope(ctx, body, protocol.MsgNotifyPut, nil, n.ID)
}

// SendNotificationReply sends a notification reply addressed only to the
// originating device. It returns once the envelope is written to the current
// hub connection; delivery rides the hub's normal store-and-forward queue.
func (s *Service) SendNotificationReply(ctx context.Context, notificationID, origin []byte, text string) error {
	if len(origin) != ids.DeviceIDSize {
		return fmt.Errorf("service: notification reply origin must be %d bytes", ids.DeviceIDSize)
	}
	r := notify.Reply{
		NotificationID: append([]byte(nil), notificationID...),
		Text:           text,
		SentAtMs:       s.now().UnixMilli(),
	}
	body, err := r.Encode()
	if err != nil {
		return err
	}
	return s.sendNotificationEnvelope(ctx, body, protocol.MsgNotifyReply, [][]byte{append([]byte(nil), origin...)}, notificationID)
}

func (s *Service) sendNotificationEnvelope(
	ctx context.Context, body []byte, bodyType protocol.MessageType, recipients [][]byte, threadID []byte,
) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	s.mu.Lock()
	client := s.client
	s.mu.Unlock()
	if client == nil {
		return ErrNotConnected
	}
	epoch, key, err := s.keyForSend(s.hub.GroupID)
	if err != nil {
		return err
	}
	nowMs := s.now().UnixMilli()
	msgID, err := ids.NewMsgID(nowMs)
	if err != nil {
		return fmt.Errorf("service: generate notification message id: %w", err)
	}
	header := envelope.Header{
		Version: envelope.Version, GroupID: append([]byte(nil), s.hub.GroupID...), Epoch: epoch,
		Sender: append([]byte(nil), s.identity.DeviceID...), MsgID: msgID, SentAtMs: nowMs,
		TTLMs: 0, Recipients: recipients, BodyType: bodyType,
	}
	if len(threadID) == ids.ThreadIDSize {
		header.ThreadID = append([]byte(nil), threadID...)
	}
	env, err := envelope.SealCBOR(header, key, s.identity.Ed25519Private, body, s.random)
	if err != nil {
		return err
	}
	payload, err := env.Encode()
	if err != nil {
		return err
	}
	return client.SendEnvelope(payload)
}

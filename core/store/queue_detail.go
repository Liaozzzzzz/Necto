package store

import (
	"context"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
)

// QueueRecipient is one recipient device's delivery progress for an envelope.
// The zero State is queued; expiry records still-queued rows as state 4 so
// the admin console can keep showing the final per-device outcome.
type QueueRecipient struct {
	DeviceID      string `json:"device_id"`
	Name          string `json:"name"`
	Platform      int    `json:"platform"`
	State         int    `json:"state"`
	DeliveredAtMs *int64 `json:"delivered_at_ms"`
	AckedAtMs     *int64 `json:"acked_at_ms"`
}

// QueueEvent is one entry in an envelope's delivery log. DeviceID and
// DeviceName are empty for envelope-level entries (enqueue/expiry). An
// unknown event time is represented by AtMs=0.
type QueueEvent struct {
	AtMs       int64  `json:"at_ms"`
	Kind       string `json:"kind"`
	DeviceID   string `json:"device_id,omitempty"`
	DeviceName string `json:"device_name,omitempty"`
	Detail     string `json:"detail"`
}

// QueueDetail is the per-device delivery detail behind one queue row.
type QueueDetail struct {
	Envelope   QueueItem        `json:"envelope"`
	Recipients []QueueRecipient `json:"recipients"`
	Events     []QueueEvent     `json:"events"`
}

// GetQueueDetail returns one envelope together with its per-recipient
// progress and a chronological delivery log derived from the durable
// timestamps. It never exposes body ciphertext or plaintext.
func (s *Store) GetQueueDetail(ctx context.Context, envelopeID int64) (QueueDetail, error) {
	if envelopeID <= 0 {
		return QueueDetail{}, ErrNotFound
	}
	item, err := scanQueueItem(s.db.QueryRowContext(ctx,
		queueItemSelect+` WHERE e.envelope_id = ? GROUP BY e.envelope_id`, envelopeID))
	if errors.Is(err, sql.ErrNoRows) {
		return QueueDetail{}, ErrNotFound
	}
	if err != nil {
		return QueueDetail{}, fmt.Errorf("store: get queue detail: %w", err)
	}

	rows, err := s.db.QueryContext(ctx,
		`SELECT r.device_id, COALESCE(m.name, ''), COALESCE(m.platform, 0),
		        r.state, r.delivered_at_ms, r.acked_at_ms
		   FROM envelope_recipients r
		   LEFT JOIN members m ON m.device_id = r.device_id
		  WHERE r.envelope_id = ?
		  ORDER BY m.name COLLATE NOCASE, r.device_id`, envelopeID)
	if err != nil {
		return QueueDetail{}, fmt.Errorf("store: list queue recipients: %w", err)
	}
	defer rows.Close()

	detail := QueueDetail{
		Envelope:   item,
		Recipients: make([]QueueRecipient, 0),
	}
	for rows.Next() {
		var recipient QueueRecipient
		var deviceID []byte
		var delivered, acked sql.NullInt64
		if err := rows.Scan(&deviceID, &recipient.Name, &recipient.Platform, &recipient.State,
			&delivered, &acked); err != nil {
			return QueueDetail{}, fmt.Errorf("store: scan queue recipient: %w", err)
		}
		recipient.DeviceID = hex.EncodeToString(deviceID)
		if delivered.Valid {
			v := delivered.Int64
			recipient.DeliveredAtMs = &v
		}
		if acked.Valid {
			v := acked.Int64
			recipient.AckedAtMs = &v
		}
		detail.Recipients = append(detail.Recipients, recipient)
	}
	if err := rows.Err(); err != nil {
		return QueueDetail{}, fmt.Errorf("store: list queue recipients: %w", err)
	}
	detail.Events = queueEvents(item, detail.Recipients)
	return detail, nil
}

var queueEventOrder = map[string]int{
	"queued":    0,
	"delivered": 1,
	"acked":     2,
	"rejected":  3,
	"expired":   4,
}

func queueEvents(item QueueItem, recipients []QueueRecipient) []QueueEvent {
	events := make([]QueueEvent, 0, 1+len(recipients)*2)
	events = append(events, QueueEvent{
		AtMs:   item.ReceivedAtMs,
		Kind:   "queued",
		Detail: "已写入 NAS 持久队列，等待收件设备领取",
	})
	var expiresAt int64
	if item.ExpiresAtMs != nil {
		expiresAt = *item.ExpiresAtMs
	}
	for _, recipient := range recipients {
		if recipient.DeliveredAtMs != nil {
			events = append(events, QueueEvent{
				AtMs:       *recipient.DeliveredAtMs,
				Kind:       "delivered",
				DeviceID:   recipient.DeviceID,
				DeviceName: recipient.Name,
				Detail:     "设备通过 DeliveredAck 确认收到并持久化",
			})
		}
		if recipient.AckedAtMs != nil {
			events = append(events, QueueEvent{
				AtMs:       *recipient.AckedAtMs,
				Kind:       "acked",
				DeviceID:   recipient.DeviceID,
				DeviceName: recipient.Name,
				Detail:     "设备通过应用层 ClipAck 确认已应用",
			})
		}
		switch recipient.State {
		case 3:
			events = append(events, QueueEvent{
				Kind:       "rejected",
				DeviceID:   recipient.DeviceID,
				DeviceName: recipient.Name,
				Detail:     "设备拒收该信封",
			})
		case 4:
			at := expiresAt
			if at <= 0 {
				at = item.ReceivedAtMs
			}
			events = append(events, QueueEvent{
				AtMs:       at,
				Kind:       "expired",
				DeviceID:   recipient.DeviceID,
				DeviceName: recipient.Name,
				Detail:     "信封过期，未送达该设备",
			})
		}
	}
	if item.State == 1 {
		at := expiresAt
		if at <= 0 {
			at = item.ReceivedAtMs
		}
		events = append(events, QueueEvent{
			AtMs:   at,
			Kind:   "expired",
			Detail: "TTL 到期，信封已过期",
		})
	}
	sort.SliceStable(events, func(i, j int) bool {
		if events[i].AtMs != events[j].AtMs {
			return events[i].AtMs < events[j].AtMs
		}
		if queueEventOrder[events[i].Kind] != queueEventOrder[events[j].Kind] {
			return queueEventOrder[events[i].Kind] < queueEventOrder[events[j].Kind]
		}
		return events[i].DeviceID < events[j].DeviceID
	})
	return events
}

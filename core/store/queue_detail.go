package store

import (
	"context"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"

	"github.com/liaozzzzzz/necto/core/protocol"
)

// QueueRecipientStep is one protocol-message step in a device's progress for
// a queue thread. For FileOffer/ClipPut it is a message addressed to the
// device; for FileAccept/FileDone/FileCancel it is the device's reply whose
// recipient row records whether the original sender received that reply.
type QueueRecipientStep struct {
	EnvelopeID    int64  `json:"envelope_id"`
	MessageType   int    `json:"message_type"`
	State         int    `json:"state"`
	SentAtMs      int64  `json:"sent_at_ms"`
	DeliveredAtMs *int64 `json:"delivered_at_ms"`
	AckedAtMs     *int64 `json:"acked_at_ms"`
}

// QueueRecipient is one other device's progress inside a queue thread. A
// clipboard row has one ClipPut step; a file row has the FileOffer plus the
// device's FileAccept/FileDone/FileCancel replies.
type QueueRecipient struct {
	DeviceID string               `json:"device_id"`
	Name     string               `json:"name"`
	Platform int                  `json:"platform"`
	Steps    []QueueRecipientStep `json:"steps"`
}

// QueueEvent is one entry in a thread's delivery log. DeviceID and DeviceName
// are empty for thread/envelope-level entries. An unknown event time is
// represented by AtMs=0.
type QueueEvent struct {
	AtMs        int64  `json:"at_ms"`
	Kind        string `json:"kind"`
	MessageType int    `json:"message_type"`
	DeviceID    string `json:"device_id,omitempty"`
	DeviceName  string `json:"device_name,omitempty"`
	Detail      string `json:"detail"`
}

// QueueDetail is the per-device detail behind one grouped queue row. Envelope
// is the thread's representative (first) envelope; Recipients lists the other
// devices touched by the thread; Events spans every envelope in the thread.
type QueueDetail struct {
	Envelope   QueueItem        `json:"envelope"`
	Recipients []QueueRecipient `json:"recipients"`
	Events     []QueueEvent     `json:"events"`
}

type queueRecipientRow struct {
	EnvelopeID    int64
	DeviceID      []byte
	Name          string
	Platform      int
	State         int
	DeliveredAtMs *int64
	AckedAtMs     *int64
}

// GetQueueDetail returns the whole logical thread that contains envelopeID:
// one clipboard message, or a file transfer's FileOffer/FileAccept/FileDone/
// FileCancel exchanges. envelopeID may be any envelope in the thread.
func (s *Store) GetQueueDetail(ctx context.Context, envelopeID int64) (QueueDetail, error) {
	if envelopeID <= 0 {
		return QueueDetail{}, ErrNotFound
	}
	var threadKey []byte
	err := s.db.QueryRowContext(ctx,
		`SELECT COALESCE(thread_id, msg_id) FROM envelopes WHERE envelope_id = ?`, envelopeID).Scan(&threadKey)
	if errors.Is(err, sql.ErrNoRows) {
		return QueueDetail{}, ErrNotFound
	}
	if err != nil {
		return QueueDetail{}, fmt.Errorf("store: get queue thread key: %w", err)
	}

	items, err := s.listQueueThreadEnvelopes(ctx, threadKey)
	if err != nil {
		return QueueDetail{}, err
	}
	if len(items) == 0 {
		return QueueDetail{}, ErrNotFound
	}
	rows, err := s.listQueueThreadRecipients(ctx, threadKey)
	if err != nil {
		return QueueDetail{}, err
	}
	rowsByEnvelope := make(map[int64][]queueRecipientRow)
	for _, row := range rows {
		rowsByEnvelope[row.EnvelopeID] = append(rowsByEnvelope[row.EnvelopeID], row)
	}

	detail := QueueDetail{
		Envelope:   items[0],
		Recipients: buildQueueRecipients(items, rowsByEnvelope),
	}
	if isFileQueueThread(items) {
		detail.Events = fileQueueEvents(items, rowsByEnvelope, detail.Recipients)
	} else {
		for _, item := range items {
			detail.Events = append(detail.Events, queueEvents(item, rowsByEnvelope[item.EnvelopeID])...)
		}
		sortQueueEvents(detail.Events)
	}
	return detail, nil
}

func isFileQueueThread(items []QueueItem) bool {
	for _, item := range items {
		switch protocol.MessageType(item.BodyType) {
		case protocol.MsgFileOffer, protocol.MsgFileAccept, protocol.MsgFileDone, protocol.MsgFileCancel:
			return true
		}
	}
	return false
}

// fileQueueEvents returns one logical timeline for a file thread instead of
// replaying every protocol envelope. In particular, replies from the receiver
// back to the original sender are attributed to that receiver and collapsed
// into one accept/complete/cancel operation; the sender never appears as a
// recipient delivery in a file delivery log.
func fileQueueEvents(items []QueueItem, rowsByEnvelope map[int64][]queueRecipientRow, recipients []QueueRecipient) []QueueEvent {
	events := make([]QueueEvent, 0, 2+len(recipients)*2)
	if len(items) == 0 {
		return events
	}
	root := items[0]
	for _, item := range items {
		if protocol.MessageType(item.BodyType) == protocol.MsgFileOffer {
			root = item
			break
		}
	}
	events = append(events, QueueEvent{
		AtMs: root.ReceivedAtMs, Kind: "queued", MessageType: root.BodyType,
		Detail: "已写入 NAS 持久队列，等待接收设备领取",
	})

	expiresAt := int64(0)
	if root.ExpiresAtMs != nil {
		expiresAt = *root.ExpiresAtMs
	}
	for _, row := range rowsByEnvelope[root.EnvelopeID] {
		deviceID := hex.EncodeToString(row.DeviceID)
		switch {
		case row.AckedAtMs != nil:
			events = append(events, QueueEvent{
				AtMs: *row.AckedAtMs, Kind: "acked", MessageType: root.BodyType,
				DeviceID: deviceID, DeviceName: row.Name,
				Detail: "设备已确认收到文件投递",
			})
		case row.DeliveredAtMs != nil:
			events = append(events, QueueEvent{
				AtMs: *row.DeliveredAtMs, Kind: "delivered", MessageType: root.BodyType,
				DeviceID: deviceID, DeviceName: row.Name,
				Detail: "设备已收到文件投递",
			})
		case row.State == 3:
			events = append(events, QueueEvent{
				Kind: "rejected", MessageType: root.BodyType,
				DeviceID: deviceID, DeviceName: row.Name,
				Detail: "设备拒收文件投递",
			})
		case row.State == 4:
			at := expiresAt
			if at <= 0 {
				at = root.ReceivedAtMs
			}
			events = append(events, QueueEvent{
				AtMs: at, Kind: "expired", MessageType: root.BodyType,
				DeviceID: deviceID, DeviceName: row.Name,
				Detail: "文件投递过期，未送达该设备",
			})
		}
	}
	if root.State == 1 {
		at := expiresAt
		if at <= 0 {
			at = root.ReceivedAtMs
		}
		events = append(events, QueueEvent{
			AtMs: at, Kind: "expired", MessageType: root.BodyType,
			Detail: "TTL 到期，文件投递已过期",
		})
	}

	for _, recipient := range recipients {
		if step := firstRecipientStep(recipient.Steps, protocol.MsgFileAccept); step != nil {
			at := recipientStepDeliveryTime(step)
			if at == 0 {
				continue
			}
			events = append(events, QueueEvent{
				AtMs: at, Kind: "accepted", MessageType: step.MessageType,
				DeviceID: recipient.DeviceID, DeviceName: recipient.Name,
				Detail: "设备已受理文件投递",
			})
		}
		if step := firstRecipientStep(recipient.Steps, protocol.MsgFileDone); step != nil {
			at := recipientStepDeliveryTime(step)
			if at == 0 {
				continue
			}
			events = append(events, QueueEvent{
				AtMs: at, Kind: "completed", MessageType: step.MessageType,
				DeviceID: recipient.DeviceID, DeviceName: recipient.Name,
				Detail: "设备已完成文件接收",
			})
		}
		if step := firstRecipientStep(recipient.Steps, protocol.MsgFileCancel); step != nil {
			at := recipientStepDeliveryTime(step)
			if at == 0 {
				continue
			}
			events = append(events, QueueEvent{
				AtMs: at, Kind: "cancelled", MessageType: step.MessageType,
				DeviceID: recipient.DeviceID, DeviceName: recipient.Name,
				Detail: "设备已取消文件接收",
			})
		}
	}
	sortQueueEvents(events)
	return events
}

func firstRecipientStep(steps []QueueRecipientStep, typ protocol.MessageType) *QueueRecipientStep {
	for i := range steps {
		if steps[i].MessageType == int(typ) {
			return &steps[i]
		}
	}
	return nil
}

func recipientStepDeliveryTime(step *QueueRecipientStep) int64 {
	if step == nil {
		return 0
	}
	if step.AckedAtMs != nil {
		return *step.AckedAtMs
	}
	if step.DeliveredAtMs != nil {
		return *step.DeliveredAtMs
	}
	return 0
}

func (s *Store) listQueueThreadEnvelopes(ctx context.Context, threadKey []byte) ([]QueueItem, error) {
	rows, err := s.db.QueryContext(ctx,
		queueItemSelect+`
		 WHERE COALESCE(e.thread_id, e.msg_id) = ?
		 GROUP BY e.envelope_id
		 ORDER BY e.envelope_id`, threadKey)
	if err != nil {
		return nil, fmt.Errorf("store: list queue thread envelopes: %w", err)
	}
	defer rows.Close()
	items := make([]QueueItem, 0, 2)
	for rows.Next() {
		item, err := scanQueueItem(rows)
		if err != nil {
			return nil, fmt.Errorf("store: scan queue thread envelope: %w", err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list queue thread envelopes: %w", err)
	}
	return items, nil
}

func (s *Store) listQueueThreadRecipients(ctx context.Context, threadKey []byte) ([]queueRecipientRow, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT r.envelope_id, r.device_id, COALESCE(m.name, ''), COALESCE(m.platform, 0),
		        r.state, r.delivered_at_ms, r.acked_at_ms
		   FROM envelope_recipients r
		   LEFT JOIN members m ON m.device_id = r.device_id
		  WHERE r.envelope_id IN (
		        SELECT envelope_id FROM envelopes
		         WHERE COALESCE(thread_id, msg_id) = ?)
		  ORDER BY r.envelope_id, m.name COLLATE NOCASE, r.device_id`, threadKey)
	if err != nil {
		return nil, fmt.Errorf("store: list queue thread recipients: %w", err)
	}
	defer rows.Close()
	out := make([]queueRecipientRow, 0)
	for rows.Next() {
		var row queueRecipientRow
		var delivered, acked sql.NullInt64
		if err := rows.Scan(&row.EnvelopeID, &row.DeviceID, &row.Name, &row.Platform,
			&row.State, &delivered, &acked); err != nil {
			return nil, fmt.Errorf("store: scan queue thread recipient: %w", err)
		}
		if delivered.Valid {
			v := delivered.Int64
			row.DeliveredAtMs = &v
		}
		if acked.Valid {
			v := acked.Int64
			row.AckedAtMs = &v
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list queue thread recipients: %w", err)
	}
	return out, nil
}

func buildQueueRecipients(items []QueueItem, rowsByEnvelope map[int64][]queueRecipientRow) []QueueRecipient {
	root := items[0]
	rootRows := rowsByEnvelope[root.EnvelopeID]
	out := make([]QueueRecipient, 0, len(rootRows))
	index := make(map[string]int, len(rootRows))
	for _, row := range rootRows {
		deviceID := hex.EncodeToString(row.DeviceID)
		if _, exists := index[deviceID]; exists {
			continue
		}
		index[deviceID] = len(out)
		out = append(out, QueueRecipient{
			DeviceID: deviceID, Name: row.Name, Platform: row.Platform,
			Steps: make([]QueueRecipientStep, 0, 3),
		})
	}

	for _, item := range items {
		rows := rowsByEnvelope[item.EnvelopeID]
		for _, row := range rows {
			if i, ok := index[hex.EncodeToString(row.DeviceID)]; ok {
				out[i].Steps = append(out[i].Steps, recipientStep(item, row))
			}
		}
		// FileAccept/FileDone/FileCancel are sent by the recipient device back
		// to the original sender. Attach that reply to the sending device's
		// progress, using the row for the sender as its delivery state.
		if i, ok := index[item.Sender]; ok && len(rows) > 0 {
			row := rows[0]
			for _, candidate := range rows {
				if hex.EncodeToString(candidate.DeviceID) == root.Sender {
					row = candidate
					break
				}
			}
			out[i].Steps = append(out[i].Steps, recipientStep(item, row))
		}
	}
	return out
}

func recipientStep(item QueueItem, row queueRecipientRow) QueueRecipientStep {
	return QueueRecipientStep{
		EnvelopeID: item.EnvelopeID, MessageType: item.BodyType, State: row.State,
		SentAtMs: item.SentAtMs, DeliveredAtMs: row.DeliveredAtMs, AckedAtMs: row.AckedAtMs,
	}
}

var queueEventOrder = map[string]int{
	"queued":    0,
	"delivered": 1,
	"acked":     2,
	"accepted":  3,
	"completed": 4,
	"cancelled": 5,
	"rejected":  6,
	"expired":   7,
}

func queueEvents(item QueueItem, rows []queueRecipientRow) []QueueEvent {
	events := make([]QueueEvent, 0, 1+len(rows)*2)
	events = append(events, QueueEvent{
		AtMs: item.ReceivedAtMs, Kind: "queued", MessageType: item.BodyType,
		Detail: "已写入 NAS 持久队列，等待收件设备领取",
	})
	expiresAt := int64(0)
	if item.ExpiresAtMs != nil {
		expiresAt = *item.ExpiresAtMs
	}
	for _, row := range rows {
		deviceID := hex.EncodeToString(row.DeviceID)
		if row.DeliveredAtMs != nil {
			events = append(events, QueueEvent{
				AtMs: *row.DeliveredAtMs, Kind: "delivered", MessageType: item.BodyType,
				DeviceID: deviceID, DeviceName: row.Name,
				Detail: "设备通过 DeliveredAck 确认收到并持久化",
			})
		}
		if row.AckedAtMs != nil {
			events = append(events, QueueEvent{
				AtMs: *row.AckedAtMs, Kind: "acked", MessageType: item.BodyType,
				DeviceID: deviceID, DeviceName: row.Name,
				Detail: "设备通过应用层 ClipAck 确认已应用",
			})
		}
		switch row.State {
		case 3:
			events = append(events, QueueEvent{
				Kind: "rejected", MessageType: item.BodyType,
				DeviceID: deviceID, DeviceName: row.Name,
				Detail: "设备拒收该信封",
			})
		case 4:
			at := expiresAt
			if at <= 0 {
				at = item.ReceivedAtMs
			}
			events = append(events, QueueEvent{
				AtMs: at, Kind: "expired", MessageType: item.BodyType,
				DeviceID: deviceID, DeviceName: row.Name,
				Detail: "信封过期，未送达该设备",
			})
		}
	}
	if item.State == 1 {
		at := expiresAt
		if at <= 0 {
			at = item.ReceivedAtMs
		}
		events = append(events, QueueEvent{
			AtMs: at, Kind: "expired", MessageType: item.BodyType,
			Detail: "TTL 到期，信封已过期",
		})
	}
	sortQueueEvents(events)
	return events
}

func sortQueueEvents(events []QueueEvent) {
	sort.SliceStable(events, func(i, j int) bool {
		if events[i].AtMs != events[j].AtMs {
			return events[i].AtMs < events[j].AtMs
		}
		if queueEventOrder[events[i].Kind] != queueEventOrder[events[j].Kind] {
			return queueEventOrder[events[i].Kind] < queueEventOrder[events[j].Kind]
		}
		if events[i].MessageType != events[j].MessageType {
			return events[i].MessageType < events[j].MessageType
		}
		return events[i].DeviceID < events[j].DeviceID
	})
}

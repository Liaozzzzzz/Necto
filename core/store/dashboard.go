package store

import (
	"context"
	"database/sql"
	"encoding/hex"
	"fmt"
	"strings"
)

// Device is a decoded member row. DeviceID is hex encoded for the JSON API.
type Device struct {
	DeviceID     string `json:"device_id"`
	Name         string `json:"name"`
	Platform     int    `json:"platform"`
	Capabilities uint64 `json:"capabilities"`
	JoinedAtMs   int64  `json:"joined_at_ms"`
	LastSeenMs   *int64 `json:"last_seen_ms"`
	State        int    `json:"state"`
	RevokedAtMs  *int64 `json:"revoked_at_ms"`
	Online       bool   `json:"online"`
}

// QueueSummary contains no message bodies or sender-selected fields.
type QueueSummary struct {
	Pending          int64 `json:"pending"`
	Delivered        int64 `json:"delivered"`
	Acked            int64 `json:"acked"`
	Rejected         int64 `json:"rejected"`
	ActiveEnvelopes  int64 `json:"active_envelopes"`
	ExpiredEnvelopes int64 `json:"expired_envelopes"`
	TotalEnvelopes   int64 `json:"total_envelopes"`
}

type StorageSummary struct {
	UsedBytes     int64 `json:"used_bytes"`
	QuotaBytes    int64 `json:"quota_bytes"`
	ChunkBytes    int64 `json:"chunk_bytes"`
	ChunkCount    int64 `json:"chunk_count"`
	EnvelopeBytes int64 `json:"envelope_bytes"`
	EnvelopeCount int64 `json:"envelope_count"`
}

type DeviceSummary struct {
	Total   int64 `json:"total"`
	Active  int64 `json:"active"`
	Online  int64 `json:"online"`
	Revoked int64 `json:"revoked"`
	Web     int64 `json:"web"`
}

type AuditSummary struct {
	Last24h int64 `json:"last_24h"`
}

type Overview struct {
	Queue   QueueSummary   `json:"queue"`
	Storage StorageSummary `json:"storage"`
	Devices DeviceSummary  `json:"devices"`
	Audit   AuditSummary   `json:"audit"`
}

// Overview computes the dashboard aggregates. onlineCutoffMs is now minus the
// configured devices_online_ttl_s.
func (s *Store) Overview(ctx context.Context, nowMs, onlineCutoffMs, quotaBytes int64) (Overview, error) {
	var o Overview
	var pending, delivered, acked, rejected sql.NullInt64
	if err := s.db.QueryRowContext(ctx,
		`SELECT
		   COALESCE(SUM(CASE WHEN r.state = 0 THEN 1 ELSE 0 END), 0),
		   COALESCE(SUM(CASE WHEN r.state = 1 THEN 1 ELSE 0 END), 0),
		   COALESCE(SUM(CASE WHEN r.state = 2 THEN 1 ELSE 0 END), 0),
		   COALESCE(SUM(CASE WHEN r.state = 3 THEN 1 ELSE 0 END), 0)
		 FROM envelope_recipients r
		 JOIN envelopes e ON e.envelope_id = r.envelope_id
		 JOIN (SELECT MIN(envelope_id) AS envelope_id FROM envelopes
		        GROUP BY COALESCE(thread_id, msg_id)) qr ON qr.envelope_id = e.envelope_id
		 WHERE e.state = 0`).Scan(&pending, &delivered, &acked, &rejected); err != nil {
		return o, fmt.Errorf("store: queue overview: %w", err)
	}
	o.Queue.Pending, o.Queue.Delivered, o.Queue.Acked, o.Queue.Rejected =
		pending.Int64, delivered.Int64, acked.Int64, rejected.Int64
	if err := s.db.QueryRowContext(ctx,
		`SELECT
		   COALESCE(SUM(CASE WHEN e.state = 0 THEN 1 ELSE 0 END), 0),
		   COALESCE(SUM(CASE WHEN e.state = 1 THEN 1 ELSE 0 END), 0),
		   COUNT(*)
		 FROM envelopes e
		 JOIN (SELECT MIN(envelope_id) AS envelope_id FROM envelopes
		        GROUP BY COALESCE(thread_id, msg_id)) qr ON qr.envelope_id = e.envelope_id`).Scan(&o.Queue.ActiveEnvelopes, &o.Queue.ExpiredEnvelopes, &o.Queue.TotalEnvelopes); err != nil {
		return o, fmt.Errorf("store: envelope overview: %w", err)
	}
	if err := s.db.QueryRowContext(ctx,
		"SELECT COALESCE(SUM(cipher_len), 0), COUNT(*) FROM chunks").Scan(&o.Storage.ChunkBytes, &o.Storage.ChunkCount); err != nil {
		return o, fmt.Errorf("store: chunk overview: %w", err)
	}
	if err := s.db.QueryRowContext(ctx,
		"SELECT COALESCE(SUM(body_len), 0), COUNT(*) FROM envelopes").Scan(&o.Storage.EnvelopeBytes, &o.Storage.EnvelopeCount); err != nil {
		return o, fmt.Errorf("store: envelope bytes overview: %w", err)
	}
	o.Storage.QuotaBytes = quotaBytes
	o.Storage.UsedBytes = o.Storage.ChunkBytes + o.Storage.EnvelopeBytes

	var total, active, online, revoked, web int64
	if err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*),
		        COALESCE(SUM(CASE WHEN state = 0 THEN 1 ELSE 0 END), 0),
		        COALESCE(SUM(CASE WHEN state = 0 AND last_seen_ms IS NOT NULL AND last_seen_ms >= ? THEN 1 ELSE 0 END), 0),
		        COALESCE(SUM(CASE WHEN state = 1 THEN 1 ELSE 0 END), 0),
		        COALESCE(SUM(CASE WHEN state = 0 AND platform = 5 THEN 1 ELSE 0 END), 0)
		   FROM members`, onlineCutoffMs).Scan(&total, &active, &online, &revoked, &web); err != nil {
		return o, fmt.Errorf("store: device overview: %w", err)
	}
	o.Devices = DeviceSummary{Total: total, Active: active, Online: online, Revoked: revoked, Web: web}
	if err := s.db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM audit_log WHERE ts_ms >= ?", nowMs-24*60*60*1000).Scan(&o.Audit.Last24h); err != nil {
		return o, fmt.Errorf("store: audit overview: %w", err)
	}
	return o, nil
}

// ListDevices returns every member including revoked rows. Online is computed
// from the heartbeat window, not trusted from client input.
func (s *Store) ListDevices(ctx context.Context, onlineCutoffMs int64) ([]Device, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT device_id, name, platform, capabilities, joined_at_ms, last_seen_ms, state, revoked_at_ms
		   FROM members
		  ORDER BY CASE WHEN state = 0 THEN 0 ELSE 1 END, name COLLATE NOCASE, device_id`)
	if err != nil {
		return nil, fmt.Errorf("store: list devices: %w", err)
	}
	defer rows.Close()
	out := make([]Device, 0)
	for rows.Next() {
		var d Device
		var id []byte
		var lastSeen, revokedAt sql.NullInt64
		if err := rows.Scan(&id, &d.Name, &d.Platform, &d.Capabilities, &d.JoinedAtMs,
			&lastSeen, &d.State, &revokedAt); err != nil {
			return nil, fmt.Errorf("store: scan device: %w", err)
		}
		d.DeviceID = hex.EncodeToString(id)
		if lastSeen.Valid {
			v := lastSeen.Int64
			d.LastSeenMs = &v
			d.Online = d.State == 0 && v >= onlineCutoffMs
		}
		if revokedAt.Valid {
			v := revokedAt.Int64
			d.RevokedAtMs = &v
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// QueueItem is an envelope summary for the admin console. It never includes
// body ciphertext or plaintext.
type QueueItem struct {
	EnvelopeID     int64  `json:"envelope_id"`
	ThreadID       string `json:"thread_id"`
	EnvelopeCount  int64  `json:"envelope_count"`
	MsgID          string `json:"msg_id"`
	Sender         string `json:"sender"`
	SenderName     string `json:"sender_name"`
	Epoch          int64  `json:"epoch"`
	BodyType       int    `json:"body_type"`
	State          int    `json:"state"`
	SentAtMs       int64  `json:"sent_at_ms"`
	ExpiresAtMs    *int64 `json:"expires_at_ms"`
	ReceivedAtMs   int64  `json:"received_at_ms"`
	BodyLen        int64  `json:"body_len"`
	RecipientCount int64  `json:"recipient_count"`
	Queued         int64  `json:"queued"`
	Delivered      int64  `json:"delivered"`
	Acked          int64  `json:"acked"`
	Rejected       int64  `json:"rejected"`
}

type QueuePage struct {
	Items        []QueueItem `json:"items"`
	NextBeforeID *int64      `json:"next_before_id"`
}

const queueItemSelect = `SELECT e.envelope_id, COALESCE(e.thread_id, e.msg_id),
	                 (SELECT COUNT(*) FROM envelopes e2
	                   WHERE COALESCE(e2.thread_id, e2.msg_id) = COALESCE(e.thread_id, e.msg_id)),
	                 e.msg_id, e.sender, COALESCE(m.name, ''), e.epoch, e.body_type, e.state,
	                 e.sent_at_ms, e.expires_at_ms, e.received_at_ms, e.body_len,
	                 COUNT(r.device_id),
	                 COALESCE(SUM(CASE WHEN r.state = 0 THEN 1 ELSE 0 END), 0),
	                 COALESCE(SUM(CASE WHEN r.state = 1 THEN 1 ELSE 0 END), 0),
	                 COALESCE(SUM(CASE WHEN r.state = 2 THEN 1 ELSE 0 END), 0),
	                 COALESCE(SUM(CASE WHEN r.state = 3 THEN 1 ELSE 0 END), 0)
	            FROM envelopes e
	            LEFT JOIN members m ON m.device_id = e.sender
	            LEFT JOIN envelope_recipients r ON r.envelope_id = e.envelope_id`

func scanQueueItem(row rowScanner) (QueueItem, error) {
	var item QueueItem
	var threadKey, msgID, sender []byte
	var expires sql.NullInt64
	if err := row.Scan(&item.EnvelopeID, &threadKey, &item.EnvelopeCount, &msgID, &sender,
		&item.SenderName, &item.Epoch, &item.BodyType, &item.State, &item.SentAtMs,
		&expires, &item.ReceivedAtMs, &item.BodyLen, &item.RecipientCount, &item.Queued,
		&item.Delivered, &item.Acked, &item.Rejected); err != nil {
		return QueueItem{}, err
	}
	item.ThreadID = hex.EncodeToString(threadKey)
	item.MsgID = hex.EncodeToString(msgID)
	item.Sender = hex.EncodeToString(sender)
	if expires.Valid {
		v := expires.Int64
		item.ExpiresAtMs = &v
	}
	return item, nil
}

// ListQueue returns envelopes newest first and supports a simple before-ID
// cursor. limit is clamped by the caller.
func (s *Store) ListQueue(ctx context.Context, limit int, beforeID int64) (QueuePage, error) {
	query := queueItemSelect + `
	            WHERE e.envelope_id = (SELECT MIN(e2.envelope_id) FROM envelopes e2
	                                    WHERE COALESCE(e2.thread_id, e2.msg_id) = COALESCE(e.thread_id, e.msg_id))`
	args := make([]any, 0, 2)
	if beforeID > 0 {
		query += " AND e.envelope_id < ?"
		args = append(args, beforeID)
	}
	query += ` GROUP BY e.envelope_id
	           ORDER BY e.envelope_id DESC
	           LIMIT ?`
	args = append(args, limit+1)
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return QueuePage{}, fmt.Errorf("store: list queue: %w", err)
	}
	defer rows.Close()
	page := QueuePage{Items: make([]QueueItem, 0, limit)}
	for rows.Next() {
		item, err := scanQueueItem(rows)
		if err != nil {
			return QueuePage{}, fmt.Errorf("store: scan queue: %w", err)
		}
		if len(page.Items) >= limit {
			cursor := page.Items[len(page.Items)-1].EnvelopeID
			page.NextBeforeID = &cursor
			break
		}
		page.Items = append(page.Items, item)
	}
	return page, rows.Err()
}

// AuditEntry is one redacted audit row.
type AuditEntry struct {
	ID     int64  `json:"id"`
	TsMs   int64  `json:"ts_ms"`
	Actor  string `json:"actor"`
	Action string `json:"action"`
	Target string `json:"target"`
	Result string `json:"result"`
	Detail string `json:"detail"`
}

type AuditPage struct {
	Items        []AuditEntry `json:"items"`
	NextBeforeID *int64       `json:"next_before_id"`
}

// ListAudit returns newest-first audit rows with optional ID cursor and exact
// action filter.
func (s *Store) ListAudit(ctx context.Context, limit int, beforeID int64, action string) (AuditPage, error) {
	query := `SELECT id, ts_ms, COALESCE(lower(hex(actor)), ''), action,
	                 COALESCE(target, ''), COALESCE(result, ''), COALESCE(detail, '')
	            FROM audit_log`
	clauses := make([]string, 0, 2)
	args := make([]any, 0, 3)
	if beforeID > 0 {
		clauses = append(clauses, "id < ?")
		args = append(args, beforeID)
	}
	if action != "" {
		clauses = append(clauses, "action = ?")
		args = append(args, action)
	}
	if len(clauses) > 0 {
		query += " WHERE " + strings.Join(clauses, " AND ")
	}
	query += " ORDER BY id DESC LIMIT ?"
	args = append(args, limit+1)
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return AuditPage{}, fmt.Errorf("store: list audit: %w", err)
	}
	defer rows.Close()
	page := AuditPage{Items: make([]AuditEntry, 0, limit)}
	for rows.Next() {
		var entry AuditEntry
		if err := rows.Scan(&entry.ID, &entry.TsMs, &entry.Actor, &entry.Action,
			&entry.Target, &entry.Result, &entry.Detail); err != nil {
			return AuditPage{}, fmt.Errorf("store: scan audit: %w", err)
		}
		if len(page.Items) >= limit {
			cursor := page.Items[len(page.Items)-1].ID
			page.NextBeforeID = &cursor
			break
		}
		page.Items = append(page.Items, entry)
	}
	return page, rows.Err()
}

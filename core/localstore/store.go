// Package localstore owns the device-local necto.db used by the desktop app.
//
// The NAS hub database (core/store, hub.db) has a different schema and trust
// boundary. This package deliberately does not share it. Today it persists the
// local clipboard history and the small amount of device-local state the Wails
// shell needs (identity seed, sequence, pause state).
package localstore

import (
	"context"
	"crypto/rand"
	"database/sql"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/sqlmigrate"
	sqlite "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrations embed.FS

const schemaVersion = 4

// ErrNotFound is returned when an event does not exist.
var ErrNotFound = errors.New("localstore: not found")

// Store is a serialized access layer over the device-local SQLite database.
type Store struct {
	db     *sql.DB
	path   string
	mu     sync.Mutex
	closed bool
}

// Event is the metadata for one clipboard capture (a "copy"). Text is omitted
// from list results; use GetEvent to retrieve the full content.
type Event struct {
	ID            string `json:"id"`
	Kind          int    `json:"kind"`
	Preview       string `json:"preview"`
	SizeBytes     int64  `json:"size_bytes"`
	CreatedAtMs   int64  `json:"created_at_ms"`
	ReceivedAtMs  int64  `json:"received_at_ms"`
	Pinned        bool   `json:"pinned"`
	ApplyState    int    `json:"apply_state"`
	AppliedAtMs   int64  `json:"applied_at_ms"`
	Origin        string `json:"origin"`
	OriginID      string `json:"origin_id"`
	Seq           uint64 `json:"seq"`
	Sensitive     bool   `json:"sensitive"`
	SensitiveRule string `json:"sensitive_rule,omitempty"`
	DegradedFrom  int    `json:"degraded_from,omitempty"`
	// SentByUser records an explicit SendText / CaptureCurrentClipboard /
	// ShareEvent. Automatic clipboard captures stay false so the content list
	// can tell "sent" apart from "local".
	SentByUser bool `json:"sent_by_user,omitempty"`
	// SentToDevice is derived from the delivery ledger: this event has at
	// least one recipient row, so it was addressed to another device.
	SentToDevice bool `json:"sent_to_device,omitempty"`
}

// EventDetail is an Event plus its full plaintext content.
type EventDetail struct {
	Event
	Text string `json:"text"`
}

// HistoryQuery filters and paginates local clipboard history.
type HistoryQuery struct {
	Query      string `json:"query"`
	Limit      int    `json:"limit"`
	BeforeMs   int64  `json:"before_ms"`
	PinnedOnly bool   `json:"pinned_only"`
	// Kind filters one clipboard kind; nil means all kinds.
	Kind *int `json:"kind,omitempty"`
	// Origin is a 32-char lowercase hex device id, or empty for all devices.
	Origin string `json:"origin,omitempty"`
	// SinceMs/UntilMs filter on received_at_ms (inclusive bounds).
	SinceMs          int64 `json:"since_ms,omitempty"`
	UntilMs          int64 `json:"until_ms,omitempty"`
	ExcludeSensitive bool  `json:"exclude_sensitive,omitempty"`
}

// ContentFlags are the local sensitivity/degradation markers stored with a
// clipboard content row and exposed on its event views.
type ContentFlags struct {
	Sensitive     bool
	SensitiveRule string
	// DegradedFrom is the richer protocol kind this content was downgraded
	// from, or 0 when the content was captured in its native kind.
	DegradedFrom int
}

// Counts summarizes local history without exposing any content.
type Counts struct {
	Total       int64 `json:"total"`
	Pinned      int64 `json:"pinned"`
	Text        int64 `json:"text"`
	Today       int64 `json:"today"`
	TodayText   int64 `json:"today_text"`
	LastCapture int64 `json:"last_capture_ms"`
}

// Open opens necto.db at path, creating the current schema when the file is empty.
// Transient SQLITE_CANTOPEN failures are retried briefly (see
// isTransientOpenError) so a momentary external file hold does not brick a
// launch; a dev-mode restart racing an antivirus inspection is the common
// Windows case.
func Open(ctx context.Context, path string) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("localstore: database path is empty")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("localstore: resolve database path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o700); err != nil {
		return nil, fmt.Errorf("localstore: create data directory: %w", err)
	}
	_ = os.Chmod(filepath.Dir(abs), 0o700)

	q := url.Values{}
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "synchronous(FULL)")
	q.Set("_txlock", "immediate")
	escapedPath := (&url.URL{Path: filepath.ToSlash(abs)}).EscapedPath()
	dsn := "file:" + escapedPath + "?" + q.Encode()

	var last error
	for attempt := 0; attempt < openRetries; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return nil, last
			case <-time.After(openRetryDelay):
			}
		}
		st, retryable, err := openAttempt(ctx, dsn, abs)
		if err == nil {
			return st, nil
		}
		last = err
		if !retryable {
			return nil, err
		}
	}
	return nil, last
}

const (
	// ~2.8s total wait, inside the 10s desktop startup context.
	openRetries    = 8
	openRetryDelay = 400 * time.Millisecond
)

// isTransientOpenError reports SQLITE_CANTOPEN. On Windows an external agent
// (e.g. antivirus inspecting files a just-killed process touched) can hold
// the database and its WAL sidecars briefly without sharing, and CreateFile
// answers ERROR_ACCESS_DENIED for a few seconds.
func isTransientOpenError(err error) bool {
	var sqErr *sqlite.Error
	return errors.As(err, &sqErr) && sqErr.Code()&0xff == 14 // SQLITE_CANTOPEN
}

func openAttempt(ctx context.Context, dsn, abs string) (*Store, bool, error) {
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, false, fmt.Errorf("localstore: open database: %w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	db.SetConnMaxLifetime(0)
	db.SetConnMaxIdleTime(0)

	s := &Store{db: db, path: abs}
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, isTransientOpenError(err), fmt.Errorf("localstore: ping database: %w", err)
	}
	if err := sqlmigrate.Apply(ctx, s.db, migrations, "localstore"); err != nil {
		_ = db.Close()
		return nil, isTransientOpenError(err), err
	}
	// The history contains clipboard plaintext. The directory is already 0700;
	// this is defense in depth for platforms that honor file modes.
	_ = os.Chmod(abs, 0o600)
	return s, false, nil
}

// Path returns the absolute database path.
func (s *Store) Path() string { return s.path }

// SchemaVersion returns PRAGMA user_version.
func (s *Store) SchemaVersion(ctx context.Context) (int, error) {
	var v int
	err := s.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&v)
	return v, err
}

// GetMeta returns a meta value and whether it exists.
func (s *Store) GetMeta(ctx context.Context, key string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getMetaLocked(ctx, key)
}

func (s *Store) getMetaLocked(ctx context.Context, key string) (string, bool, error) {
	var value string
	err := s.db.QueryRowContext(ctx, "SELECT value FROM meta WHERE key = ?", key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("localstore: get meta %q: %w", key, err)
	}
	return value, true, nil
}

// SetMeta inserts or replaces a meta value.
func (s *Store) SetMeta(ctx context.Context, key, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.ExecContext(ctx,
		"INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
		key, value)
	if err != nil {
		return fmt.Errorf("localstore: set meta %q: %w", key, err)
	}
	return nil
}

// EnsureDeviceID returns the stable local device identifier, generating a
// random one on first use. The returned value is lowercase hex (32 characters).
//
// This random fallback is for the local-only clipboard shell. Once the device
// identity exists, callers must use BindDeviceID first so the local origin is
// the protocol DeviceId derived from the Ed25519 key; EnsureDeviceID then
// reads the bound value.
func (s *Store) EnsureDeviceID(ctx context.Context) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id, ok, err := s.getMetaLocked(ctx, "device_id"); err != nil {
		return "", err
	} else if ok && id != "" {
		return id, nil
	}
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("localstore: generate device id: %w", err)
	}
	id := hex.EncodeToString(raw)
	if _, err := s.db.ExecContext(ctx,
		"INSERT INTO meta(key,value) VALUES ('device_id',?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", id); err != nil {
		return "", fmt.Errorf("localstore: store device id: %w", err)
	}
	return id, nil
}

func contentID(kind int, inline []byte) []byte {
	if protocol.ClipKind(kind) == protocol.KindFileList {
		// kind=4 content_id is the BLAKE3 of the canonical file-list manifest
		// (the same value as its blob id), not the normal kind-prefixed hash.
		return ids.BlobID(inline)
	}
	return ids.ContentID(uint8(kind), inline)
}

// TextContentID returns the necto/1 protocol ContentId for UTF-8 text.
func TextContentID(text string) []byte {
	return ids.ContentID(uint8(protocol.KindText), []byte(text))
}

// Preview returns a compact, single-line excerpt. Full content is never logged
// or embedded in notifications; this value is only for the local history UI.
func Preview(text string, limit int) string {
	if limit <= 0 {
		limit = 180
	}
	var b strings.Builder
	space := false
	count := 0
	for _, r := range text {
		if r == '\n' || r == '\r' || r == '\t' || r == ' ' {
			space = b.Len() > 0
			continue
		}
		if space {
			b.WriteByte(' ')
			count++
			space = false
		}
		if count >= limit {
			break
		}
		b.WriteRune(r)
		count++
	}
	out := strings.TrimSpace(b.String())
	if count < len([]rune(text)) && count >= limit {
		out = strings.TrimSpace(out) + "…"
	}
	return out
}

// InsertText stores one clipboard capture. Every capture gets a new event,
// even when its content is identical to an earlier event. Content metadata is
// deduplicated by content_id.
func (s *Store) InsertText(ctx context.Context, text string, nowMs int64) (Event, error) {
	return s.InsertTextWithFlags(ctx, text, nowMs, ContentFlags{})
}

// InsertTextWithFlags stores one local text capture with sensitivity and
// degradation metadata.
func (s *Store) InsertTextWithFlags(ctx context.Context, text string, nowMs int64, flags ContentFlags) (Event, error) {
	if text == "" {
		return Event{}, errors.New("localstore: empty clipboard text")
	}
	return s.InsertContentWithFlags(ctx, int(protocol.KindText), []byte(text), Preview(text, 180), nowMs, flags)
}

// InsertContent stores one local clipboard capture with an arbitrary protocol
// kind and inline payload (text, HTML, RTF or PNG). Every capture gets a new
// event id/seq; content rows are deduplicated by (kind, payload).
func (s *Store) InsertContent(ctx context.Context, kind int, payload []byte, preview string, nowMs int64) (Event, error) {
	return s.InsertContentWithFlags(ctx, kind, payload, preview, nowMs, ContentFlags{})
}

// InsertContentWithFlags stores one local clipboard capture with sensitivity
// and degradation metadata. Sensitive content stays in the local database but
// is excluded from the FTS index.
func (s *Store) InsertContentWithFlags(ctx context.Context, kind int, payload []byte, preview string, nowMs int64, flags ContentFlags) (Event, error) {
	if kind < int(protocol.KindText) || kind > int(protocol.KindBinary) {
		return Event{}, fmt.Errorf("localstore: unknown clipboard kind %d", kind)
	}
	if len(payload) == 0 {
		return Event{}, errors.New("localstore: empty clipboard content")
	}
	if flags.DegradedFrom < 0 || flags.DegradedFrom > int(protocol.KindBinary) {
		return Event{}, fmt.Errorf("localstore: invalid degraded_from %d", flags.DegradedFrom)
	}
	inline := append([]byte(nil), payload...)
	if preview == "" {
		preview = defaultContentPreview(kind)
	}
	preview = Preview(preview, 180)
	if nowMs <= 0 {
		nowMs = time.Now().UnixMilli()
	}
	cid := contentID(kind, inline)
	eventID, err := uuid.NewV7()
	if err != nil {
		return Event{}, fmt.Errorf("localstore: generate event id: %w", err)
	}
	evBytes := eventID[:]
	originID, err := ids.RandomID(ids.GroupIDSize)
	if err != nil {
		return Event{}, fmt.Errorf("localstore: generate origin id: %w", err)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return Event{}, errors.New("localstore: store is closed")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Event{}, fmt.Errorf("localstore: begin insert: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	originHex, ok, err := metaLockedTx(ctx, tx, "device_id")
	if err != nil {
		return Event{}, err
	}
	if !ok || originHex == "" {
		return Event{}, errors.New("localstore: device id is not initialized")
	}
	origin, err := hex.DecodeString(originHex)
	if err != nil {
		return Event{}, fmt.Errorf("localstore: invalid stored device id: %w", err)
	}
	seqText, _, err := metaLockedTx(ctx, tx, "seq.next")
	if err != nil {
		return Event{}, err
	}
	var seq uint64
	if seqText != "" {
		if seq, err = strconv.ParseUint(seqText, 10, 64); err != nil {
			return Event{}, fmt.Errorf("localstore: invalid seq.next: %w", err)
		}
	}
	seq++
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO clip_contents(content_id,kind,size_bytes,inline,preview,created_at_ms,last_used_ms,
		                           sensitive,sensitive_rule,degraded_from)
		 VALUES (?,?,?,?,?,?,?,?,?,?)
		 ON CONFLICT(content_id) DO UPDATE SET
		   kind=excluded.kind, size_bytes=excluded.size_bytes, inline=excluded.inline,
		   preview=excluded.preview, last_used_ms=excluded.last_used_ms,
		   sensitive=excluded.sensitive, sensitive_rule=excluded.sensitive_rule,
		   degraded_from=excluded.degraded_from`,
		cid, kind, int64(len(inline)), inline, preview, nowMs, nowMs,
		boolIntStore(flags.Sensitive), flags.SensitiveRule, flags.DegradedFrom); err != nil {
		return Event{}, fmt.Errorf("localstore: upsert content: %w", err)
	}
	if err := syncContentFTS(ctx, tx, cid, kind, inline, flags.Sensitive); err != nil {
		return Event{}, err
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO clip_events(event_id,origin,origin_device,origin_id,seq,content_id,kind,created_at_ms,received_at_ms,pinned,preview)
		 VALUES (?,?,?,?,?,?,?,?,?,0,?)`,
		evBytes, origin, origin, originID, seq, cid, kind, nowMs, nowMs, preview); err != nil {
		return Event{}, fmt.Errorf("localstore: insert event: %w", err)
	}
	if err := createItemTx(ctx, tx, Item{
		OriginDevice: origin, OriginID: originID, EventID: evBytes, ContentID: cid, CreatedAtMs: nowMs,
	}); err != nil {
		return Event{}, fmt.Errorf("localstore: create local item: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		"INSERT INTO meta(key,value) VALUES ('seq.next',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
		strconv.FormatUint(seq, 10)); err != nil {
		return Event{}, fmt.Errorf("localstore: advance sequence: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Event{}, fmt.Errorf("localstore: commit insert: %w", err)
	}
	return Event{
		ID:           eventID.String(),
		Kind:         kind,
		Preview:      preview,
		SizeBytes:    int64(len(inline)),
		CreatedAtMs:  nowMs,
		ReceivedAtMs: nowMs,
		Origin:       originHex,
		OriginID:     hex.EncodeToString(originID),
		Seq:          seq,
		Sensitive:    flags.Sensitive, SensitiveRule: flags.SensitiveRule, DegradedFrom: flags.DegradedFrom,
	}, nil
}

func boolIntStore(v bool) int {
	if v {
		return 1
	}
	return 0
}

func defaultContentPreview(kind int) string {
	switch protocol.ClipKind(kind) {
	case protocol.KindHTML:
		return "HTML"
	case protocol.KindRTF:
		return "RTF"
	case protocol.KindImagePNG:
		return "PNG 图片"
	case protocol.KindFileList:
		return "文件列表"
	case protocol.KindText:
		return "文本"
	case protocol.KindBinary:
		return "二进制内容"
	default:
		return "剪贴板内容"
	}
}

func metaLockedTx(ctx context.Context, tx *sql.Tx, key string) (string, bool, error) {
	var value string
	err := tx.QueryRowContext(ctx, "SELECT value FROM meta WHERE key = ?", key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("localstore: get meta %q: %w", key, err)
	}
	return value, true, nil
}

const eventColumns = `e.event_id, e.kind, e.preview, c.size_bytes, e.created_at_ms, e.received_at_ms,
	e.pinned, e.apply_state, COALESCE(e.applied_at_ms, 0), e.origin, e.origin_id, e.seq,
	c.sensitive, c.sensitive_rule, c.degraded_from, e.sent_by_user,
	EXISTS (SELECT 1 FROM deliveries d WHERE d.event_id = e.event_id)`

func scanEvent(scanner interface{ Scan(...any) error }) (Event, error) {
	var (
		eventID      []byte
		origin       []byte
		originID     []byte
		ev           Event
		pinned       int
		sensitive    int
		seq          int64
		sentByUser   int
		sentToDevice int
	)
	err := scanner.Scan(
		&eventID, &ev.Kind, &ev.Preview, &ev.SizeBytes, &ev.CreatedAtMs, &ev.ReceivedAtMs,
		&pinned, &ev.ApplyState, &ev.AppliedAtMs, &origin, &originID, &seq,
		&sensitive, &ev.SensitiveRule, &ev.DegradedFrom, &sentByUser, &sentToDevice,
	)
	if err != nil {
		return Event{}, err
	}
	id, err := uuid.FromBytes(eventID)
	if err != nil {
		return Event{}, fmt.Errorf("localstore: decode event id: %w", err)
	}
	ev.ID = id.String()
	ev.Pinned = pinned != 0
	ev.Origin = hex.EncodeToString(origin)
	ev.OriginID = hex.EncodeToString(originID)
	ev.Seq = uint64(seq)
	ev.Sensitive = sensitive != 0
	ev.SentByUser = sentByUser != 0
	ev.SentToDevice = sentToDevice != 0
	return ev, nil
}

// List returns clipboard history, newest first. Query is a case-insensitive
// substring search over local text content.
func (s *Store) List(ctx context.Context, query HistoryQuery) ([]Event, error) {
	if query.Limit <= 0 {
		query.Limit = 100
	}
	if query.Limit > 500 {
		query.Limit = 500
	}
	where := []string{"1=1"}
	args := []any{}
	if query.Query != "" {
		if utf8.RuneCountInString(query.Query) >= 3 {
			where = append(where, "c.content_id IN (SELECT content_id FROM clip_fts WHERE clip_fts MATCH ?)")
			args = append(args, ftsPhraseQuery(query.Query))
		} else {
			// Trigram tokens are three characters; for shorter input keep the
			// same indexed set (text/HTML, non-sensitive) and use a substring
			// match rather than failing to return anything.
			where = append(where, "c.sensitive = 0 AND c.kind IN (0,1) AND instr(lower(CAST(c.inline AS TEXT)), lower(?)) > 0")
			args = append(args, query.Query)
		}
	}
	if query.BeforeMs > 0 {
		where = append(where, "e.received_at_ms < ?")
		args = append(args, query.BeforeMs)
	}
	if query.PinnedOnly {
		where = append(where, "e.pinned = 1")
	}
	if query.Kind != nil {
		where = append(where, "e.kind = ?")
		args = append(args, *query.Kind)
	}
	if query.Origin != "" {
		origin, err := hex.DecodeString(query.Origin)
		if err != nil || len(origin) != 16 {
			return nil, fmt.Errorf("localstore: invalid origin filter %q", query.Origin)
		}
		where = append(where, "e.origin = ?")
		args = append(args, origin)
	}
	if query.SinceMs > 0 {
		where = append(where, "e.received_at_ms >= ?")
		args = append(args, query.SinceMs)
	}
	if query.UntilMs > 0 {
		where = append(where, "e.received_at_ms <= ?")
		args = append(args, query.UntilMs)
	}
	if query.ExcludeSensitive {
		where = append(where, "c.sensitive = 0")
	}
	args = append(args, query.Limit)
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+eventColumns+`
		 FROM clip_events e JOIN clip_contents c ON c.content_id = e.content_id
		 WHERE `+strings.Join(where, " AND ")+`
		 ORDER BY e.received_at_ms DESC, e.event_id DESC
		 LIMIT ?`, args...)
	if err != nil {
		return nil, fmt.Errorf("localstore: list history: %w", err)
	}
	defer rows.Close()
	events := make([]Event, 0, query.Limit)
	for rows.Next() {
		ev, err := scanEvent(rows)
		if err != nil {
			return nil, fmt.Errorf("localstore: scan history: %w", err)
		}
		events = append(events, ev)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: iterate history: %w", err)
	}
	return events, nil
}

// GetEvent returns an event including its full text.
func (s *Store) GetEvent(ctx context.Context, id string) (EventDetail, error) {
	var detail EventDetail
	row := s.db.QueryRowContext(ctx,
		`SELECT `+eventColumns+`, c.inline
		 FROM clip_events e JOIN clip_contents c ON c.content_id = e.content_id
		 WHERE e.event_id = ?`, parseEventID(id))
	var (
		eventID      []byte
		origin       []byte
		originID     []byte
		pinned       int
		sensitive    int
		seq          int64
		inline       []byte
		sentByUser   int
		sentToDevice int
		ev           Event
	)
	err := row.Scan(
		&eventID, &ev.Kind, &ev.Preview, &ev.SizeBytes, &ev.CreatedAtMs, &ev.ReceivedAtMs,
		&pinned, &ev.ApplyState, &ev.AppliedAtMs, &origin, &originID, &seq,
		&sensitive, &ev.SensitiveRule, &ev.DegradedFrom, &sentByUser, &sentToDevice, &inline,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return detail, ErrNotFound
	}
	if err != nil {
		return detail, fmt.Errorf("localstore: get event: %w", err)
	}
	uid, err := uuid.FromBytes(eventID)
	if err != nil {
		return detail, fmt.Errorf("localstore: decode event id: %w", err)
	}
	ev.ID = uid.String()
	ev.Pinned = pinned != 0
	ev.Origin = hex.EncodeToString(origin)
	ev.OriginID = hex.EncodeToString(originID)
	ev.Seq = uint64(seq)
	ev.Sensitive = sensitive != 0
	ev.SentByUser = sentByUser != 0
	ev.SentToDevice = sentToDevice != 0
	detail.Event = ev
	if ev.Kind == int(protocol.KindText) {
		detail.Text = string(inline)
	}
	return detail, nil
}

// GetEventContent returns the raw inline payload and protocol kind for a
// history event. Text uses EventDetail.Text for convenience; rich kinds use
// this method so the binary payload never has to round-trip through JSON.
func (s *Store) GetEventContent(ctx context.Context, id string) (int, []byte, error) {
	var kind int
	var inline []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT e.kind, c.inline
		  FROM clip_events e JOIN clip_contents c ON c.content_id = e.content_id
		 WHERE e.event_id = ?`, parseEventID(id)).Scan(&kind, &inline)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil, ErrNotFound
	}
	if err != nil {
		return 0, nil, fmt.Errorf("localstore: get event content: %w", err)
	}
	return kind, append([]byte(nil), inline...), nil
}

// parseEventID converts a canonical UUID string to the BLOB form used by the
// schema. An invalid id yields nil, which simply matches no row.
func parseEventID(id string) any {
	parsed, err := uuid.Parse(id)
	if err != nil {
		return nil
	}
	return parsed[:]
}

// SetPinned pins or unpins an event.
func (s *Store) SetPinned(ctx context.Context, id string, pinned bool) (Event, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	value := 0
	if pinned {
		value = 1
	}
	res, err := s.db.ExecContext(ctx, "UPDATE clip_events SET pinned = ? WHERE event_id = ?", value, parseEventID(id))
	if err != nil {
		return Event{}, fmt.Errorf("localstore: pin event: %w", err)
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return Event{}, ErrNotFound
	}
	return s.getEventNoTextLocked(ctx, id)
}

// MarkEventSentByUser records that the user explicitly sent this local
// clipboard item (compose text, send the current clipboard, or re-send from
// detail). Automatic clipboard captures stay unmarked.
func (s *Store) MarkEventSentByUser(ctx context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx,
		"UPDATE clip_events SET sent_by_user = 1 WHERE event_id = ?", parseEventID(id))
	if err != nil {
		return fmt.Errorf("localstore: mark event sent by user: %w", err)
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) getEventNoTextLocked(ctx context.Context, id string) (Event, error) {
	row := s.db.QueryRowContext(ctx,
		`SELECT `+eventColumns+`
		 FROM clip_events e JOIN clip_contents c ON c.content_id = e.content_id
		 WHERE e.event_id = ?`, parseEventID(id))
	ev, err := scanEvent(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Event{}, ErrNotFound
	}
	if err != nil {
		return Event{}, fmt.Errorf("localstore: get event: %w", err)
	}
	return ev, nil
}

// DeleteEvent removes one event. A content row shared by other events is kept.
func (s *Store) DeleteEvent(ctx context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin delete: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, "DELETE FROM clip_events WHERE event_id = ?", parseEventID(id))
	if err != nil {
		return fmt.Errorf("localstore: delete event: %w", err)
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return ErrNotFound
	}
	if _, err := tx.ExecContext(ctx,
		"DELETE FROM clip_contents WHERE content_id NOT IN (SELECT content_id FROM clip_events)"); err != nil {
		return fmt.Errorf("localstore: clean orphan content: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit delete: %w", err)
	}
	return nil
}

// DeleteUnpinned removes every unpinned event and returns the number removed.
func (s *Store) DeleteUnpinned(ctx context.Context) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("localstore: begin clear: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, "DELETE FROM clip_events WHERE pinned = 0")
	if err != nil {
		return 0, fmt.Errorf("localstore: clear history: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		"DELETE FROM clip_contents WHERE content_id NOT IN (SELECT content_id FROM clip_events)"); err != nil {
		return 0, fmt.Errorf("localstore: clean orphan content: %w", err)
	}
	n, _ := res.RowsAffected()
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("localstore: commit clear: %w", err)
	}
	return n, nil
}

// MarkApplied records that an event was written back to the system clipboard.
func (s *Store) MarkApplied(ctx context.Context, id string, nowMs int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.ExecContext(ctx,
		"UPDATE clip_events SET apply_state = 1, applied_at_ms = ? WHERE event_id = ?", nowMs, parseEventID(id))
	if err != nil {
		return fmt.Errorf("localstore: mark applied: %w", err)
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return ErrNotFound
	}
	return nil
}

// MarkAppliedDegraded records that an event was applied only after degrading
// its stored format (for example HTML content written as plain text because
// the platform has no rich writer). It marks the event applied and records
// the original kind in clip_contents.degraded_from.
func (s *Store) MarkAppliedDegraded(ctx context.Context, id string, fromKind int, nowMs int64) error {
	if fromKind <= 0 || fromKind > int(protocol.KindBinary) {
		return fmt.Errorf("localstore: invalid degraded_from %d", fromKind)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("localstore: begin degraded apply: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var contentID []byte
	err = tx.QueryRowContext(ctx, `SELECT content_id FROM clip_events WHERE event_id = ?`, parseEventID(id)).Scan(&contentID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("localstore: get degraded event content: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE clip_events SET apply_state = 1, applied_at_ms = ? WHERE event_id = ?`, nowMs, parseEventID(id)); err != nil {
		return fmt.Errorf("localstore: mark degraded apply: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE clip_contents SET degraded_from = ? WHERE content_id = ?`, fromKind, contentID); err != nil {
		return fmt.Errorf("localstore: mark degraded format: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("localstore: commit degraded apply: %w", err)
	}
	return nil
}

// Counts returns aggregate history stats for the dashboard.
func (s *Store) Counts(ctx context.Context, dayStartMs int64) (Counts, error) {
	var c Counts
	err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*),
		        COALESCE(SUM(CASE WHEN pinned = 1 THEN 1 ELSE 0 END), 0),
		        COALESCE(SUM(CASE WHEN kind = 0 THEN 1 ELSE 0 END), 0),
		        COALESCE(SUM(CASE WHEN received_at_ms >= ? THEN 1 ELSE 0 END), 0),
		        COALESCE(SUM(CASE WHEN kind = 0 AND received_at_ms >= ? THEN 1 ELSE 0 END), 0),
		        COALESCE(MAX(received_at_ms), 0)
		   FROM clip_events`, dayStartMs, dayStartMs).Scan(
		&c.Total, &c.Pinned, &c.Text, &c.Today, &c.TodayText, &c.LastCapture)
	if err != nil {
		return c, fmt.Errorf("localstore: count history: %w", err)
	}
	return c, nil
}

// CountsByDay returns the number of events in each adjacent local-day range.
// boundaries must contain at least two ascending Unix-millisecond timestamps;
// each day's range is lower-bound inclusive and upper-bound exclusive.
func (s *Store) CountsByDay(ctx context.Context, boundaries []int64) ([]int64, error) {
	if len(boundaries) < 2 {
		return nil, errors.New("localstore: at least two day boundaries are required")
	}
	counts := make([]int64, len(boundaries)-1)
	for i := 0; i+1 < len(boundaries); i++ {
		if boundaries[i+1] <= boundaries[i] {
			return nil, errors.New("localstore: day boundaries must be ascending")
		}
		if err := s.db.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM clip_events WHERE received_at_ms >= ? AND received_at_ms < ?`,
			boundaries[i], boundaries[i+1]).Scan(&counts[i]); err != nil {
			return nil, fmt.Errorf("localstore: count history by day: %w", err)
		}
	}
	return counts, nil
}

// Prune enforces retention. Pinned events are never pruned.
func (s *Store) Prune(ctx context.Context, nowMs int64, maxAgeDays, maxItems int) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("localstore: begin prune: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var removed int64
	if maxAgeDays > 0 {
		cutoff := nowMs - int64(maxAgeDays)*24*60*60*1000
		res, err := tx.ExecContext(ctx,
			"DELETE FROM clip_events WHERE pinned = 0 AND received_at_ms < ?", cutoff)
		if err != nil {
			return 0, fmt.Errorf("localstore: prune by age: %w", err)
		}
		n, _ := res.RowsAffected()
		removed += n
	}
	if maxItems > 0 {
		res, err := tx.ExecContext(ctx,
			`DELETE FROM clip_events WHERE pinned = 0 AND event_id IN (
			   SELECT event_id FROM clip_events WHERE pinned = 0
			   ORDER BY received_at_ms DESC, event_id DESC
			   LIMIT -1 OFFSET ?
			 )`, maxItems)
		if err != nil {
			return 0, fmt.Errorf("localstore: prune by count: %w", err)
		}
		n, _ := res.RowsAffected()
		removed += n
	}
	if _, err := tx.ExecContext(ctx,
		"DELETE FROM clip_contents WHERE content_id NOT IN (SELECT content_id FROM clip_events)"); err != nil {
		return 0, fmt.Errorf("localstore: clean orphan content: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("localstore: commit prune: %w", err)
	}
	return removed, nil
}

// Close checkpoints the WAL and closes the database. It is safe to call twice.
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil
	}
	s.closed = true
	_, _ = s.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
	if err := s.db.Close(); err != nil {
		return fmt.Errorf("localstore: close database: %w", err)
	}
	return nil
}

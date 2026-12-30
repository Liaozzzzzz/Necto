package localstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/liaozzzzzz/necto/core/ids"
)

// TransferDirection is transfers.direction.
type TransferDirection uint8

const (
	TransferIn  TransferDirection = 0
	TransferOut TransferDirection = 1
)

// TransferState is transfers.state.
type TransferState uint8

const (
	TransferOffer     TransferState = 0
	TransferActive    TransferState = 1
	TransferDone      TransferState = 2
	TransferFailed    TransferState = 3
	TransferCancelled TransferState = 4
	// TransferRejected means the receiver deliberately refused the offer
	// because of a policy or catch-up setting. It is terminal and is not a
	// transport failure.
	TransferRejected TransferState = 5
)

// Transfer is the durable local view of one file drop. Offer and Manifest are
// encrypted-at-rest only to the extent the surrounding necto.db is; they are
// metadata (ciphertext ChunkIDs and plaintext file name/size), not file bytes.
type Transfer struct {
	TransferID     []byte
	Direction      TransferDirection
	State          TransferState
	Name           string
	Size           uint64
	Mime           *string
	BlobID         []byte
	ManifestDigest []byte
	Manifest       []byte
	Offer          []byte
	Sender         []byte
	LocalPath      string
	CreatedAtMs    int64
	UpdatedAtMs    int64
	BytesDone      int64
	Error          string
	// AcceptedAtMs is set when a sender receives an accepting FileAccept.
	// Lazy uploads use it to resume after a disconnect or process restart.
	AcceptedAtMs int64
	// UploadPolicy is eager|lazy for outgoing rows (older rows default eager).
	UploadPolicy string
	// GroupID scopes this transfer copy to one group. OriginDevice/OriginID
	// identify the logical file item shared by every group's copy.
	GroupID      []byte
	OriginDevice []byte
	OriginID     []byte
}

// TransferQuery filters and paginates durable file history. Query searches the
// local plaintext metadata (name, saved path and error); file bytes never leave
// the encrypted CAS.
type TransferQuery struct {
	Query     string
	Direction *TransferDirection
	States    []TransferState
	SinceMs   int64
	Limit     int
	Offset    int
}

// TransferPage is one filtered page and the total number of matching rows.
type TransferPage struct {
	Transfers []Transfer
	Total     int
}

// TransferSummary is the unfiltered file-history overview shown by clients.
type TransferSummary struct {
	Sent     int64
	Received int64
	Active   int64
	Failed   int64
}

const transferColumns = `transfer_id, direction, state, name, size, mime, blob_id, manifest_digest,
	manifest, offer, sender, local_path, created_at_ms, updated_at_ms, bytes_done, error,
	accepted_at_ms, upload_policy, group_id, origin_device, origin_id`

func normalizeTransferGroup(groupID []byte) []byte {
	if len(groupID) == ids.GroupIDSize {
		return groupID
	}
	return make([]byte, ids.GroupIDSize)
}

// Validate checks the durable identity and enum fields.
func (t Transfer) Validate() error {
	if len(t.TransferID) != ids.TransferIDSize {
		return fmt.Errorf("localstore: transfer_id is %d bytes", len(t.TransferID))
	}
	if t.Direction != TransferIn && t.Direction != TransferOut {
		return fmt.Errorf("localstore: unknown transfer direction %d", t.Direction)
	}
	switch t.State {
	case TransferOffer, TransferActive, TransferDone, TransferFailed, TransferCancelled, TransferRejected:
	default:
		return fmt.Errorf("localstore: unknown transfer state %d", t.State)
	}
	if t.Name == "" {
		return errors.New("localstore: transfer name is empty")
	}
	if t.CreatedAtMs <= 0 || t.UpdatedAtMs <= 0 {
		return errors.New("localstore: transfer timestamps must be positive")
	}
	if len(t.Offer) == 0 {
		return errors.New("localstore: transfer offer is empty")
	}
	return nil
}

// SaveTransfer inserts or updates one transfer row. Callers own the state
// machine; the store only enforces record shape and field lengths.
func (s *Store) SaveTransfer(ctx context.Context, t Transfer) error {
	if t.UploadPolicy == "" {
		t.UploadPolicy = "eager"
	}
	if t.UploadPolicy != "eager" && t.UploadPolicy != "lazy" {
		return fmt.Errorf("localstore: unknown transfer upload_policy %q", t.UploadPolicy)
	}
	if err := t.Validate(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("localstore: store is closed")
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO transfers(transfer_id, direction, state, name, size, mime, blob_id,
		                      manifest_digest, manifest, offer, sender, local_path,
		                      created_at_ms, updated_at_ms, bytes_done, error,
		                      accepted_at_ms, upload_policy, group_id, origin_device, origin_id)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(transfer_id) DO UPDATE SET
		 direction=excluded.direction, state=excluded.state, name=excluded.name,
		 size=excluded.size, mime=excluded.mime, blob_id=excluded.blob_id,
		 manifest_digest=excluded.manifest_digest, manifest=excluded.manifest,
		 offer=excluded.offer, sender=excluded.sender, local_path=excluded.local_path,
		 updated_at_ms=excluded.updated_at_ms, bytes_done=excluded.bytes_done,
		 error=excluded.error, accepted_at_ms=excluded.accepted_at_ms,
		 upload_policy=excluded.upload_policy, group_id=excluded.group_id,
		 origin_device=excluded.origin_device, origin_id=excluded.origin_id`,
		t.TransferID, int(t.Direction), int(t.State), t.Name, int64(t.Size), t.Mime,
		t.BlobID, t.ManifestDigest, t.Manifest, t.Offer, t.Sender, t.LocalPath,
		t.CreatedAtMs, t.UpdatedAtMs, t.BytesDone, t.Error, t.AcceptedAtMs, t.UploadPolicy,
		normalizeTransferGroup(t.GroupID), t.OriginDevice, t.OriginID)
	if err != nil {
		return fmt.Errorf("localstore: save transfer: %w", err)
	}
	return nil
}

// MarkTransferAccepted records the first accepting FileAccept for an active
// outgoing transfer. It is used by lazy uploads as the durable permission to
// start or resume sending chunks.
func (s *Store) MarkTransferAccepted(ctx context.Context, transferID []byte, nowMs int64) (bool, error) {
	if len(transferID) != ids.TransferIDSize {
		return false, fmt.Errorf("localstore: transfer_id is %d bytes", len(transferID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE transfers SET accepted_at_ms = ?, updated_at_ms = ?
		 WHERE transfer_id = ? AND state IN (0,1) AND accepted_at_ms = 0`,
		nowMs, nowMs, transferID)
	if err != nil {
		return false, fmt.Errorf("localstore: mark transfer accepted: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// UpdateTransferProgress advances bytes_done monotonically for an active
// transfer. The conditional UPDATE prevents a late progress write from
// overwriting a concurrent cancellation/completion state.
func (s *Store) UpdateTransferProgress(ctx context.Context, transferID []byte, bytesDone, nowMs int64) (bool, error) {
	if len(transferID) != ids.TransferIDSize {
		return false, fmt.Errorf("localstore: transfer_id is %d bytes", len(transferID))
	}
	if bytesDone < 0 {
		return false, fmt.Errorf("localstore: negative transfer progress %d", bytesDone)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE transfers SET bytes_done = ?, updated_at_ms = ?
		 WHERE transfer_id = ? AND state IN (0,1) AND bytes_done < ? AND size >= ?`,
		bytesDone, nowMs, transferID, bytesDone, bytesDone)
	if err != nil {
		return false, fmt.Errorf("localstore: update transfer progress: %w", err)
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// GetTransfer returns one transfer by its 16-byte id.
func (s *Store) GetTransfer(ctx context.Context, transferID []byte) (Transfer, error) {
	var t Transfer
	if len(transferID) != ids.TransferIDSize {
		return t, fmt.Errorf("localstore: transfer_id is %d bytes", len(transferID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return t, errors.New("localstore: store is closed")
	}
	var direction, state int
	var size int64
	var mime, blobID, digest, manifest, sender, localPath, errText sql.NullString
	row := s.db.QueryRowContext(ctx, `
		SELECT `+transferColumns+`
		  FROM transfers WHERE transfer_id = ?`, transferID)
	err := row.Scan(&t.TransferID, &direction, &state, &t.Name, &size, &mime, &blobID,
		&digest, &manifest, &t.Offer, &sender, &localPath, &t.CreatedAtMs, &t.UpdatedAtMs,
		&t.BytesDone, &errText, &t.AcceptedAtMs, &t.UploadPolicy, &t.GroupID,
		&t.OriginDevice, &t.OriginID)
	if errors.Is(err, sql.ErrNoRows) {
		return t, ErrNotFound
	}
	if err != nil {
		return t, fmt.Errorf("localstore: get transfer: %w", err)
	}
	t.Direction = TransferDirection(direction)
	t.State = TransferState(state)
	t.Size = uint64(size)
	if mime.Valid {
		t.Mime = &mime.String
	}
	if blobID.Valid {
		t.BlobID = []byte(blobID.String)
	}
	if digest.Valid {
		t.ManifestDigest = []byte(digest.String)
	}
	if manifest.Valid {
		t.Manifest = []byte(manifest.String)
	}
	if sender.Valid {
		t.Sender = []byte(sender.String)
	}
	if localPath.Valid {
		t.LocalPath = localPath.String
	}
	if errText.Valid {
		t.Error = errText.String
	}
	return t, nil
}

// ListTransfers returns newest-updated rows first. activeOnly selects offer or
// active rows, which are the states that need restart recovery.
func (s *Store) ListTransfers(ctx context.Context, activeOnly bool, limit int) ([]Transfer, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 1000 {
		limit = 1000
	}
	query := `SELECT ` + transferColumns + ` FROM transfers`
	if activeOnly {
		query += ` WHERE state IN (0,1)`
	}
	query += ` ORDER BY updated_at_ms DESC, transfer_id LIMIT ?`
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, query, limit)
	if err != nil {
		return nil, fmt.Errorf("localstore: list transfers: %w", err)
	}
	defer rows.Close()
	out := []Transfer{}
	for rows.Next() {
		var t Transfer
		var direction, state int
		var size int64
		var mime, blobID, digest, manifest, sender, localPath, errText sql.NullString
		if err := rows.Scan(&t.TransferID, &direction, &state, &t.Name, &size, &mime, &blobID,
			&digest, &manifest, &t.Offer, &sender, &localPath, &t.CreatedAtMs, &t.UpdatedAtMs,
			&t.BytesDone, &errText, &t.AcceptedAtMs, &t.UploadPolicy, &t.GroupID,
			&t.OriginDevice, &t.OriginID); err != nil {
			return nil, fmt.Errorf("localstore: scan transfer: %w", err)
		}
		t.Direction = TransferDirection(direction)
		t.State = TransferState(state)
		t.Size = uint64(size)
		if mime.Valid {
			v := mime.String
			t.Mime = &v
		}
		if blobID.Valid {
			t.BlobID = []byte(blobID.String)
		}
		if digest.Valid {
			t.ManifestDigest = []byte(digest.String)
		}
		if manifest.Valid {
			t.Manifest = []byte(manifest.String)
		}
		if sender.Valid {
			t.Sender = []byte(sender.String)
		}
		if localPath.Valid {
			t.LocalPath = localPath.String
		}
		if errText.Valid {
			t.Error = errText.String
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read transfers: %w", err)
	}
	return out, nil
}

// QueryTransfers returns a filtered, newest-first page of file transfers.
func (s *Store) QueryTransfers(ctx context.Context, q TransferQuery) (TransferPage, error) {
	if q.Limit <= 0 {
		q.Limit = 100
	}
	if q.Limit > 500 {
		q.Limit = 500
	}
	if q.Offset < 0 {
		q.Offset = 0
	}
	where := []string{
		"1=1",
		`NOT EXISTS (
		  SELECT 1 FROM item_state s
		   WHERE s.origin_device = transfers.origin_device
		     AND s.origin_id = transfers.origin_id AND s.deleted = 1
		)`,
	}
	args := make([]any, 0, len(q.States)+4)
	if needle := strings.TrimSpace(q.Query); needle != "" {
		where = append(where,
			"instr(lower(name || ' ' || COALESCE(error, '') || ' ' || COALESCE(local_path, '')), lower(?)) > 0")
		args = append(args, needle)
	}
	if q.Direction != nil {
		where = append(where, "direction = ?")
		args = append(args, int(*q.Direction))
	}
	if len(q.States) > 0 {
		marks := make([]string, len(q.States))
		for i, state := range q.States {
			marks[i] = "?"
			args = append(args, int(state))
		}
		where = append(where, "state IN ("+strings.Join(marks, ",")+")")
	}
	if q.SinceMs > 0 {
		where = append(where, "updated_at_ms >= ?")
		args = append(args, q.SinceMs)
	}
	clause := strings.Join(where, " AND ")

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return TransferPage{}, errors.New("localstore: store is closed")
	}
	var page TransferPage
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM transfers WHERE `+clause, args...).
		Scan(&page.Total); err != nil {
		return page, fmt.Errorf("localstore: count transfers: %w", err)
	}
	pageArgs := append(append([]any(nil), args...), q.Limit, q.Offset)
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+transferColumns+` FROM transfers WHERE `+clause+`
		  ORDER BY updated_at_ms DESC, transfer_id DESC LIMIT ? OFFSET ?`, pageArgs...)
	if err != nil {
		return page, fmt.Errorf("localstore: query transfers: %w", err)
	}
	defer rows.Close()
	page.Transfers = make([]Transfer, 0, q.Limit)
	for rows.Next() {
		t, err := scanTransfer(rows)
		if err != nil {
			return page, fmt.Errorf("localstore: scan transfer: %w", err)
		}
		page.Transfers = append(page.Transfers, t)
	}
	if err := rows.Err(); err != nil {
		return page, fmt.Errorf("localstore: read transfers: %w", err)
	}
	return page, nil
}

// SummarizeTransfers returns unfiltered sent/received/active/failed counts.
func (s *Store) SummarizeTransfers(ctx context.Context) (TransferSummary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return TransferSummary{}, errors.New("localstore: store is closed")
	}
	var out TransferSummary
	err := s.db.QueryRowContext(ctx, `
		SELECT
		  COALESCE(SUM(CASE WHEN direction = 1 THEN 1 ELSE 0 END), 0),
		  COALESCE(SUM(CASE WHEN direction = 0 THEN 1 ELSE 0 END), 0),
		  COALESCE(SUM(CASE WHEN state IN (0, 1) THEN 1 ELSE 0 END), 0),
		  COALESCE(SUM(CASE WHEN state = 3 THEN 1 ELSE 0 END), 0)
		FROM transfers
		WHERE NOT EXISTS (
		  SELECT 1 FROM item_state s
		   WHERE s.origin_device = transfers.origin_device
		     AND s.origin_id = transfers.origin_id AND s.deleted = 1
		)`).Scan(&out.Sent, &out.Received, &out.Active, &out.Failed)
	if err != nil {
		return TransferSummary{}, fmt.Errorf("localstore: summarize transfers: %w", err)
	}
	return out, nil
}

func scanTransfer(scanner interface{ Scan(...any) error }) (Transfer, error) {
	var t Transfer
	var direction, state int
	var size int64
	var mime, blobID, digest, manifest, sender, localPath, errText sql.NullString
	if err := scanner.Scan(&t.TransferID, &direction, &state, &t.Name, &size, &mime, &blobID,
		&digest, &manifest, &t.Offer, &sender, &localPath, &t.CreatedAtMs, &t.UpdatedAtMs,
		&t.BytesDone, &errText, &t.AcceptedAtMs, &t.UploadPolicy, &t.GroupID,
		&t.OriginDevice, &t.OriginID); err != nil {
		return t, err
	}
	t.Direction = TransferDirection(direction)
	t.State = TransferState(state)
	t.Size = uint64(size)
	if mime.Valid {
		v := mime.String
		t.Mime = &v
	}
	if blobID.Valid {
		t.BlobID = []byte(blobID.String)
	}
	if digest.Valid {
		t.ManifestDigest = []byte(digest.String)
	}
	if manifest.Valid {
		t.Manifest = []byte(manifest.String)
	}
	if sender.Valid {
		t.Sender = []byte(sender.String)
	}
	if localPath.Valid {
		t.LocalPath = localPath.String
	}
	if errText.Valid {
		t.Error = errText.String
	}
	return t, nil
}

// ListTransfersByOrigin returns every group copy of one logical file item.
// Callers use it to build the Android-shaped item/deliveryPeers aggregate.
func (s *Store) ListTransfersByOrigin(ctx context.Context, originDevice, originID []byte) ([]Transfer, error) {
	if len(originDevice) != ids.DeviceIDSize || len(originID) != ids.GroupIDSize {
		return nil, errors.New("localstore: invalid transfer origin identity")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT `+transferColumns+` FROM transfers
		 WHERE origin_device = ? AND origin_id = ?
		 ORDER BY updated_at_ms DESC, transfer_id DESC`, originDevice, originID)
	if err != nil {
		return nil, fmt.Errorf("localstore: list transfers by origin: %w", err)
	}
	defer rows.Close()
	out := make([]Transfer, 0)
	for rows.Next() {
		t, err := scanTransfer(rows)
		if err != nil {
			return nil, fmt.Errorf("localstore: scan transfer by origin: %w", err)
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("localstore: read transfers by origin: %w", err)
	}
	return out, nil
}

// PruneTransfers deletes completed/failed/cancelled transfers updated at or
// before beforeMs. Active transfers are never removed.
func (s *Store) PruneTransfers(ctx context.Context, beforeMs int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, errors.New("localstore: store is closed")
	}
	res, err := s.db.ExecContext(ctx,
		`DELETE FROM transfers WHERE state IN (2,3,4) AND updated_at_ms <= ?`, beforeMs)
	if err != nil {
		return 0, fmt.Errorf("localstore: prune transfers: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, err
	}
	return n, nil
}

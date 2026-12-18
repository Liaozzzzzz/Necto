package localstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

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
	case TransferOffer, TransferActive, TransferDone, TransferFailed, TransferCancelled:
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
		                      created_at_ms, updated_at_ms, bytes_done, error)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(transfer_id) DO UPDATE SET
		 direction=excluded.direction, state=excluded.state, name=excluded.name,
		 size=excluded.size, mime=excluded.mime, blob_id=excluded.blob_id,
		 manifest_digest=excluded.manifest_digest, manifest=excluded.manifest,
		 offer=excluded.offer, sender=excluded.sender, local_path=excluded.local_path,
		 updated_at_ms=excluded.updated_at_ms, bytes_done=excluded.bytes_done,
		 error=excluded.error`,
		t.TransferID, int(t.Direction), int(t.State), t.Name, int64(t.Size), t.Mime,
		t.BlobID, t.ManifestDigest, t.Manifest, t.Offer, t.Sender, t.LocalPath,
		t.CreatedAtMs, t.UpdatedAtMs, t.BytesDone, t.Error)
	if err != nil {
		return fmt.Errorf("localstore: save transfer: %w", err)
	}
	return nil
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
		SELECT transfer_id, direction, state, name, size, mime, blob_id, manifest_digest,
		       manifest, offer, sender, local_path, created_at_ms, updated_at_ms, bytes_done, error
		  FROM transfers WHERE transfer_id = ?`, transferID)
	err := row.Scan(&t.TransferID, &direction, &state, &t.Name, &size, &mime, &blobID,
		&digest, &manifest, &t.Offer, &sender, &localPath, &t.CreatedAtMs, &t.UpdatedAtMs,
		&t.BytesDone, &errText)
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
	query := `SELECT transfer_id, direction, state, name, size, mime, blob_id, manifest_digest,
	                 manifest, offer, sender, local_path, created_at_ms, updated_at_ms, bytes_done, error
	            FROM transfers`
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
			&t.BytesDone, &errText); err != nil {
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

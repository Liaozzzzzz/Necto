package localstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/manifest"
)

// FolderFileState is the last synchronized state of one path inside a folder.
// Vector is an opaque canonical vector clock owned by core/foldersync.
type FolderFileState struct {
	FolderID    []byte
	Path        string
	Size        uint64
	MtimeMs     int64
	Hash        []byte
	Vector      []byte
	Deleted     bool
	UpdatedAtMs int64
}

func validateFolderFile(s FolderFileState) error {
	if len(s.FolderID) != 16 {
		return fmt.Errorf("localstore: folder_id is %d bytes, want 16", len(s.FolderID))
	}
	if err := manifest.ValidateRelPath(s.Path); err != nil {
		return fmt.Errorf("localstore: folder file: %w", err)
	}
	if len(s.Hash) != 32 {
		return fmt.Errorf("localstore: folder file hash is %d bytes, want 32", len(s.Hash))
	}
	if len(s.Vector) == 0 || len(s.Vector) > 4096 {
		return fmt.Errorf("localstore: folder file vector length %d out of range", len(s.Vector))
	}
	if s.UpdatedAtMs <= 0 {
		return errors.New("localstore: folder file updated_at_ms must be positive")
	}
	return nil
}

// GetFolderFile returns the stored state for one folder path.
func (s *Store) GetFolderFile(ctx context.Context, folderID []byte, path string) (FolderFileState, error) {
	var st FolderFileState
	if len(folderID) != 16 {
		return st, fmt.Errorf("localstore: folder_id is %d bytes, want 16", len(folderID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return st, errors.New("localstore: store is closed")
	}
	row := s.db.QueryRowContext(ctx, `
		SELECT folder_id, path, size, mtime_ms, hash, vector, deleted, updated_at_ms
		FROM folder_files WHERE folder_id = ? AND path = ?`, folderID, path)
	var deleted int
	if err := row.Scan(&st.FolderID, &st.Path, &st.Size, &st.MtimeMs, &st.Hash, &st.Vector, &deleted, &st.UpdatedAtMs); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return st, ErrNotFound
		}
		return st, fmt.Errorf("localstore: get folder file: %w", err)
	}
	st.Deleted = deleted != 0
	return st, nil
}

// ListFolderFiles returns all stored path states for a folder, sorted by path.
func (s *Store) ListFolderFiles(ctx context.Context, folderID []byte) ([]FolderFileState, error) {
	if len(folderID) != 16 {
		return nil, fmt.Errorf("localstore: folder_id is %d bytes, want 16", len(folderID))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT folder_id, path, size, mtime_ms, hash, vector, deleted, updated_at_ms
		FROM folder_files WHERE folder_id = ? ORDER BY path`, folderID)
	if err != nil {
		return nil, fmt.Errorf("localstore: list folder files: %w", err)
	}
	defer rows.Close()
	var out []FolderFileState
	for rows.Next() {
		var st FolderFileState
		var deleted int
		if err := rows.Scan(&st.FolderID, &st.Path, &st.Size, &st.MtimeMs, &st.Hash, &st.Vector, &deleted, &st.UpdatedAtMs); err != nil {
			return nil, fmt.Errorf("localstore: scan folder file: %w", err)
		}
		st.Deleted = deleted != 0
		out = append(out, st)
	}
	return out, rows.Err()
}

// UpsertFolderFile records the state associated with a local send or an
// applied remote change. The folder/name pair is the primary key.
func (s *Store) UpsertFolderFile(ctx context.Context, st FolderFileState) error {
	if err := validateFolderFile(st); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("localstore: store is closed")
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO folder_files(folder_id, path, size, mtime_ms, hash, vector, deleted, updated_at_ms)
		VALUES (?,?,?,?,?,?,?,?)
		ON CONFLICT(folder_id, path) DO UPDATE SET
		 size=excluded.size, mtime_ms=excluded.mtime_ms, hash=excluded.hash,
		 vector=excluded.vector, deleted=excluded.deleted, updated_at_ms=excluded.updated_at_ms`,
		st.FolderID, st.Path, int64(st.Size), st.MtimeMs, st.Hash, st.Vector, boolInt(st.Deleted), st.UpdatedAtMs)
	if err != nil {
		return fmt.Errorf("localstore: upsert folder file: %w", err)
	}
	return nil
}

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

// DeleteFolderFile removes path state entirely. Normal deletions should
// instead UpsertFolderFile with Deleted=true so causal tombstone vectors are
// retained; this method is for explicit reset/cleanup.
func (s *Store) DeleteFolderFile(ctx context.Context, folderID []byte, path string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("localstore: store is closed")
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM folder_files WHERE folder_id = ? AND path = ?`, folderID, path)
	return err
}

// FileVersion is one archived copy of a synchronized file. Trashed rows are
// recycle-bin entries; their ArchivedPath is a plaintext copy under the
// application's versions directory and is removed when the row is purged.
type FileVersion struct {
	ID           string
	FolderID     []byte
	Path         string
	Hash         []byte
	Size         uint64
	MtimeMs      int64
	ArchivedPath string
	Reason       string
	CreatedAtMs  int64
	Trashed      bool
	ExpiresAtMs  int64
	RestoredAtMs int64
}

func validateFileVersion(v FileVersion, needID bool) error {
	if needID && strings.TrimSpace(v.ID) == "" {
		return errors.New("localstore: file version id is empty")
	}
	if len(v.FolderID) != 16 {
		return fmt.Errorf("localstore: file version folder_id is %d bytes, want 16", len(v.FolderID))
	}
	if err := manifest.ValidateRelPath(v.Path); err != nil {
		return fmt.Errorf("localstore: file version: %w", err)
	}
	if len(v.Hash) != 32 {
		return fmt.Errorf("localstore: file version hash is %d bytes, want 32", len(v.Hash))
	}
	if v.ArchivedPath == "" {
		return errors.New("localstore: file version archived_path is empty")
	}
	if v.CreatedAtMs <= 0 {
		return errors.New("localstore: file version created_at_ms must be positive")
	}
	return nil
}

const fileVersionColumns = `id, folder_id, path, hash, size, mtime_ms, archived_path,
	reason, created_at_ms, trashed, expires_at_ms, restored_at_ms`

func scanFileVersion(scan func(...any) error) (FileVersion, error) {
	var v FileVersion
	var trashed int
	if err := scan(&v.ID, &v.FolderID, &v.Path, &v.Hash, &v.Size, &v.MtimeMs,
		&v.ArchivedPath, &v.Reason, &v.CreatedAtMs, &trashed, &v.ExpiresAtMs, &v.RestoredAtMs); err != nil {
		return v, err
	}
	v.Trashed = trashed != 0
	return v, nil
}

// CreateFileVersion inserts an archived file version. If ID is empty a new
// random id is generated.
func (s *Store) CreateFileVersion(ctx context.Context, v FileVersion) (FileVersion, error) {
	if v.ID == "" {
		v.ID = uuid.NewString()
	}
	if err := validateFileVersion(v, true); err != nil {
		return v, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return v, errors.New("localstore: store is closed")
	}
	trashed := 0
	if v.Trashed {
		trashed = 1
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO file_versions(id, folder_id, path, hash, size, mtime_ms,
		 archived_path, reason, created_at_ms, trashed, expires_at_ms, restored_at_ms)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
		v.ID, v.FolderID, v.Path, v.Hash, int64(v.Size), v.MtimeMs, v.ArchivedPath,
		v.Reason, v.CreatedAtMs, trashed, v.ExpiresAtMs, v.RestoredAtMs)
	if err != nil {
		return v, fmt.Errorf("localstore: create file version: %w", err)
	}
	return v, nil
}

// GetFileVersion returns one version/recycle-bin row.
func (s *Store) GetFileVersion(ctx context.Context, id string) (FileVersion, error) {
	var v FileVersion
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return v, errors.New("localstore: store is closed")
	}
	row := s.db.QueryRowContext(ctx, `SELECT `+fileVersionColumns+` FROM file_versions WHERE id = ?`, id)
	v, err := scanFileVersion(row.Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return v, ErrNotFound
	}
	if err != nil {
		return v, fmt.Errorf("localstore: get file version: %w", err)
	}
	return v, nil
}

// ListFileVersions returns recent versions for a folder path. When trashed is
// non-nil it filters by recycle-bin state; nil returns both directions.
func (s *Store) ListFileVersions(ctx context.Context, folderID []byte, path string, trashed *bool, limit int) ([]FileVersion, error) {
	if len(folderID) != 16 {
		return nil, fmt.Errorf("localstore: folder_id is %d bytes, want 16", len(folderID))
	}
	if limit <= 0 {
		limit = 100
	}
	if limit > 1000 {
		limit = 1000
	}
	where := []string{"folder_id = ?"}
	args := []any{folderID}
	if path != "" {
		where = append(where, "path = ?")
		args = append(args, path)
	}
	if trashed != nil {
		if *trashed {
			where = append(where, "trashed = 1")
		} else {
			where = append(where, "trashed = 0")
		}
	}
	args = append(args, limit)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+fileVersionColumns+` FROM file_versions WHERE `+
		strings.Join(where, " AND ")+` ORDER BY created_at_ms DESC, id LIMIT ?`, args...)
	if err != nil {
		return nil, fmt.Errorf("localstore: list file versions: %w", err)
	}
	defer rows.Close()
	var out []FileVersion
	for rows.Next() {
		v, err := scanFileVersion(rows.Scan)
		if err != nil {
			return nil, fmt.Errorf("localstore: scan file version: %w", err)
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// SetFileVersionTrash moves a version into the recycle bin or restores its
// non-trashed status. expiresAtMs is the purge deadline for a trashed row.
func (s *Store) SetFileVersionTrash(ctx context.Context, id string, trashed bool, expiresAtMs, nowMs int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("localstore: store is closed")
	}
	n := 0
	if trashed {
		n = 1
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE file_versions SET trashed = ?, expires_at_ms = ?, restored_at_ms = ?
		WHERE id = ?`, n, expiresAtMs, nowMs, id)
	if err != nil {
		return fmt.Errorf("localstore: update file version trash state: %w", err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

// PurgeExpiredFileVersions deletes recycle-bin rows whose expiry is at or
// before nowMs and returns them so the caller can remove their archived files.
func (s *Store) PurgeExpiredFileVersions(ctx context.Context, nowMs int64) ([]FileVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := tx.QueryContext(ctx, `SELECT `+fileVersionColumns+`
		FROM file_versions WHERE trashed = 1 AND expires_at_ms > 0 AND expires_at_ms <= ?`, nowMs)
	if err != nil {
		return nil, fmt.Errorf("localstore: list expired file versions: %w", err)
	}
	var out []FileVersion
	for rows.Next() {
		v, err := scanFileVersion(rows.Scan)
		if err != nil {
			_ = rows.Close()
			return nil, err
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()
	for _, v := range out {
		if _, err := tx.ExecContext(ctx, `DELETE FROM file_versions WHERE id = ?`, v.ID); err != nil {
			return nil, fmt.Errorf("localstore: purge file version: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return out, nil
}

// PurgeOldFileVersions deletes non-trashed history versions older than
// cutoffMs and returns them so the caller can remove their archived files.
func (s *Store) PurgeOldFileVersions(ctx context.Context, cutoffMs int64) ([]FileVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, errors.New("localstore: store is closed")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := tx.QueryContext(ctx, `SELECT `+fileVersionColumns+`
		FROM file_versions WHERE trashed = 0 AND created_at_ms <= ?`, cutoffMs)
	if err != nil {
		return nil, fmt.Errorf("localstore: list old file versions: %w", err)
	}
	var out []FileVersion
	for rows.Next() {
		v, err := scanFileVersion(rows.Scan)
		if err != nil {
			_ = rows.Close()
			return nil, err
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()
	for _, v := range out {
		if _, err := tx.ExecContext(ctx, `DELETE FROM file_versions WHERE id = ?`, v.ID); err != nil {
			return nil, fmt.Errorf("localstore: purge old file version: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return out, nil
}

// DeleteFileVersion removes one version row and returns it.
func (s *Store) DeleteFileVersion(ctx context.Context, id string) (FileVersion, error) {
	v, err := s.GetFileVersion(ctx, id)
	if err != nil {
		return v, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return v, errors.New("localstore: store is closed")
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM file_versions WHERE id = ?`, id); err != nil {
		return v, fmt.Errorf("localstore: delete file version: %w", err)
	}
	return v, nil
}

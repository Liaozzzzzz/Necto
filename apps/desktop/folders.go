//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/foldersync"
)

// desktopFolder is one configured [[folders]] entry plus a small local state
// summary. It never includes file contents.
type desktopFolder struct {
	FolderID  string `json:"folder_id"`
	Name      string `json:"name"`
	Path      string `json:"path"`
	Mode      string `json:"mode"`
	Role      string `json:"role"`
	FileCount int    `json:"file_count"`
	SyncBytes int64  `json:"sync_bytes"`
	PeerCount int    `json:"peer_count"`
}

// desktopFileVersion is one local version/recycle-bin entry.
type desktopFileVersion struct {
	ID           string `json:"id"`
	Path         string `json:"path"`
	SizeBytes    int64  `json:"size_bytes"`
	Hash         string `json:"hash"`
	Reason       string `json:"reason"`
	CreatedAtMs  int64  `json:"created_at_ms"`
	Trashed      bool   `json:"trashed"`
	ExpiresAtMs  int64  `json:"expires_at_ms"`
	RestoredAtMs int64  `json:"restored_at_ms"`
}

// GetFolders lists configured folder-sync scopes and their local state counts.
func (a *DesktopApp) GetFolders() ([]desktopFolder, error) {
	a.mu.RLock()
	folders := append([]config.FolderConfig(nil), a.cfg.Folders...)
	a.mu.RUnlock()
	ctx := context.Background()
	out := make([]desktopFolder, 0, len(folders))
	for _, f := range folders {
		id := foldersync.FolderID(strings.TrimSpace(f.Name))
		states, err := a.store.ListFolderFiles(ctx, id)
		if err != nil {
			return nil, err
		}
		var count int
		var total int64
		for _, st := range states {
			if st.Deleted {
				continue
			}
			count++
			total += int64(st.Size)
		}
		role := f.Role
		if role == "" {
			role = "sync"
		}
		out = append(out, desktopFolder{
			FolderID: hex.EncodeToString(id), Name: f.Name, Path: f.Path,
			Mode: f.Mode, Role: role, FileCount: count, SyncBytes: total, PeerCount: len(f.Peers),
		})
	}
	return out, nil
}

func (a *DesktopApp) folderByName(name string) (config.FolderConfig, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	for _, f := range a.cfg.Folders {
		if strings.TrimSpace(f.Name) == strings.TrimSpace(name) {
			return f, true
		}
	}
	return config.FolderConfig{}, false
}

// GetFolderVersions lists archived versions or recycle-bin entries for one
// folder. path may be empty to list the whole folder.
func (a *DesktopApp) GetFolderVersions(folderName, path string, trashedOnly bool, limit int) ([]desktopFileVersion, error) {
	f, ok := a.folderByName(folderName)
	if !ok {
		return nil, fmt.Errorf("找不到文件夹 %q", folderName)
	}
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	id := foldersync.FolderID(strings.TrimSpace(f.Name))
	rows, err := a.store.ListFileVersions(context.Background(), id, path, &trashedOnly, limit)
	if err != nil {
		return nil, err
	}
	out := make([]desktopFileVersion, 0, len(rows))
	for _, row := range rows {
		out = append(out, desktopFileVersion{
			ID: row.ID, Path: row.Path, SizeBytes: int64(row.Size), Hash: hex.EncodeToString(row.Hash),
			Reason: row.Reason, CreatedAtMs: row.CreatedAtMs, Trashed: row.Trashed,
			ExpiresAtMs: row.ExpiresAtMs, RestoredAtMs: row.RestoredAtMs,
		})
	}
	return out, nil
}

// RestoreFolderVersion copies a local version back into its configured
// folder. Folder sync is only active while paired, so the caller must have a
// sync runtime; the restored file is then picked up by the normal scanner.
func (a *DesktopApp) RestoreFolderVersion(id string) (string, error) {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return "", errors.New("尚未连接同步服务，无法恢复文件夹版本")
	}
	path, err := rt.service.RestoreFileVersion(context.Background(), id)
	if err != nil {
		return "", err
	}
	return path, nil
}

// PurgeFolderVersion permanently deletes one archived version file and row.
func (a *DesktopApp) PurgeFolderVersion(id string) error {
	row, err := a.store.GetFileVersion(context.Background(), id)
	if err != nil {
		return err
	}
	if _, err := a.store.DeleteFileVersion(context.Background(), id); err != nil {
		return err
	}
	root := filepath.Clean(filepath.Join(filepath.Dir(a.store.Path()), "versions")) + string(filepath.Separator)
	path := filepath.Clean(row.ArchivedPath)
	if strings.HasPrefix(path, root) {
		_ = os.Remove(path)
	}
	if rt := a.syncRT.Load(); rt != nil && rt.service != nil {
		_ = rt.service.SyncFoldersNow(context.Background())
	}
	a.emit("folders:changed", nil)
	return nil
}

// SyncFoldersNow requests an immediate local scan/send pass.
func (a *DesktopApp) SyncFoldersNow() error {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return errors.New("尚未连接同步服务，无法同步文件夹")
	}
	return rt.service.SyncFoldersNow(context.Background())
}

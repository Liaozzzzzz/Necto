package service

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/google/uuid"

	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/foldersync"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

// FolderOptions is one configured folder-sync scope.
//
// ModeSync is bidirectional. ModeBackup is one-way: Role "source" only sends
// versioned copies, Role "target" only receives them. For sync folders Role is
// empty or "sync". Peers optionally restricts delivery to specific 16-byte
// device ids; otherwise all active members advertising protocol.CapSync are
// used.
type FolderOptions struct {
	ID    []byte
	Name  string
	Path  string
	Mode  transfer.Mode
	Role  string
	Peers [][]byte
}

type folderRuntime struct {
	idHex string
	opts  FolderOptions
	mu    sync.Mutex
}

func (f *folderRuntime) path() string { return f.opts.Path }

func (f *folderRuntime) canSend() bool {
	if f.opts.Mode == transfer.ModeSync {
		return true
	}
	return f.opts.Role == "source"
}

func (f *folderRuntime) canReceive() bool {
	if f.opts.Mode == transfer.ModeSync {
		return true
	}
	return f.opts.Role == "target"
}

func buildFolderRuntimes(opts []FolderOptions) (map[string]*folderRuntime, error) {
	out := make(map[string]*folderRuntime, len(opts))
	for i, in := range opts {
		if len(in.ID) == 0 {
			name := strings.TrimSpace(in.Name)
			if name == "" {
				return nil, fmt.Errorf("%w: folder %d needs an id or name", ErrInvalidConfig, i)
			}
			in.ID = foldersync.FolderID(name)
		}
		if len(in.ID) != foldersync.FolderIDSize {
			return nil, fmt.Errorf("%w: folder %d id is %d bytes, want %d", ErrInvalidConfig, i, len(in.ID), foldersync.FolderIDSize)
		}
		if strings.TrimSpace(in.Path) == "" {
			return nil, fmt.Errorf("%w: folder %d has empty path", ErrInvalidConfig, i)
		}
		abs, err := filepath.Abs(in.Path)
		if err != nil {
			return nil, fmt.Errorf("%w: folder %d path: %v", ErrInvalidConfig, i, err)
		}
		in.Path = filepath.Clean(abs)
		switch in.Mode {
		case transfer.ModeSync:
			if in.Role != "" && in.Role != "sync" {
				return nil, fmt.Errorf("%w: folder %d sync role %q", ErrInvalidConfig, i, in.Role)
			}
			in.Role = "sync"
		case transfer.ModeBackup:
			if in.Role != "source" && in.Role != "target" {
				return nil, fmt.Errorf("%w: folder %d backup role must be source or target", ErrInvalidConfig, i)
			}
		default:
			return nil, fmt.Errorf("%w: folder %d mode %d is not sync/backup", ErrInvalidConfig, i, in.Mode)
		}
		copiedPeers := make([][]byte, 0, len(in.Peers))
		for _, peer := range in.Peers {
			if len(peer) != ids.DeviceIDSize {
				return nil, fmt.Errorf("%w: folder %d peer id is %d bytes", ErrInvalidConfig, i, len(peer))
			}
			copiedPeers = append(copiedPeers, append([]byte(nil), peer...))
		}
		in.Peers = copiedPeers
		in.ID = append([]byte(nil), in.ID...)
		key := fmt.Sprintf("%x", in.ID)
		if _, exists := out[key]; exists {
			return nil, fmt.Errorf("%w: duplicate folder id %s", ErrInvalidConfig, key)
		}
		out[key] = &folderRuntime{idHex: key, opts: in}
	}
	return out, nil
}

// SyncFoldersNow runs one local scan/send pass. It is exported for tests and
// for the desktop "sync now" action; the normal service ticker calls the same
// code after a hub connection is established.
func (s *Service) SyncFoldersNow(ctx context.Context) error {
	if len(s.folders) == 0 {
		return nil
	}
	s.pruneFileVersions(ctx)
	var firstErr error
	for _, folder := range s.folders {
		if err := s.syncOneFolder(ctx, folder); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// tickFolders is the connection-scoped periodic scanner. It waits for the
// first DevList so folder recipients can be filtered by CapSync instead of
// broadcasting to clients that do not understand sync offers.
func (s *Service) tickFolders(ctx context.Context) {
	if s.currentHubClient() == nil || !s.MembersSynced() {
		return
	}
	if err := s.SyncFoldersNow(ctx); err != nil {
		s.logger.Debug("folder sync pass failed", "error", err)
	}
}

func (s *Service) syncOneFolder(ctx context.Context, folder *folderRuntime) error {
	if !folder.canSend() {
		return nil
	}
	folder.mu.Lock()
	defer folder.mu.Unlock()
	current, err := foldersync.Scan(folder.path())
	if err != nil {
		s.logger.Warn("folder sync scan failed", "folder", folder.opts.Name, "path", folder.path(), "error", err)
		return err
	}
	states, err := s.store.ListFolderFiles(ctx, folder.opts.ID)
	if err != nil {
		return err
	}
	byPath := make(map[string]localstore.FolderFileState, len(states))
	for _, st := range states {
		byPath[st.Path] = st
	}
	self := fmt.Sprintf("%x", s.identity.DeviceID)
	nowMs := s.now().UnixMilli()
	paths := make([]string, 0, len(current))
	for path := range current {
		paths = append(paths, path)
	}
	// Stable ordering makes outbox ids and log output reproducible in tests.
	sortStrings(paths)
	for _, relPath := range paths {
		entry := current[relPath]
		st, ok := byPath[relPath]
		if ok && !st.Deleted && bytes.Equal(st.Hash, entry.Hash) {
			continue
		}
		vec := foldersync.Vector{}
		var baseHash []byte
		if ok {
			decoded, err := foldersync.DecodeVector(st.Vector)
			if err != nil {
				s.logger.Warn("invalid stored folder vector", "folder", folder.opts.Name, "path", relPath, "error", err)
				continue
			}
			vec = decoded
			baseHash = append([]byte(nil), st.Hash...)
		}
		newVec, err := vec.Next(self).Encode()
		if err != nil {
			continue
		}
		if err := s.sendFolderFile(ctx, folder, entry, newVec, baseHash); err != nil {
			if errors.Is(err, errNoFolderPeers) {
				return nil
			}
			s.logger.Debug("folder file send failed", "folder", folder.opts.Name, "path", relPath, "error", err)
			continue
		}
		if err := s.ensureFolderVersion(ctx, folder, entry, "sent", false, nowMs); err != nil {
			s.logger.Debug("archive sent folder version failed", "path", relPath, "error", err)
		}
		if err := s.store.UpsertFolderFile(ctx, localstore.FolderFileState{
			FolderID: folder.opts.ID, Path: relPath, Size: entry.Size, MtimeMs: entry.MtimeMs,
			Hash: entry.Hash, Vector: newVec, Deleted: false, UpdatedAtMs: nowMs,
		}); err != nil {
			return err
		}
		s.notifyFolderChanged()
	}
	for _, st := range states {
		if st.Deleted {
			continue
		}
		if _, exists := current[st.Path]; exists {
			continue
		}
		vec, err := foldersync.DecodeVector(st.Vector)
		if err != nil {
			continue
		}
		newVec, err := vec.Next(self).Encode()
		if err != nil {
			continue
		}
		if err := s.sendFolderDelete(ctx, folder, st.Path, st.Hash, newVec); err != nil {
			if errors.Is(err, errNoFolderPeers) {
				return nil
			}
			s.logger.Debug("folder delete send failed", "folder", folder.opts.Name, "path", st.Path, "error", err)
			continue
		}
		if err := s.trashFolderVersion(ctx, folder, st, nowMs); err != nil {
			s.logger.Debug("trash local folder version failed", "path", st.Path, "error", err)
		}
		if err := s.store.UpsertFolderFile(ctx, localstore.FolderFileState{
			FolderID: folder.opts.ID, Path: st.Path, Size: st.Size, MtimeMs: st.MtimeMs,
			Hash: st.Hash, Vector: newVec, Deleted: true, UpdatedAtMs: nowMs,
		}); err != nil {
			return err
		}
		s.notifyFolderChanged()
	}
	return nil
}

var errNoFolderPeers = errors.New("service: no folder sync peers")

func sortStrings(v []string) {
	for i := 1; i < len(v); i++ {
		for j := i; j > 0 && v[j] < v[j-1]; j-- {
			v[j], v[j-1] = v[j-1], v[j]
		}
	}
}

func (s *Service) folderRecipients(ctx context.Context, folder *folderRuntime) ([][]byte, error) {
	// Folder sync is intentionally shared-group only; local-pair members are
	// never recipients of folder traffic.
	sharedID := s.sharedGroupIDFor()
	if len(sharedID) != 16 {
		return nil, nil
	}
	members, err := s.store.ListGroupMembers(ctx, sharedID, false)
	if err != nil {
		return nil, err
	}
	memberSet := make(map[string]struct{}, len(members))
	for _, m := range members {
		if m.State == localstore.PeerActive && !bytes.Equal(m.DeviceID, s.identity.DeviceID) {
			memberSet[string(m.DeviceID)] = struct{}{}
		}
	}
	if len(folder.opts.Peers) > 0 {
		out := make([][]byte, 0, len(folder.opts.Peers))
		for _, id := range folder.opts.Peers {
			if bytes.Equal(id, s.identity.DeviceID) {
				continue
			}
			if _, ok := memberSet[string(id)]; !ok {
				continue
			}
			out = append(out, append([]byte(nil), id...))
		}
		return out, nil
	}
	var out [][]byte
	for _, peer := range members {
		if peer.State != localstore.PeerActive || bytes.Equal(peer.DeviceID, s.identity.DeviceID) {
			continue
		}
		if peer.Capabilities&uint64(protocol.CapSync) == 0 {
			continue
		}
		out = append(out, append([]byte(nil), peer.DeviceID...))
	}
	return out, nil
}

func (s *Service) sendFolderFile(ctx context.Context, folder *folderRuntime, entry foldersync.Entry,
	vector, baseHash []byte) error {
	recipients, err := s.folderRecipients(ctx, folder)
	if err != nil {
		return err
	}
	if len(recipients) == 0 {
		return errNoFolderPeers
	}
	if s.chunks == nil {
		return fmt.Errorf("%w: chunk store is not configured", ErrInvalidConfig)
	}
	epoch, key, err := s.keyForSend(s.hub.GroupID)
	if err != nil {
		return err
	}
	defer corecrypto.Wipe(key)
	absPath := folderAbs(folder, entry.Path)
	prepared, err := transfer.PrepareFile(ctx, absPath, transfer.DropOptions{
		GroupKey: key, Name: pathBase(entry.Path), Epoch: epoch, CreatedAtMs: s.now().UnixMilli(),
		KeepSeed: true, Mode: folder.opts.Mode, FolderID: folder.opts.ID, RelPath: entry.Path,
		BaseHash: baseHash, FileHash: entry.Hash, Vector: vector, MtimeMs: entry.MtimeMs,
	}, s.chunks)
	if err != nil {
		return err
	}
	offerBody, err := prepared.Offer.Encode()
	if err != nil {
		return err
	}
	nowMs := s.now().UnixMilli()
	keyID := fmt.Sprintf("%x", prepared.Offer.TransferID)
	record := localstore.Transfer{
		TransferID: append([]byte(nil), prepared.Offer.TransferID...), Direction: localstore.TransferOut,
		State: localstore.TransferActive, Name: prepared.Offer.Name, Size: prepared.Offer.Size,
		Mime: prepared.Offer.Mime, BlobID: append([]byte(nil), prepared.BlobID...),
		ManifestDigest: append([]byte(nil), prepared.Offer.ManifestDigest...),
		Manifest:       append([]byte(nil), prepared.ManifestBytes...), Offer: offerBody,
		CreatedAtMs: nowMs, UpdatedAtMs: nowMs, UploadPolicy: "lazy",
		GroupID: append([]byte(nil), s.hub.GroupID...),
	}
	s.filesMu.Lock()
	if s.outgoingFiles == nil {
		s.outgoingFiles = make(map[string]*outgoingFile)
	}
	s.outgoingFiles[keyID] = &outgoingFile{prepared: prepared, record: record}
	s.filesMu.Unlock()
	if err := s.saveTransfer(ctx, record); err != nil {
		s.dropOutgoing(keyID)
		return fmt.Errorf("service: persist outgoing folder file: %w", err)
	}
	if err := s.sendFileEnvelopeTo(ctx, recipients, protocol.MsgFileOffer, offerBody, "file", prepared.Offer.TransferID); err != nil {
		s.finishOutgoingTransfer(ctx, keyID, localstore.TransferFailed, nil, nil, err)
		return err
	}
	return nil
}

func (s *Service) sendFolderDelete(ctx context.Context, folder *folderRuntime, relPath string, baseHash, vector []byte) error {
	recipients, err := s.folderRecipients(ctx, folder)
	if err != nil {
		return err
	}
	if len(recipients) == 0 {
		return errNoFolderPeers
	}
	body, err := foldersync.Delete{
		FolderID: folder.opts.ID, RelPath: relPath, BaseHash: baseHash, Vector: vector,
	}.Encode()
	if err != nil {
		return err
	}
	return s.sendFileEnvelopeTo(ctx, recipients, protocol.MsgFolderDelete, body, "foldersync", nil)
}

func pathBase(rel string) string {
	_, base := splitSlashPath(rel)
	return base
}

func splitSlashPath(rel string) (dir, base string) {
	for i := len(rel) - 1; i >= 0; i-- {
		if rel[i] == '/' {
			return rel[:i], rel[i+1:]
		}
	}
	return "", rel
}

func folderAbs(folder *folderRuntime, rel string) string {
	return filepath.Join(folder.path(), filepath.FromSlash(rel))
}

// incomingSyncState is attached to an incomingFile when its FileOffer has
// ModeSync/ModeBackup. It records where the completed file should be placed
// and the vector state to store after a clean apply.
type incomingSyncState struct {
	folder     *folderRuntime
	relPath    string
	targetPath string
	conflict   bool
	identical  bool
	vector     []byte // merged vector for state after clean apply
	fileHash   []byte
	baseHash   []byte
	mtimeMs    int64
	size       uint64
	localHash  []byte // observed local hash at decision time
	localSize  uint64
	localMtime int64
	peerName   string
}

// decideFolderOffer compares the offered causal version with the local file
// and stored path state. It never mutates the filesystem; finalize applies the
// chosen operation after all chunks have verified.
func (s *Service) decideFolderOffer(ctx context.Context, sender []byte, offer transfer.FileOffer) (*incomingSyncState, string, error) {
	folder := s.folders[fmt.Sprintf("%x", offer.FolderID)]
	if folder == nil {
		return nil, "folder is not configured", nil
	}
	if folder.opts.Mode != offer.Mode {
		return nil, "folder mode mismatch", nil
	}
	if !folder.canReceive() {
		return nil, "folder is send-only", nil
	}
	incomingVec, err := foldersync.DecodeVector(offer.Vector)
	if err != nil {
		return nil, "invalid folder vector", err
	}
	folder.mu.Lock()
	defer folder.mu.Unlock()
	abs := folderAbs(folder, offer.RelPath)
	state, stateErr := s.store.GetFolderFile(ctx, folder.opts.ID, offer.RelPath)
	if stateErr != nil && !errors.Is(stateErr, localstore.ErrNotFound) {
		return nil, "folder state unavailable", stateErr
	}
	hasState := stateErr == nil
	localVec := foldersync.Vector{}
	if hasState {
		localVec, err = foldersync.DecodeVector(state.Vector)
		if err != nil {
			return nil, "local folder state is invalid", err
		}
	}
	merged := localVec.Merge(incomingVec)
	mergedBytes, err := merged.Encode()
	if err != nil {
		return nil, "cannot encode folder vector", err
	}
	out := &incomingSyncState{
		folder: folder, relPath: offer.RelPath, vector: mergedBytes,
		fileHash: append([]byte(nil), offer.FileHash...), baseHash: append([]byte(nil), offer.BaseHash...),
		mtimeMs: offer.MtimeMs, size: offer.Size,
	}
	localExists := false
	if fi, statErr := os.Stat(abs); statErr == nil {
		if !fi.Mode().IsRegular() {
			return nil, "local target is not a regular file", nil
		}
		localExists = true
		hash, size, hashErr := foldersync.HashFile(abs)
		if hashErr != nil {
			return nil, "cannot hash local file", hashErr
		}
		out.localHash, out.localSize, out.localMtime = hash, uint64(size), fi.ModTime().UnixMilli()
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return nil, "cannot stat local file", statErr
	}
	clean := false
	if folder.opts.Mode == transfer.ModeBackup {
		// Backup target is authoritative: source overwrites are always clean and
		// the previous content is archived as a version before replacement.
		clean = true
		if localExists && bytes.Equal(out.localHash, offer.FileHash) {
			out.identical = true
		}
	} else if localExists {
		switch {
		case bytes.Equal(out.localHash, offer.FileHash):
			clean, out.identical = true, true
		case !hasState:
			// An untracked pre-existing file with different bytes must not be
			// overwritten by the first sync: keep both.
			clean = false
		case hasState && !state.Deleted && !bytes.Equal(out.localHash, state.Hash):
			// The user edited the file but the periodic scan has not sent
			// that edit yet. Treat the remote update as concurrent.
			clean = false
		default:
			rel := incomingVec.Compare(localVec)
			switch rel {
			case foldersync.Before:
				return nil, "stale folder version", nil
			case foldersync.After:
				clean = true
			case foldersync.Equal:
				clean = false
			case foldersync.Concurrent:
				clean = bytes.Equal(out.localHash, offer.BaseHash)
			}
		}
	} else {
		// No local file exists.
		if hasState && state.Deleted {
			rel := incomingVec.Compare(localVec)
			switch rel {
			case foldersync.Before:
				return nil, "stale folder version", nil
			case foldersync.After, foldersync.Equal:
				clean = true
			default:
				clean = false
			}
		} else {
			clean = true
		}
	}
	peerName := fmt.Sprintf("%x", sender)
	if len(peerName) > 8 {
		peerName = peerName[:8]
	}
	if peer, err := s.store.GetPeer(ctx, sender); err == nil && strings.TrimSpace(peer.Name) != "" {
		peerName = peer.Name
	}
	out.peerName = peerName
	if clean {
		out.targetPath = abs
		return out, "", nil
	}
	// Conflict: keep the local path untouched and land the incoming bytes at a
	// sibling conflict-copy name. The local scan later propagates that copy.
	nowMs := s.now().UnixMilli()
	target, err := s.pickConflictPath(ctx, folder, offer.RelPath, peerName, nowMs)
	if err != nil {
		return nil, "cannot find conflict destination", err
	}
	out.conflict = true
	out.targetPath = target
	return out, "", nil
}

func (s *Service) pickConflictPath(ctx context.Context, folder *folderRuntime, relPath, peerName string, nowMs int64) (string, error) {
	for n := 0; n < 1000; n++ {
		name, err := foldersync.ConflictName(relPath, peerName, nowMs, n)
		if err != nil {
			return "", err
		}
		candidate := filepath.Join(folder.path(), filepath.FromSlash(name))
		if _, err := os.Stat(candidate); err == nil {
			continue
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		if _, err := s.store.GetFolderFile(ctx, folder.opts.ID, name); err == nil {
			continue
		}
		return candidate, nil
	}
	return "", errors.New("no free conflict-copy name")
}

func (s *Service) versionsDir() string {
	return filepath.Join(filepath.Dir(s.store.Path()), "versions")
}

// ensureFolderVersion copies one file into the local version archive if the
// latest archived row for the path does not already have the same hash.
func (s *Service) ensureFolderVersion(ctx context.Context, folder *folderRuntime, entry foldersync.Entry, reason string, trash bool, nowMs int64) error {
	if s.versionRetentionDays < 0 {
		return nil
	}
	// latest list with no state filter needs a nil pointer; ListFileVersions
	// treats nil as both. Use a small local helper to avoid an extra API.
	rows, err := s.store.ListFileVersions(ctx, folder.opts.ID, entry.Path, nil, 1)
	if err != nil {
		return err
	}
	if len(rows) > 0 && bytes.Equal(rows[0].Hash, entry.Hash) && !trash {
		return nil
	}
	abs := folderAbs(folder, entry.Path)
	return s.archiveFolderVersion(ctx, folder, entry.Path, abs, entry.Hash, entry.Size, entry.MtimeMs, reason, trash, nowMs)
}

func (s *Service) archiveFolderVersion(ctx context.Context, folder *folderRuntime, relPath, abs string,
	hash []byte, size uint64, mtimeMs int64, reason string, trash bool, nowMs int64) error {
	fi, err := os.Stat(abs)
	if err != nil {
		return err
	}
	if !fi.Mode().IsRegular() {
		return fmt.Errorf("service: archive source is not a regular file")
	}
	return s.archivePathVersion(ctx, folder, relPath, abs, hash, size, mtimeMs, reason, trash, nowMs)
}

// archivePathVersion copies an explicit source file into the version archive.
// The caller supplies the expected hash so a file changed after it was hashed
// cannot silently be stored under the wrong version identity.
func (s *Service) archivePathVersion(ctx context.Context, folder *folderRuntime, relPath, src string,
	hash []byte, size uint64, mtimeMs int64, reason string, trash bool, nowMs int64) error {
	id := uuid.NewString()
	dir := filepath.Join(s.versionsDir(), id[:2])
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	archived := filepath.Join(dir, id+".bin")
	if err := copyFileExclusive(src, archived); err != nil {
		return err
	}
	actual, _, err := foldersync.HashFile(archived)
	if err != nil || !bytes.Equal(actual, hash) {
		_ = os.Remove(archived)
		return fmt.Errorf("service: archived version changed while copying")
	}
	expires := int64(0)
	if trash {
		expires = nowMs + int64(s.trashDays)*24*60*60*1000
	}
	_, err = s.store.CreateFileVersion(ctx, localstore.FileVersion{
		ID: id, FolderID: append([]byte(nil), folder.opts.ID...), Path: relPath,
		Hash: append([]byte(nil), hash...), Size: size, MtimeMs: mtimeMs,
		ArchivedPath: archived, Reason: reason, CreatedAtMs: nowMs, Trashed: trash, ExpiresAtMs: expires,
	})
	if err != nil {
		_ = os.Remove(archived)
		return err
	}
	return nil
}

func copyFileExclusive(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(dst)
		return err
	}
	return nil
}

// trashFolderVersion moves the archived copy matching st.Hash into the
// recycle bin. If no copy of that content is archived yet it creates one.
func (s *Service) trashFolderVersion(ctx context.Context, folder *folderRuntime, st localstore.FolderFileState, nowMs int64) error {
	rows, err := s.store.ListFileVersions(ctx, folder.opts.ID, st.Path, nil, 100)
	if err != nil {
		return err
	}
	expires := nowMs + int64(s.trashDays)*24*60*60*1000
	for _, row := range rows {
		if bytes.Equal(row.Hash, st.Hash) && !row.Trashed {
			if _, statErr := os.Stat(row.ArchivedPath); statErr == nil {
				return s.store.SetFileVersionTrash(ctx, row.ID, true, expires, nowMs)
			}
		}
	}
	// No archived copy: the live file may still exist (remote deletion apply),
	// otherwise there is nothing to move to the bin.
	abs := folderAbs(folder, st.Path)
	if _, err := os.Stat(abs); err != nil {
		return nil
	}
	return s.ensureFolderVersion(ctx, folder, foldersync.Entry{
		Path: st.Path, Size: st.Size, MtimeMs: st.MtimeMs, Hash: st.Hash,
	}, "deleted", true, nowMs)
}

func (s *Service) notifyFolderChanged() {
	if s.onFoldersChanged != nil {
		s.onFoldersChanged()
	}
}

func (s *Service) pruneFileVersions(ctx context.Context) {
	nowMs := s.now().UnixMilli()
	expired, err := s.store.PurgeExpiredFileVersions(ctx, nowMs)
	if err == nil {
		s.removeArchived(expired)
	}
	if s.versionRetentionDays > 0 {
		cutoff := nowMs - int64(s.versionRetentionDays)*24*60*60*1000
		old, err := s.store.PurgeOldFileVersions(ctx, cutoff)
		if err == nil {
			s.removeArchived(old)
		}
	}
}

func (s *Service) removeArchived(rows []localstore.FileVersion) {
	root := filepath.Clean(s.versionsDir()) + string(filepath.Separator)
	for _, row := range rows {
		cleaned := filepath.Clean(row.ArchivedPath)
		if strings.HasPrefix(cleaned, root) {
			_ = os.Remove(cleaned)
		}
	}
}

// ListFileVersions returns archived versions / recycle-bin entries. path may
// be empty to list a whole folder.
func (s *Service) ListFileVersions(ctx context.Context, folderID []byte, path string, trashed *bool, limit int) ([]localstore.FileVersion, error) {
	return s.store.ListFileVersions(ctx, folderID, path, trashed, limit)
}

// RestoreFileVersion copies an archived version back to its live path. The
// normal folder scanner then queues the restored content as a local change
// with a new causal vector (or conflict copy on the peer).
func (s *Service) RestoreFileVersion(ctx context.Context, id string) (string, error) {
	row, err := s.store.GetFileVersion(ctx, id)
	if err != nil {
		return "", err
	}
	var folder *folderRuntime
	for _, f := range s.folders {
		if bytes.Equal(f.opts.ID, row.FolderID) {
			folder = f
			break
		}
	}
	if folder == nil {
		return "", fmt.Errorf("service: no configured folder for this version")
	}
	folder.mu.Lock()
	defer folder.mu.Unlock()
	abs := folderAbs(folder, row.Path)
	if err := os.MkdirAll(filepath.Dir(abs), 0o700); err != nil {
		return "", err
	}
	tmp := abs + ".necto-part-" + uuid.NewString()
	if err := copyFileExclusive(row.ArchivedPath, tmp); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, abs); err != nil {
		// Windows cannot rename over an existing file. The current content
		// should already have a version; remove it only after the staged copy
		// exists so a failed rename never leaves the path empty.
		if removeErr := os.Remove(abs); removeErr != nil && !errors.Is(removeErr, os.ErrNotExist) {
			_ = os.Remove(tmp)
			return "", err
		}
		if err2 := os.Rename(tmp, abs); err2 != nil {
			_ = os.Remove(tmp)
			return "", err2
		}
	}
	if row.Trashed {
		_ = s.store.SetFileVersionTrash(ctx, row.ID, false, 0, s.now().UnixMilli())
	}
	s.notifyFolderChanged()
	return abs, nil
}

// PurgeFileVersion removes one version from disk and the store.
func (s *Service) PurgeFileVersion(ctx context.Context, id string) error {
	row, err := s.store.DeleteFileVersion(ctx, id)
	if err != nil {
		return err
	}
	s.removeArchived([]localstore.FileVersion{row})
	s.notifyFolderChanged()
	return nil
}

// handleFolderDelete applies a verified MsgFolderDelete envelope. A
// concurrent local edit wins and is sent back with a merged causal vector;
// an unmodified local file is archived to the recycle bin before removal.
func (s *Service) handleFolderDelete(ctx context.Context, env envelope.Envelope, del foldersync.Delete) error {
	folder := s.folders[fmt.Sprintf("%x", del.FolderID)]
	if folder == nil || !folder.canReceive() || folder.opts.Mode != transfer.ModeSync {
		return nil
	}
	incomingVec, err := foldersync.DecodeVector(del.Vector)
	if err != nil {
		return nil
	}
	folder.mu.Lock()
	defer folder.mu.Unlock()
	state, err := s.store.GetFolderFile(ctx, folder.opts.ID, del.RelPath)
	if errors.Is(err, localstore.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if state.Deleted {
		return nil
	}
	localVec, err := foldersync.DecodeVector(state.Vector)
	if err != nil {
		return nil
	}
	abs := folderAbs(folder, del.RelPath)
	var localEntry *foldersync.Entry
	if fi, statErr := os.Stat(abs); statErr == nil && fi.Mode().IsRegular() {
		hash, size, hashErr := foldersync.HashFile(abs)
		if hashErr != nil {
			return hashErr
		}
		localEntry = &foldersync.Entry{Path: del.RelPath, Size: uint64(size), MtimeMs: fi.ModTime().UnixMilli(), Hash: hash}
	}
	merged := localVec.Merge(incomingVec)
	// A local edit after the delete's base means edit wins: send it back.
	rel := incomingVec.Compare(localVec)
	localChanged := localEntry != nil && !bytes.Equal(localEntry.Hash, state.Hash)
	if localChanged && !bytes.Equal(localEntry.Hash, del.BaseHash) && rel != foldersync.After {
		newVec, err := merged.Next(fmt.Sprintf("%x", s.identity.DeviceID)).Encode()
		if err != nil {
			return err
		}
		sendErr := s.sendFolderFile(ctx, folder, *localEntry, newVec, del.BaseHash)
		if sendErr != nil && !errors.Is(sendErr, errNoFolderPeers) {
			return sendErr
		}
		if sendErr == nil {
			_ = s.ensureFolderVersion(ctx, folder, *localEntry, "sent", false, s.now().UnixMilli())
			_ = s.store.UpsertFolderFile(ctx, localstore.FolderFileState{
				FolderID: folder.opts.ID, Path: del.RelPath, Size: localEntry.Size, MtimeMs: localEntry.MtimeMs,
				Hash: localEntry.Hash, Vector: newVec, UpdatedAtMs: s.now().UnixMilli(),
			})
		}
		return nil
	}
	if rel == foldersync.Before && !localChanged {
		return nil
	}
	if localEntry != nil {
		nowMs := s.now().UnixMilli()
		if err := s.trashFolderVersion(ctx, folder, state, nowMs); err != nil {
			s.logger.Debug("archive deleted folder file failed", "path", del.RelPath, "error", err)
		}
		if err := os.Remove(abs); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	updatedVec, err := merged.Encode()
	if err != nil {
		return err
	}
	if err := s.store.UpsertFolderFile(ctx, localstore.FolderFileState{
		FolderID: folder.opts.ID, Path: del.RelPath, Size: state.Size, MtimeMs: state.MtimeMs,
		Hash: state.Hash, Vector: updatedVec, Deleted: true, UpdatedAtMs: s.now().UnixMilli(),
	}); err != nil {
		return err
	}
	s.notifyFolderChanged()
	return nil
}

// finalizeFolderIncoming moves a verified staged sync file into the
// configured folder. Clean applies archive the old content first; conflicts
// land at a sibling conflict-copy name and the local original is sent back
// with a merged vector so both sides converge on the two copies.
func (s *Service) finalizeFolderIncoming(ctx context.Context, keyID string, state *incomingFile) error {
	syncState := state.sync
	if syncState == nil || syncState.folder == nil {
		return s.cancelIncoming(ctx, state, state.sender, state.transferID, transfer.CancelRejected)
	}
	folder := syncState.folder
	folder.mu.Lock()
	defer folder.mu.Unlock()
	stagingDir := filepath.Join(folder.path(), ".necto", "incoming")
	if err := os.MkdirAll(stagingDir, 0o700); err != nil {
		return s.cancelIncoming(ctx, state, state.sender, state.transferID, transfer.CancelStorageFull)
	}
	staged, done, err := state.receiver.Finalize(stagingDir)
	if err != nil {
		return s.cancelIncoming(ctx, state, state.sender, state.transferID, transfer.CancelReasonFor(err))
	}
	nowMs := s.now().UnixMilli()
	if !syncState.conflict && !syncState.identical {
		// The download may take minutes. If the user edited or created the
		// target while it was in flight, do not overwrite that work: turn the
		// now-concurrent apply into a conflict copy using the fresh hash.
		if curHash, _, hashErr := foldersync.HashFile(syncState.targetPath); hashErr == nil {
			if !bytes.Equal(curHash, syncState.localHash) {
				if bytes.Equal(curHash, syncState.fileHash) {
					syncState.identical = true
				} else {
					conflictPath, pickErr := s.pickConflictPath(ctx, folder, syncState.relPath, syncState.peerName, nowMs)
					if pickErr != nil {
						_ = os.Remove(staged)
						return s.cancelIncoming(ctx, state, state.sender, state.transferID, transfer.CancelUnknown)
					}
					syncState.conflict = true
					syncState.targetPath = conflictPath
				}
			}
		} else if !errors.Is(hashErr, os.ErrNotExist) {
			_ = os.Remove(staged)
			return s.cancelIncoming(ctx, state, state.sender, state.transferID, transfer.CancelUnknown)
		}
	}
	target := syncState.targetPath
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		_ = os.Remove(staged)
		return s.cancelIncoming(ctx, state, state.sender, state.transferID, transfer.CancelStorageFull)
	}
	if syncState.conflict {
		if err := moveIntoPlace(staged, target); err != nil {
			_ = os.Remove(staged)
			return s.cancelIncoming(ctx, state, state.sender, state.transferID, transfer.CancelUnknown)
		}
		// Preserve the local original by sending it back with the merged
		// vector and the incoming file's hash as the new base. The peer then
		// applies it cleanly and archives its own previous content.
		localAbs := folderAbs(folder, syncState.relPath)
		if fi, statErr := os.Stat(localAbs); statErr == nil && fi.Mode().IsRegular() {
			hash, size, hashErr := foldersync.HashFile(localAbs)
			if hashErr == nil {
				vec, decErr := foldersync.DecodeVector(syncState.vector)
				if decErr == nil {
					newVec, encErr := vec.Next(fmt.Sprintf("%x", s.identity.DeviceID)).Encode()
					if encErr == nil {
						entry := foldersync.Entry{Path: syncState.relPath, Size: uint64(size),
							MtimeMs: fi.ModTime().UnixMilli(), Hash: hash}
						sendErr := s.sendFolderFile(ctx, folder, entry, newVec, syncState.fileHash)
						if sendErr == nil {
							_ = s.ensureFolderVersion(ctx, folder, entry, "sent", false, nowMs)
							_ = s.store.UpsertFolderFile(ctx, localstore.FolderFileState{
								FolderID: folder.opts.ID, Path: syncState.relPath, Size: entry.Size,
								MtimeMs: entry.MtimeMs, Hash: entry.Hash, Vector: newVec,
								UpdatedAtMs: nowMs,
							})
						} else if !errors.Is(sendErr, errNoFolderPeers) {
							s.logger.Debug("send local conflict winner failed", "path", syncState.relPath, "error", sendErr)
						}
					}
				}
			}
		}
	} else {
		if syncState.identical {
			_ = os.Remove(staged)
		} else {
			// Archive the old content as a version before replacing it.
			if fi, statErr := os.Stat(target); statErr == nil && fi.Mode().IsRegular() {
				if hash, size, hashErr := foldersync.HashFile(target); hashErr == nil {
					_ = s.ensureFolderVersion(ctx, folder, foldersync.Entry{
						Path: syncState.relPath, Size: uint64(size), MtimeMs: fi.ModTime().UnixMilli(), Hash: hash,
					}, "overwritten", false, nowMs)
				}
			}
			// Archive the verified staged bytes before publishing them. A user
			// editing the destination immediately after it appears must not be
			// able to race this copy into the wrong version.
			if err := s.archivePathVersion(ctx, folder, syncState.relPath, staged,
				syncState.fileHash, syncState.size, syncState.mtimeMs, "received", false, nowMs); err != nil {
				s.logger.Debug("archive received folder version failed", "path", syncState.relPath, "error", err)
			}
			if err := moveIntoPlace(staged, target); err != nil {
				_ = os.Remove(staged)
				return s.cancelIncoming(ctx, state, state.sender, state.transferID, transfer.CancelUnknown)
			}
		}
		if err := s.store.UpsertFolderFile(ctx, localstore.FolderFileState{
			FolderID: folder.opts.ID, Path: syncState.relPath, Size: syncState.size,
			MtimeMs: syncState.mtimeMs, Hash: syncState.fileHash, Vector: syncState.vector,
			UpdatedAtMs: nowMs,
		}); err != nil {
			return err
		}
	}
	state.record.State = localstore.TransferDone
	state.record.LocalPath = target
	state.record.BlobID = append([]byte(nil), done.BlobID...)
	state.record.BytesDone = int64(done.Size)
	state.record.Error = ""
	state.record.UpdatedAtMs = nowMs
	if err := s.saveTransfer(ctx, state.record); err != nil {
		return fmt.Errorf("service: persist completed folder file: %w", err)
	}
	body, err := done.Encode()
	if err != nil {
		return nil
	}
	sendErr := s.sendFileEnvelope(ctx, state.sender, protocol.MsgFileDone, body, "file", done.TransferID)
	s.dropIncoming(keyID, state)
	s.notifyFolderChanged()
	return sendErr
}

func moveIntoPlace(src, dst string) error {
	if err := os.Rename(src, dst); err == nil {
		return nil
	}
	if err := os.Remove(dst); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return os.Rename(src, dst)
}

//go:build windows || darwin

package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"mime"
	"os"
	"path/filepath"
	"strings"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/filelist"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/protocol"
)

const localFileListMetaPrefix = "local_filelist_paths:"

// captureLocalFileList stores a clipboard file list in local history without
// creating network transfers. A valid descriptor is still needed for the
// existing history/apply path; its chunk metadata is only a placeholder (the
// local paths in meta are what this local-only entry resolves). No outbox row,
// group key, chunk upload or server call is involved.
func (a *DesktopApp) captureLocalFileList(ctx context.Context, paths []string, nowMs int64) (localstore.Event, error) {
	var zero localstore.Event
	if len(paths) == 0 {
		return zero, fmt.Errorf("local file-list capture: empty file list")
	}
	payload, preview, err := buildLocalFileList(paths, nowMs)
	if err != nil {
		return zero, fmt.Errorf("保存本地文件列表失败：%w", err)
	}
	ev, err := a.store.InsertContent(ctx, int(protocol.KindFileList), payload, preview, nowMs)
	if err != nil {
		return zero, fmt.Errorf("保存剪贴板历史失败：%w", err)
	}
	encoded, err := json.Marshal(paths)
	if err != nil {
		return ev, err
	}
	if err := a.store.SetMeta(ctx, localFileListMetaPrefix+ev.ID, string(encoded)); err != nil {
		return ev, fmt.Errorf("保存本地文件列表路径失败：%w", err)
	}
	return ev, nil
}

func buildLocalFileList(paths []string, nowMs int64) ([]byte, string, error) {
	entries := make([]filelist.Entry, 0, len(paths))
	for _, path := range paths {
		info, err := os.Stat(path)
		if err != nil {
			return nil, "", err
		}
		if !info.Mode().IsRegular() {
			return nil, "", fmt.Errorf("%s 不是常规文件", filepath.Base(path))
		}
		name := filepath.Base(path)
		size := uint64(info.Size())
		chunks := make([]manifest.ChunkRef, 0, (size+chunk.MaxSize-1)/chunk.MaxSize)
		for offset := uint64(0); offset < size; {
			n := size - offset
			if n > chunk.MaxSize {
				n = chunk.MaxSize
			}
			chunkID, err := randomBytes(ids.ChunkIDSize)
			if err != nil {
				return nil, "", err
			}
			cid, err := randomBytes(ids.CIDSize)
			if err != nil {
				return nil, "", err
			}
			chunks = append(chunks, manifest.ChunkRef{
				Offset: offset, Len: uint32(n), PlainLen: uint32(n), ChunkID: chunkID, CID: cid,
			})
			offset += n
		}
		chunker := manifest.ChunkerWholeFile
		if len(chunks) > 1 {
			chunker = manifest.ChunkerFastCDC
		}
		var mimeValue *string
		if detected := strings.TrimSpace(strings.SplitN(mime.TypeByExtension(filepath.Ext(name)), ";", 2)[0]); detected != "" {
			mimeValue = &detected
		}
		manifestBytes, err := (manifest.Manifest{
			Version: manifest.Version, Name: name, Size: size, Chunker: chunker,
			Epoch: 1, Chunks: chunks, Mime: mimeValue, CreatedAtMs: nowMs,
			Compress: manifest.CompressNone,
		}).Encode()
		if err != nil {
			return nil, "", err
		}
		blobID, err := randomBytes(ids.BlobIDSize)
		if err != nil {
			return nil, "", err
		}
		transferID, err := randomBytes(ids.TransferIDSize)
		if err != nil {
			return nil, "", err
		}
		entries = append(entries, filelist.Entry{
			Name: name, Size: size, Mime: mimeValue, BlobID: blobID,
			TransferID: transferID, ManifestBytes: manifestBytes,
		})
	}
	list := filelist.List{Version: filelist.Version, Entries: entries}
	payload, err := list.Encode()
	if err != nil {
		return nil, "", err
	}
	return payload, list.Preview(), nil
}

func randomBytes(size int) ([]byte, error) {
	out := make([]byte, size)
	if _, err := rand.Read(out); err != nil {
		return nil, err
	}
	return out, nil
}

func (a *DesktopApp) localFileListPaths(ctx context.Context, eventID string) ([]string, bool, error) {
	raw, ok, err := a.store.GetMeta(ctx, localFileListMetaPrefix+eventID)
	if err != nil || !ok || raw == "" {
		return nil, false, err
	}
	var paths []string
	if err := json.Unmarshal([]byte(raw), &paths); err != nil {
		return nil, false, err
	}
	return paths, true, nil
}

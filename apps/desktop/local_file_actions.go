//go:build windows || darwin

package main

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/liaozzzzzz/necto/core/localstore"
)

// A preview is sent through Wails as a data URL. Keep it bounded so a large
// photo cannot freeze the webview or allocate an unbounded base64 string.
const maxLocalFilePreviewBytes = 12 << 20

var launchLocalPath = func(kind, path string) error {
	var command *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		if kind == "reveal" {
			command = exec.Command("open", "-R", path)
		} else {
			command = exec.Command("open", path)
		}
	case "windows":
		if kind == "reveal" {
			command = exec.Command("explorer", "/select,", path)
		} else {
			command = exec.Command("cmd", "/c", "start", "", path)
		}
	default:
		return errors.New("此操作仅支持桌面端")
	}
	return command.Start()
}

// localFilePathForTransfer resolves a recorded incoming file, not an arbitrary
// path supplied by the webview. Copies of one logical item can share a
// completed path, so an empty representative is resolved through its origin.
func (a *DesktopApp) localFilePathForTransfer(transferID string) (string, error) {
	id, err := hex.DecodeString(strings.TrimSpace(transferID))
	if err != nil || len(id) != 16 {
		return "", errors.New("无效的文件记录 ID")
	}
	ctx := context.Background()
	row, err := a.store.GetTransfer(ctx, id)
	if err != nil {
		return "", errors.New("找不到这条文件记录")
	}
	if row.Direction != localstore.TransferIn {
		return "", errors.New("只有接收完成的文件才能在这里打开。")
	}
	path := strings.TrimSpace(row.LocalPath)
	if path == "" && len(row.OriginDevice) == 16 && len(row.OriginID) == 16 {
		copies, listErr := a.store.ListTransfersByOrigin(ctx, row.OriginDevice, row.OriginID)
		if listErr == nil {
			for _, copy := range copies {
				if copy.Direction == localstore.TransferIn && strings.TrimSpace(copy.LocalPath) != "" {
					path = strings.TrimSpace(copy.LocalPath)
					break
				}
			}
		}
	}
	if path == "" {
		return "", errors.New("这条记录没有保存文件。")
	}
	if _, statErr := os.Stat(path); statErr != nil {
		return "", errors.New("文件已不在保存位置，可能已被移动或删除。")
	}
	return path, nil
}

// OpenLocalFile opens the saved file of a completed incoming transfer with the
// operating system's default application.
func (a *DesktopApp) OpenLocalFile(transferID string) error {
	path, err := a.localFilePathForTransfer(transferID)
	if err != nil {
		return err
	}
	if err := launchLocalPath("open", path); err != nil {
		return fmt.Errorf("打开文件失败：%w", err)
	}
	return nil
}

// RevealLocalFile selects the saved file in Finder or Explorer.
func (a *DesktopApp) RevealLocalFile(transferID string) error {
	path, err := a.localFilePathForTransfer(transferID)
	if err != nil {
		return err
	}
	if err := launchLocalPath("reveal", path); err != nil {
		return fmt.Errorf("显示文件位置失败：%w", err)
	}
	return nil
}

// GetLocalFilePreview returns a data URL for a saved image file. It returns an
// empty string (not an error) for non-image files or files too large to embed.
// The detail panel then simply keeps its regular file card.
func (a *DesktopApp) GetLocalFilePreview(transferID string) (string, error) {
	path, err := a.localFilePathForTransfer(transferID)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", errors.New("文件已不在保存位置，可能已被移动或删除。")
	}
	if info.Size() > maxLocalFilePreviewBytes {
		return "", nil
	}
	mime := localImageMIME(path)
	if mime == "" {
		// The transfer row stores the sender-provided MIME, which may be more
		// accurate for extensionless saved files. Only trust image values.
		if row, rowErr := a.localFileRowForPreview(transferID); rowErr == nil {
			candidate := strings.ToLower(strings.TrimSpace(row))
			if strings.HasPrefix(candidate, "image/") && !strings.ContainsAny(candidate, "; \t\r\n") {
				mime = candidate
			}
		}
	}
	if mime == "" {
		return "", nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("读取文件预览失败：%w", err)
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

func (a *DesktopApp) localFileRowForPreview(transferID string) (string, error) {
	id, err := hex.DecodeString(strings.TrimSpace(transferID))
	if err != nil || len(id) != 16 {
		return "", errors.New("无效的文件记录 ID")
	}
	row, err := a.store.GetTransfer(context.Background(), id)
	if err != nil || row.Mime == nil {
		return "", err
	}
	return *row.Mime, nil
}

func localImageMIME(path string) string {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".bmp":
		return "image/bmp"
	case ".avif":
		return "image/avif"
	case ".heic":
		return "image/heic"
	case ".heif":
		return "image/heif"
	case ".tif", ".tiff":
		return "image/tiff"
	default:
		return ""
	}
}

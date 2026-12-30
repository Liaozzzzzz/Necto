package service

import (
	"encoding/hex"
	"fmt"
	"strings"

	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/foldersync"
	"github.com/liaozzzzzz/necto/core/transfer"
)

// FoldersFromConfig converts validated [[folders]] entries into runtime
// options. A folder's stable wire id is derived from its configured name, so
// peers using the same name join the same sync scope.
func FoldersFromConfig(in []config.FolderConfig) ([]FolderOptions, error) {
	out := make([]FolderOptions, 0, len(in))
	for i, f := range in {
		role := strings.TrimSpace(f.Role)
		mode := transfer.ModeSync
		switch strings.TrimSpace(f.Mode) {
		case "sync", "":
			mode = transfer.ModeSync
			if role == "" {
				role = "sync"
			}
		case "backup":
			mode = transfer.ModeBackup
		default:
			return nil, fmt.Errorf("service: folder %d has unknown mode %q", i, f.Mode)
		}
		peers := make([][]byte, 0, len(f.Peers))
		for _, raw := range f.Peers {
			id, err := hex.DecodeString(strings.TrimSpace(raw))
			if err != nil || len(id) != 16 {
				return nil, fmt.Errorf("service: folder %d has invalid peer id %q", i, raw)
			}
			peers = append(peers, id)
		}
		name := strings.TrimSpace(f.Name)
		if name == "" {
			return nil, fmt.Errorf("service: folder %d has no name", i)
		}
		out = append(out, FolderOptions{
			ID: foldersync.FolderID(name), Name: name, Path: f.Path, Mode: mode, Role: role, Peers: peers,
		})
	}
	return out, nil
}

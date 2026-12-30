package config

import (
	"os"
	"path/filepath"
)

// DefaultDownloadDir returns the current user's system Downloads directory.
// Desktop configuration uses this when file.download_dir is empty, instead of
// appending an application-specific subdirectory.
func DefaultDownloadDir() string {
	if dir, err := systemDownloadDir(); err == nil && dir != "" {
		return filepath.Clean(dir)
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, "Downloads")
}

//go:build !darwin && !windows

package config

import (
	"bufio"
	"os"
	"path/filepath"
	"strings"
)

// systemDownloadDir follows the XDG user-dirs setting when it is available.
func systemDownloadDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	configHome := os.Getenv("XDG_CONFIG_HOME")
	if configHome == "" {
		configHome = filepath.Join(home, ".config")
	}
	file, err := os.Open(filepath.Join(configHome, "user-dirs.dirs"))
	if err != nil {
		return filepath.Join(home, "Downloads"), nil
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "XDG_DOWNLOAD_DIR=") {
			continue
		}
		value := strings.Trim(strings.TrimPrefix(line, "XDG_DOWNLOAD_DIR="), `"`)
		value = strings.ReplaceAll(value, "$HOME", home)
		if value == "" {
			break
		}
		if !filepath.IsAbs(value) {
			value = filepath.Join(home, value)
		}
		return value, nil
	}
	return filepath.Join(home, "Downloads"), nil
}

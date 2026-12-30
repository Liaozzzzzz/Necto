//go:build linux || freebsd || openbsd || netbsd

package platform

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/liaozzzzzz/necto/core/install"
)

func autostartDesktopPath() (string, error) {
	base := os.Getenv("XDG_CONFIG_HOME")
	if base == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		base = filepath.Join(home, ".config")
	}
	return filepath.Join(base, "autostart", install.DataName()+".desktop"), nil
}

// AutostartSupported reports whether the current OS autostart path is implemented.
func AutostartSupported() bool { return true }

// AutostartEnabled reports whether the XDG autostart entry exists.
func AutostartEnabled() (bool, error) {
	path, err := autostartDesktopPath()
	if err != nil {
		return false, fmt.Errorf("autostart: resolve config directory: %w", err)
	}
	if _, err := os.Stat(path); err == nil {
		return true, nil
	} else if os.IsNotExist(err) {
		return false, nil
	} else {
		return false, fmt.Errorf("autostart: stat desktop entry: %w", err)
	}
}

// SetAutostart installs or removes an XDG desktop autostart entry.
func SetAutostart(enabled bool) error {
	path, err := autostartDesktopPath()
	if err != nil {
		return fmt.Errorf("autostart: resolve config directory: %w", err)
	}
	if !enabled {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("autostart: remove desktop entry: %w", err)
		}
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("autostart: locate executable: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("autostart: create autostart directory: %w", err)
	}
	exec := strings.ReplaceAll(strings.ReplaceAll(exe, `\`, `\\`), `"`, `\"`)
	content := "[Desktop Entry]\nType=Application\nName=" + install.Name() + "\nComment=Tie your devices into one group\n" +
		`Exec="` + exec + `" --autostart` + "\n" +
		"Terminal=false\nX-GNOME-Autostart-enabled=true\n"
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		return fmt.Errorf("autostart: write desktop entry: %w", err)
	}
	return nil
}

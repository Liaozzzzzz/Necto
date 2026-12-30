//go:build windows

package platform

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/liaozzzzzz/necto/core/install"
	"golang.org/x/sys/windows/registry"
)

const (
	autostartRunKey = `Software\Microsoft\Windows\CurrentVersion\Run`
)

// autostartValue is scoped to the installed app identity so Necto and
// Necto Dev can both enable launch-at-login without overwriting each other.
func autostartValue() string { return install.Name() }

// AutostartSupported reports whether per-user login autostart is implemented.
func AutostartSupported() bool { return true }

// AutostartEnabled reports whether the current user's Run key points at Necto.
func AutostartEnabled() (bool, error) {
	key, err := registry.OpenKey(registry.CURRENT_USER, autostartRunKey, registry.QUERY_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("autostart: open Run key: %w", err)
	}
	defer key.Close()
	value, _, err := key.GetStringValue(autostartValue())
	if errors.Is(err, registry.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("autostart: read Run value: %w", err)
	}
	return strings.TrimSpace(value) != "", nil
}

// SetAutostart adds or removes the per-user HKCU Run entry. It never requests
// administrator rights.
func SetAutostart(enabled bool) error {
	key, _, err := registry.CreateKey(registry.CURRENT_USER, autostartRunKey,
		registry.QUERY_VALUE|registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("autostart: open Run key for writing: %w", err)
	}
	defer key.Close()
	if !enabled {
		if err := key.DeleteValue(autostartValue()); err != nil && !errors.Is(err, registry.ErrNotExist) {
			return fmt.Errorf("autostart: remove Run value: %w", err)
		}
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("autostart: locate executable: %w", err)
	}
	command := `"` + strings.ReplaceAll(exe, `"`, `\"`) + `" --autostart`
	if err := key.SetStringValue(autostartValue(), command); err != nil {
		return fmt.Errorf("autostart: write Run value: %w", err)
	}
	return nil
}

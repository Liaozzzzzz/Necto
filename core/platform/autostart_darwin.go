//go:build darwin

package platform

import (
	"encoding/xml"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/liaozzzzzz/necto/core/install"
)

func autostartLabel() string { return install.Identifier("com.necto.desktop") }

func autostartPlistPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Library", "LaunchAgents", autostartLabel()+".plist"), nil
}

// AutostartSupported reports whether the current OS autostart path is implemented.
func AutostartSupported() bool { return true }

// AutostartEnabled reports whether the LaunchAgent plist exists.
func AutostartEnabled() (bool, error) {
	path, err := autostartPlistPath()
	if err != nil {
		return false, fmt.Errorf("autostart: resolve LaunchAgents path: %w", err)
	}
	if _, err := os.Stat(path); err == nil {
		return true, nil
	} else if os.IsNotExist(err) {
		return false, nil
	} else {
		return false, fmt.Errorf("autostart: stat LaunchAgent: %w", err)
	}
}

// SetAutostart installs or removes a per-user LaunchAgent (RunAtLoad).
func SetAutostart(enabled bool) error {
	path, err := autostartPlistPath()
	if err != nil {
		return fmt.Errorf("autostart: resolve LaunchAgents path: %w", err)
	}
	if !enabled {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("autostart: remove LaunchAgent: %w", err)
		}
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("autostart: locate executable: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("autostart: create LaunchAgents directory: %w", err)
	}
	var b strings.Builder
	b.WriteString("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")
	b.WriteString("<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n")
	b.WriteString("<plist version=\"1.0\"><dict>\n")
	b.WriteString("  <key>Label</key><string>" + autostartLabel() + "</string>\n")
	b.WriteString("  <key>ProgramArguments</key><array>\n")
	b.WriteString("    <string>" + xmlEscape(exe) + "</string>\n")
	b.WriteString("    <string>--autostart</string>\n")
	b.WriteString("  </array>\n")
	b.WriteString("  <key>RunAtLoad</key><true/>\n")
	b.WriteString("  <key>ProcessType</key><string>Interactive</string>\n")
	b.WriteString("</dict></plist>\n")
	if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
		return fmt.Errorf("autostart: write LaunchAgent: %w", err)
	}
	return nil
}

func xmlEscape(value string) string {
	var b strings.Builder
	_ = xml.EscapeText(&b, []byte(value))
	return b.String()
}

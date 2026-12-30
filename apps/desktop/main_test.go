//go:build windows || darwin

package main

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestParseCLIOptions(t *testing.T) {
	opts, err := parseCLIOptions([]string{
		"--autostart",
		"--config", "D:/necto/custom.toml",
		"--wails-dev-unknown-flag",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !opts.autostart || opts.configPath != "D:/necto/custom.toml" || !opts.configExplicit || opts.noTray {
		t.Fatalf("parsed options = %+v", opts)
	}

	opts, err = parseCLIOptions([]string{"--config=other.toml", "--no-tray", "--version"})
	if err != nil || opts.configPath != "other.toml" || !opts.noTray || !opts.showVersion {
		t.Fatalf("parsed = %+v, err=%v", opts, err)
	}

	if _, err := parseCLIOptions([]string{"--config"}); err == nil {
		t.Fatal("missing --config value was accepted")
	}
	if _, err := parseCLIOptions([]string{"--config="}); err == nil {
		t.Fatal("empty --config value was accepted")
	}
}

func TestDesktopInstanceIDScopedToDataRoot(t *testing.T) {
	prod := desktopInstanceID(filepath.Join("data", "necto"))
	dev := desktopInstanceID(filepath.Join("data", "necto-dev"))
	same := desktopInstanceID(filepath.Join("data", ".", "necto"))
	if prod == dev {
		t.Fatal("different data roots share an instance id")
	}
	if prod != same {
		t.Fatal("same data root produced different instance ids")
	}
	if !strings.HasPrefix(prod, "com.necto.desktop.") {
		t.Fatalf("instance id = %q", prod)
	}
}

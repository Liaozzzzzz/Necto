//go:build windows || darwin

package main

import "testing"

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

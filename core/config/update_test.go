package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUpdateFilePreservesCommentsAndUnrelatedKeys(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "necto.toml")
	original := strings.Join([]string{
		"# keep this comment",
		"[device]",
		`name = "Old Laptop" # inline note`,
		"",
		"[clipboard]",
		"enabled = false",
		"poll_interval_ms = 750",
		"blocked_apps = [\"keepass.exe\"]",
		"",
		"[future]",
		"unknown = true",
		"",
	}, "\n")
	if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	err := UpdateFile(path,
		Value{Section: "device", Key: "name", Value: QuoteTOML("书房电脑")},
		Value{Section: "clipboard", Key: "enabled", Value: "true"},
	)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	text := string(got)
	for _, want := range []string{
		"# keep this comment",
		`name = "书房电脑" # inline note`,
		"enabled = true",
		"poll_interval_ms = 750",
		`blocked_apps = ["keepass.exe"]`,
		"[future]",
		"unknown = true",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("updated config missing %q:\n%s", want, text)
		}
	}
	cfg, warnings, err := Load(path, true)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Device.Name != "书房电脑" || !cfg.Clipboard.Enabled {
		t.Fatalf("loaded updated values = %+v", cfg.Device)
	}
	if !strings.Contains(strings.Join(warnings, "\n"), "future.unknown") {
		t.Fatalf("unknown-key warnings = %#v", warnings)
	}
}

func TestUpdateFileAddsMissingKeysAndSections(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "necto.toml")
	if err := UpdateFile(path,
		Value{Section: "clipboard", Key: "poll_interval_ms", Value: "500"},
		Value{Section: "device", Key: "name", Value: QuoteTOML("Desk")},
	); err != nil {
		t.Fatal(err)
	}
	if err := UpdateFile(path, Value{Section: "clipboard", Key: "enabled", Value: "true"}); err != nil {
		t.Fatal(err)
	}
	cfg, _, err := Load(path, true)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Clipboard.PollIntervalMs != 500 || !cfg.Clipboard.Enabled || cfg.Device.Name != "Desk" {
		t.Fatalf("values were not updated: device=%q clipboard=%+v", cfg.Device.Name, cfg.Clipboard)
	}
}

func TestUpdateFileRejectsInvalidKeysAndMultilineValues(t *testing.T) {
	path := filepath.Join(t.TempDir(), "necto.toml")
	if err := UpdateFile(path, Value{Section: "device", Key: "bad key", Value: "true"}); err == nil {
		t.Fatal("invalid key was accepted")
	}
	if err := UpdateFile(path, Value{Section: "device", Key: "name", Value: "a\nb"}); err == nil {
		t.Fatal("multiline value was accepted")
	}
}

func TestDesktopConfigPathHonorsEnvironment(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	t.Setenv("NECTO_ROOT", root)
	t.Setenv("NECTO_CONFIG", "")
	if got, want := DesktopConfigPath(), filepath.Join(root, "necto.toml"); got != want {
		t.Fatalf("DesktopConfigPath() = %q, want %q", got, want)
	}
	explicit := filepath.Join(t.TempDir(), "custom.toml")
	t.Setenv("NECTO_CONFIG", explicit)
	if got := DesktopConfigPath(); got != explicit {
		t.Fatalf("DesktopConfigPath() = %q, want %q", got, explicit)
	}
}

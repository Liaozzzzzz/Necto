package config

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestLoadFileDefaultsAndUnknownKeys(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "necto.toml")
	content := `
[web]
enabled = true
bind = "0.0.0.0:9090"
allowed_origins = ["https://Admin.Example.com/"]

[future]
unknown_key = true
`
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, warnings, err := Load(path, true)
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Web.Enabled || cfg.Web.Bind != "0.0.0.0:9090" {
		t.Fatalf("web overrides not loaded: %+v", cfg.Web)
	}
	if len(cfg.Web.AllowedOrigins) != 1 || cfg.Web.AllowedOrigins[0] != "https://admin.example.com" {
		t.Fatalf("origins = %#v", cfg.Web.AllowedOrigins)
	}
	if cfg.Clipboard.InlineThreshold != 256<<10 || cfg.Queue.EnvelopeBatch != 64 || cfg.Storage.QuotaBytes != 20<<30 {
		t.Fatalf("defaults were not retained: %+v", cfg)
	}
	if cfg.Queue.EnvelopeTTLHours != 168 || cfg.Queue.MaxEnvelopesPerDevice != 2000 ||
		cfg.Clipboard.AutoApplyMaxAgeMinutes != 10 || cfg.File.MaxConcurrentIncoming != 3 {
		t.Fatalf("new offline-backlog defaults were not applied: %+v", cfg)
	}
	if len(warnings) == 0 || !strings.Contains(strings.Join(warnings, "\n"), "future.unknown_key") {
		t.Fatalf("unknown key warnings = %#v", warnings)
	}
}

func TestEnvironmentOverrides(t *testing.T) {
	root := filepath.Join(t.TempDir(), "necto-data")
	t.Setenv("NECTO_ROOT", root)
	t.Setenv("NECTO_LOG", "debug")
	t.Setenv("NECTO_HUB", "quic://example.test:4433")
	t.Setenv("NECTO_NO_MDNS", "1")
	cfg, _, err := Load(filepath.Join(t.TempDir(), "missing.toml"), false)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Storage.Root != root || cfg.Log.Level != "debug" || cfg.Hub.URL != "quic://example.test:4433" || cfg.Network.MDNS {
		t.Fatalf("environment override failed: %+v", cfg)
	}
}

func TestMissingExplicitConfigFails(t *testing.T) {
	if _, _, err := Load(filepath.Join(t.TempDir(), "missing.toml"), true); err == nil {
		t.Fatal("missing explicit config file was silently accepted")
	}
}

func TestExampleConfigIsValidAndSilent(t *testing.T) {
	cfg, warnings, err := Load("../../deploy/necto.example.toml", true)
	if err != nil {
		t.Fatal(err)
	}
	if len(warnings) != 0 {
		t.Fatalf("example config has unknown keys: %v", warnings)
	}
	if !cfg.Web.Enabled || cfg.Web.Admin != "embed" {
		// Keep the sample directly runnable: it must enable the embedded admin.
		t.Fatalf("example web config is not runnable: %+v", cfg.Web)
	}
	if cfg.Storage.Root == "" || cfg.Storage.QuotaBytes <= 0 {
		t.Fatalf("example storage config is invalid: %+v", cfg.Storage)
	}
}

func TestValidationErrors(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(*Config)
	}{
		{"bad bind", func(c *Config) { c.Web.Bind = "localhost" }},
		{"bad port", func(c *Config) { c.Web.Bind = "127.0.0.1:99999" }},
		{"wildcard origin", func(c *Config) { c.Web.AllowedOrigins = []string{"*"} }},
		{"path in origin", func(c *Config) { c.Web.AllowedOrigins = []string{"https://example.com/admin"} }},
		{"poll too small", func(c *Config) { c.Clipboard.PollIntervalMs = 100 }},
		{"poll too large", func(c *Config) { c.Clipboard.PollIntervalMs = 3000 }},
		{"bad log level", func(c *Config) { c.Log.Level = "verbose" }},
		{"bad upload policy", func(c *Config) { c.File.UploadPolicy = "sometimes" }},
		{"empty admin mode", func(c *Config) { c.Web.Admin = "" }},
		{"empty root", func(c *Config) { c.Storage.Root = "" }},
		{"zero envelope ttl", func(c *Config) { c.Queue.EnvelopeTTLHours = 0 }},
		{"negative per-device cap", func(c *Config) { c.Queue.MaxEnvelopesPerDevice = -1 }},
		{"negative clip auto apply age", func(c *Config) { c.Clipboard.AutoApplyMaxAgeMinutes = -1 }},
		{"too many concurrent files", func(c *Config) { c.File.MaxConcurrentIncoming = 33 }},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			cfg := Default()
			test.mutate(&cfg)
			if err := cfg.Validate(); err == nil {
				t.Fatal("invalid configuration was accepted")
			}
		})
	}
}

func TestDesktopDownloadDirDefaultsToSystemDirectory(t *testing.T) {
	dir := t.TempDir()
	cfg, _, err := LoadDesktop(filepath.Join(dir, "missing.toml"), false)
	if err != nil {
		t.Fatal(err)
	}
	want := DefaultDownloadDir()
	if want == "" || !filepath.IsAbs(want) {
		t.Fatalf("default download dir = %q", want)
	}
	if cfg.File.DownloadDir != want {
		t.Fatalf("desktop download dir = %q, want %q", cfg.File.DownloadDir, want)
	}

	custom := filepath.Join(dir, "incoming")
	path := filepath.Join(dir, "necto.toml")
	if err := os.WriteFile(path, []byte("[file]\ndownload_dir = "+strconv.Quote(custom)+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, _, err = LoadDesktop(path, true)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.File.DownloadDir != custom {
		t.Fatalf("custom download dir = %q, want %q", cfg.File.DownloadDir, custom)
	}
}

func TestFileTransferSettingsDefaultsMatchApp(t *testing.T) {
	cfg := Default()
	if cfg.File.UploadPolicy != "eager" ||
		!cfg.File.AutoAccept ||
		cfg.File.MaxConcurrentIncoming != 3 ||
		cfg.File.MaxConcurrentOutgoing != 3 ||
		cfg.File.MaxFileBytes != 128<<20 ||
		cfg.File.SpoolMaxBytes != 1024<<20 ||
		cfg.File.SpoolTTLHours != 24 {
		t.Fatalf("file transfer defaults drifted from the App settings model: %+v", cfg.File)
	}
}

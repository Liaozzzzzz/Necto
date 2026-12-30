package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestServerMDNSServiceIsDeploymentConfig(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "necto.toml")
	if err := os.WriteFile(path, []byte("[network]\nmdns_service = \"_necto-dev._udp\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, _, err := Load(path, true)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Network.MDNSName != "_necto-dev._udp" {
		t.Fatalf("mdns_service = %q", cfg.Network.MDNSName)
	}

	bad := filepath.Join(dir, "bad.toml")
	if err := os.WriteFile(bad, []byte("[network]\nmdns_service = \"not-a-service\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Load(bad, true); err == nil {
		t.Fatal("invalid mdns_service was accepted")
	}
}

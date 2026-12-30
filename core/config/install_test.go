package config

import (
	"path/filepath"
	"testing"

	"github.com/liaozzzzzz/necto/core/install"
)

func TestDesktopRootFollowsInstallIdentity(t *testing.T) {
	t.Setenv("NECTO_ROOT", "")
	t.Setenv("NECTO_CONFIG", "")
	old := install.Variant
	t.Cleanup(func() { install.Variant = old })

	install.Variant = install.Dev
	if filepath.Base(DesktopRoot()) != "necto-dev" {
		t.Fatalf("dev desktop root = %q, want necto-dev", DesktopRoot())
	}
	if filepath.Base(filepath.Dir(DesktopConfigPath())) != "necto-dev" {
		t.Fatalf("dev desktop config path = %q", DesktopConfigPath())
	}

	install.Variant = install.Prod
	if filepath.Base(DesktopRoot()) != "necto" {
		t.Fatalf("prod desktop root = %q, want necto", DesktopRoot())
	}
	// Server defaults stay neutral even when this test binary inspected dev.
	if filepath.Base(DefaultRoot()) != "necto" {
		t.Fatalf("server DefaultRoot changed: %q", DefaultRoot())
	}
}

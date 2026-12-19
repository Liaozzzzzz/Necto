package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFolderConfigLoadAndValidate(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "necto.toml")
	content := `
[[folders]]
name = "Notes"
path = "` + filepath.ToSlash(filepath.Join(dir, "notes")) + `"
mode = "sync"

[[folders]]
name = "Backup"
path = "` + filepath.ToSlash(filepath.Join(dir, "backup")) + `"
mode = "backup"
role = "target"
peers = ["0123456789abcdef0123456789abcdef"]
`
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, warnings, err := Load(path, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(warnings) != 0 {
		t.Fatalf("folder config produced warnings: %v", warnings)
	}
	if len(cfg.Folders) != 2 || cfg.Folders[0].Mode != "sync" || cfg.Folders[1].Role != "target" {
		t.Fatalf("folders = %#v", cfg.Folders)
	}
	if cfg.Folders[0].Path != filepath.Join(dir, "notes") || cfg.Retention.VersionDays != 30 {
		t.Fatalf("folder path/default version_days = %#v, %d", cfg.Folders[0], cfg.Retention.VersionDays)
	}
}

func TestFolderConfigRejectsInvalidValues(t *testing.T) {
	cases := []string{
		`[[folders]]\nname="x"\npath="/tmp/x"\nmode="drop"`,
		`[[folders]]\nname="x"\npath="/tmp/x"\nmode="backup"`,
		`[[folders]]\nname="x"\npath="/tmp/x"\nmode="sync"\nrole="target"`,
		`[[folders]]\nname="x"\npath="/tmp/x"\nmode="sync"\npeers=["not-hex"]`,
		`[[folders]]\nname="x"\npath="/tmp/x"\nmode="sync"\n[[folders]]\nname="x"\npath="/tmp/y"\nmode="sync"`,
	}
	for i, content := range cases {
		path := filepath.Join(t.TempDir(), "necto.toml")
		content = strings.ReplaceAll(content, `\n`, "\n")
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, _, err := Load(path, true); err == nil {
			t.Fatalf("case %d was accepted: %s", i, content)
		}
	}
}

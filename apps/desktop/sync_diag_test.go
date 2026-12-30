//go:build windows || darwin

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/liaozzzzzz/necto/core/service"
)

func TestSyncDiagnosticLogWritesConnectionOutcome(t *testing.T) {
	root := t.TempDir()
	log := openSyncDiagnosticLog(root)
	log.connection(service.ConnectionEvent{Connected: true, Transport: "wss"})
	log.connection(service.ConnectionEvent{Error: "wss: dial tcp 192.0.2.1:8080: i/o timeout"})

	data, err := os.ReadFile(filepath.Join(root, "sync-diag.log"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if !strings.Contains(text, "event=connected transport=wss") {
		t.Fatalf("missing connected event: %q", text)
	}
	if !strings.Contains(text, "event=connection_failed error=") ||
		!strings.Contains(text, "i/o timeout") {
		t.Fatalf("missing raw connection error: %q", text)
	}
}

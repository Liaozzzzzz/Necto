//go:build windows || darwin

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime/debug"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/service"
)

const syncDiagnosticLimit = 1 << 20

// syncDiagnosticLog records hub connection lifecycle events to a small local
// file. The normal service logger is not persisted on Windows, so without
// this a reconnect loop only shows a friendly sentence in the UI and the raw
// transport error is lost. It contains addresses and error text, never clip
// content or keys.
type syncDiagnosticLog struct {
	mu   sync.Mutex
	path string
}

func openSyncDiagnosticLog(root string) *syncDiagnosticLog {
	path := filepath.Join(root, "sync-diag.log")
	if info, err := os.Stat(path); err == nil && info.Size() >= syncDiagnosticLimit {
		backup := path + ".1"
		_ = os.Remove(backup)
		_ = os.Rename(path, backup)
	}
	return &syncDiagnosticLog{path: path}
}

func (l *syncDiagnosticLog) write(format string, args ...any) {
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = fmt.Fprintf(f, "%s %s\n", time.Now().Format(time.RFC3339), fmt.Sprintf(format, args...))
}

func (l *syncDiagnosticLog) connection(ev service.ConnectionEvent) {
	if ev.Connected {
		l.write("event=connected transport=%s", ev.Transport)
		return
	}
	l.write("event=connection_failed error=%q", ev.Error)
}

func localBuildRevision() string {
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return "unknown"
	}
	var revision, modified string
	for _, setting := range info.Settings {
		switch setting.Key {
		case "vcs.revision":
			revision = setting.Value
		case "vcs.modified":
			modified = setting.Value
		}
	}
	if revision == "" {
		return "unknown"
	}
	if len(revision) > 12 {
		revision = revision[:12]
	}
	if modified == "true" {
		revision += "-dirty"
	}
	return revision
}

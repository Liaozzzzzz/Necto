package main

import (
	"context"
	"fmt"
	"path/filepath"
	"strconv"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/spool"
)

func (a *DesktopApp) spoolManager() (*spool.Manager, error) {
	a.mu.RLock()
	root := a.cfg.Storage.Root
	a.mu.RUnlock()
	chunks, err := cas.Open(filepath.Join(root, "chunks"))
	if err != nil {
		return nil, fmt.Errorf("desktop: open local chunk spool: %w", err)
	}
	return spool.New(chunks, a.store)
}

func (a *DesktopApp) currentSpoolSettings() spool.Settings {
	a.mu.RLock()
	cfg := a.cfg
	a.mu.RUnlock()
	return spool.Settings{MaxBytes: cfg.File.SpoolMaxBytes, TTLHours: cfg.File.SpoolTTLHours}
}

func (a *DesktopApp) spoolReport(ctx context.Context) (spool.Report, error) {
	manager, err := a.spoolManager()
	if err != nil {
		return spool.Report{}, err
	}
	return manager.Stats(ctx, a.now(), a.currentSpoolSettings())
}

// GetSpoolStatus reports the local, transfer-owned spool accounting used by
// the desktop settings "storage management" section.
func (a *DesktopApp) GetSpoolStatus() (spool.Report, error) {
	return a.spoolReport(context.Background())
}

// spoolCanAdmit applies the configured capacity gate to a new FileOffer.
// Capacity pressure first runs the normal reference-aware sweep, then reports
// whether the projected missing ciphertext still fits.
func (a *DesktopApp) spoolCanAdmit(required int64) bool {
	if required <= 0 {
		return true
	}
	report, err := a.CleanupStorage()
	if err != nil {
		var statsErr error
		report, statsErr = a.spoolReport(context.Background())
		if statsErr != nil {
			// Without reliable accounting, do not silently drop user data.
			return true
		}
	}
	return report.UsedBytes+required <= report.MaxBytes
}

// CleanupStorage runs the same reference-aware sweep as automatic cleanup and
// returns the refreshed storage-management view.
func (a *DesktopApp) CleanupStorage() (spool.Report, error) {
	manager, err := a.spoolManager()
	if err != nil {
		return spool.Report{}, err
	}
	return manager.Sweep(context.Background(), a.now(), a.currentSpoolSettings())
}

// UpdateSpoolSettings validates, persists and immediately applies the local
// spool policy. Lowering the limit triggers one sweep; active non-terminal
// chunks with progress are never removed.
func (a *DesktopApp) UpdateSpoolSettings(maxBytes int64, ttlHours int) (spool.Report, error) {
	settings := spool.Settings{MaxBytes: maxBytes, TTLHours: ttlHours}
	normalized, err := settings.Validate()
	if err != nil {
		return spool.Report{}, err
	}
	ctx := context.Background()
	if err := a.persistSpoolSettings(normalized); err != nil {
		return spool.Report{}, err
	}
	manager, err := a.spoolManager()
	if err != nil {
		return spool.Report{}, err
	}
	return manager.Sweep(ctx, a.now(), normalized)
}

func (a *DesktopApp) persistSpoolSettings(settings spool.Settings) error {
	if err := config.UpdateFile(a.configPath,
		config.Value{Section: "file", Key: "spool_max_bytes", Value: strconv.FormatInt(settings.MaxBytes, 10)},
		config.Value{Section: "file", Key: "spool_ttl_hours", Value: strconv.Itoa(settings.TTLHours)},
	); err != nil {
		return err
	}
	a.mu.Lock()
	a.cfg.File.SpoolMaxBytes = settings.MaxBytes
	a.cfg.File.SpoolTTLHours = settings.TTLHours
	a.mu.Unlock()
	return nil
}

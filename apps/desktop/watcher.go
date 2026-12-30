//go:build windows || darwin

package main

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/platform"
	"github.com/liaozzzzzz/necto/core/protocol"
)

var foregroundAppNamesFn = platform.ForegroundAppNames

func matchesBlockedApp(names, blocked []string) bool {
	for _, name := range names {
		base := strings.ToLower(strings.TrimSpace(filepath.Base(name)))
		whole := strings.ToLower(strings.TrimSpace(name))
		for _, entry := range blocked {
			pattern := strings.ToLower(strings.TrimSpace(entry))
			if pattern == "" {
				continue
			}
			// Config examples use Windows .exe names; also match the display
			// name without the suffix so the same list works on macOS.
			noExe := strings.TrimSuffix(pattern, ".exe")
			if base == pattern || whole == pattern || base == noExe || whole == noExe {
				return true
			}
		}
	}
	return false
}

func (a *DesktopApp) blockedByForegroundApp() bool {
	a.mu.RLock()
	blocked := append([]string(nil), a.cfg.Clipboard.BlockedApps...)
	a.mu.RUnlock()
	if len(blocked) == 0 {
		return false
	}
	names := foregroundAppNamesFn()
	return matchesBlockedApp(names, blocked)
}

func (a *DesktopApp) watcherInterval() time.Duration {
	a.mu.RLock()
	ms := a.cfg.Clipboard.PollIntervalMs
	a.mu.RUnlock()
	if ms < 300 {
		ms = 300
	}
	return time.Duration(ms) * time.Millisecond
}

// startWatcher starts the single clipboard polling goroutine. Callers hold no
// locks. A baseline read happens immediately so content already on the
// clipboard at launch is not mistaken for a new copy.
func (a *DesktopApp) startWatcher() {
	a.watchMu.Lock()
	defer a.watchMu.Unlock()
	if a.watchStop != nil {
		return
	}
	a.mu.RLock()
	enabled := a.cfg.Clipboard.Enabled
	paused := a.paused
	a.mu.RUnlock()
	if !enabled || paused {
		return
	}
	stop := make(chan struct{})
	done := make(chan struct{})
	a.watchStop, a.watchDone = stop, done
	a.mu.Lock()
	a.watching = true
	a.mu.Unlock()
	go a.runWatcher(stop, done, a.watcherInterval())
}

func (a *DesktopApp) stopWatcher() {
	a.watchMu.Lock()
	stop, done := a.watchStop, a.watchDone
	a.watchStop, a.watchDone = nil, nil
	if stop == nil {
		a.watchMu.Unlock()
		return
	}
	close(stop)
	a.watchMu.Unlock()
	<-done
	a.mu.Lock()
	a.watching = false
	a.mu.Unlock()
}

func (a *DesktopApp) restartWatcher() {
	a.stopWatcher()
	a.startWatcher()
}

func (a *DesktopApp) runWatcher(stop <-chan struct{}, done chan<- struct{}, interval time.Duration) {
	defer close(done)
	// Capture the original clipboard as a baseline; do not add it to history.
	_, _ = a.pollClipboard(false)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	var changeCh <-chan struct{}
	stopNotify := func() {}
	if notifier, ok := a.clipboard.(platform.ClipboardNotifier); ok {
		changeCh, stopNotify = notifier.SubscribeChanges()
		defer stopNotify()
	}
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			_, _ = a.pollClipboard(false)
		case <-changeCh:
			_, _ = a.pollClipboard(false)
		}
	}
}

func (a *DesktopApp) pollClipboard(manual bool) (CaptureResult, error) {
	if !manual {
		a.refreshPauseExpiry()
	}

	// System clipboard access is serialized against ApplyEvent. This closes the
	// race where our own write is observed by the watcher before the baseline
	// has been advanced.
	//
	// Design invariant I9: nothing slow may run inside this critical section.
	// The heuristic scan below still does (it is bounded only by
	// clipboard.max_capture_bytes, 64 MiB default), which lets a single slow
	// custom rule stall a remote ApplyEvent. Design §8.2 requires either
	// moving detection after unlockClipboard() or a per-document scan budget.
	a.clipMu.Lock()
	clipboardLocked := true
	unlockClipboard := func() {
		if clipboardLocked {
			clipboardLocked = false
			a.clipMu.Unlock()
		}
	}
	defer unlockClipboard()

	revisioner, hasRevision := a.clipboard.(platform.ClipboardRevisioner)
	if !manual {
		a.mu.RLock()
		paused := a.paused
		a.mu.RUnlock()
		if paused {
			// Pausing promises not to read clipboard content. With a revision
			// counter we can still advance the baseline cheaply, so resuming
			// will not replay a copy made while paused.
			if hasRevision {
				rev := revisioner.Revision()
				a.mu.Lock()
				a.clipboardBaseline = true
				a.lastRevision = rev
				a.mu.Unlock()
			}
			return CaptureResult{Reason: "paused"}, nil
		}
	}
	var revBefore, revAfter uint64
	if hasRevision {
		revBefore = revisioner.Revision()
	}
	raw, err := a.clipboard.Snapshot()
	if err != nil {
		a.setLastError(err)
		return CaptureResult{Reason: "unavailable"}, err
	}
	if hasRevision {
		revAfter = revisioner.Revision()
		if revBefore != revAfter {
			// The clipboard changed while it was being read. Leave the baseline
			// untouched; the next tick sees a stable revision and captures it.
			return CaptureResult{Reason: "changing"}, nil
		}
	}

	primaryKind, primaryPayload, primaryMime, hasPrimary := protocol.ClipKind(0), []byte(nil), "", false
	if raw != nil && !raw.Sensitive {
		primaryKind, primaryPayload, primaryMime, hasPrimary = raw.Primary()
	}
	blockedApp := false
	if raw != nil && !raw.Sensitive && hasPrimary {
		blockedApp = a.blockedByForegroundApp()
	}
	nowMs := a.now().UnixMilli()
	a.mu.Lock()
	firstRead := !a.clipboardBaseline
	if firstRead {
		a.clipboardBaseline = true
		if hasRevision {
			a.lastRevision = revBefore
		}
		if raw != nil && !raw.Sensitive && hasPrimary {
			a.lastFingerprint = fingerprint(string(primaryPayload))
		}
	}
	if raw == nil {
		if hasRevision {
			a.lastRevision = revBefore
		}
		a.mu.Unlock()
		return CaptureResult{Reason: "empty"}, nil
	}
	if raw.Sensitive {
		a.sensitiveSkipped++
		if hasRevision {
			a.lastRevision = revBefore
		}
		a.mu.Unlock()
		a.notifyStatus()
		return CaptureResult{Reason: "sensitive"}, nil
	}
	if blockedApp {
		a.sensitiveSkipped++
		if hasRevision {
			a.lastRevision = revBefore
		}
		a.mu.Unlock()
		a.notifyStatus()
		return CaptureResult{Reason: "blocked"}, nil
	}
	if !hasPrimary {
		if hasRevision {
			a.lastRevision = revBefore
		}
		a.mu.Unlock()
		return CaptureResult{Reason: "empty"}, nil
	}

	fp := fingerprint(string(primaryPayload))
	if !manual {
		if hasRevision {
			if revBefore == a.lastRevision {
				a.mu.Unlock()
				return CaptureResult{Reason: "unchanged"}, nil
			}
			// A new revision is a new copy, even when the text is identical.
			a.lastRevision = revBefore
		} else if fp == a.lastFingerprint {
			a.mu.Unlock()
			return CaptureResult{Reason: "unchanged"}, nil
		}
	} else {
		if hasRevision {
			a.lastRevision = revBefore
		}
		a.clipboardBaseline = true
	}
	a.lastFingerprint = fp
	maxBytes := a.cfg.Clipboard.MaxCaptureBytes
	maxAgeDays := a.cfg.Retention.ClipMaxAgeDays
	maxItems := a.cfg.Retention.ClipMaxItems
	a.mu.Unlock()

	if maxBytes > 0 && int64(len(primaryPayload)) > maxBytes {
		return CaptureResult{Reason: "too_large"}, nil
	}

	// I9: runs while clipMu is held — see the note above and design §8.2.
	// I5: an internal detection failure must surface as sensitive, never as a
	// miss, so this helper can only return a flag, not an error.
	flags := detectClipboardSensitiveFlags(primaryKind, primaryPayload, raw.Text)
	// The snapshot is captured and the baseline advanced; release the
	// clipboard lock before the capture publishes (DB write + network send)
	// and prunes, so a remote ApplyEvent is not blocked behind the outbox.
	unlockClipboard()
	publish := !flags.Sensitive
	var ev localstore.Event
	if primaryKind == protocol.KindText {
		ev, err = a.captureText(context.Background(), string(primaryPayload), nowMs, flags, publish)
	} else if primaryKind == protocol.KindFileList {
		ev, err = a.captureFileList(context.Background(), raw.Files, nowMs)
	} else {
		ev, err = a.captureRich(context.Background(), primaryKind, primaryPayload, raw.Text, primaryMime, nowMs, flags, publish)
	}
	if err != nil {
		a.setLastError(err)
		return CaptureResult{}, fmt.Errorf("保存剪贴板历史失败：%w", err)
	}
	if manual && publish {
		// "发送当前剪贴板" is an explicit send; an automatic watcher capture
		// stays "本机" in the content list.
		a.markEventSentByUser(&ev)
	}
	a.mu.Lock()
	a.captures++
	a.mu.Unlock()
	if _, err := a.store.Prune(context.Background(), nowMs, maxAgeDays, maxItems); err != nil {
		a.setLastError(err)
	} else {
		a.setLastError(nil)
	}
	view := toHistoryEvent(ev)
	a.notifyHistory()
	return CaptureResult{Captured: true, Reason: "captured", Event: &view}, nil
}

// CaptureCurrentClipboard adds the current system clipboard text to local
// history, even while automatic capture is paused. It is explicit user action
// and never sends anything over the network.
func (a *DesktopApp) CaptureCurrentClipboard() (CaptureResult, error) {
	return a.pollClipboard(true)
}

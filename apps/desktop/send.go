//go:build windows || darwin

package main

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/liaozzzzzz/necto/core/protocol"
)

// SendText publishes text entered in the proactive-send page. The composer
// text is kept out of the system clipboard, but the outgoing event is still
// part of local clipboard history so the user can see and retry it like any
// other send. An empty value is rejected before anything is stored. Text
// matched by the sensitive-content heuristics is stored locally with its
// marker instead of being published; the caller can inspect Event.Sensitive
// and send it later through the one-shot confirmation in history.
func (a *DesktopApp) SendText(text string) (HistoryEvent, error) {
	if strings.TrimSpace(text) == "" {
		return HistoryEvent{}, errors.New("请输入要发送的文字。")
	}
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return HistoryEvent{}, errors.New("请先完成配对，再发送内容。")
	}

	nowMs := a.now().UnixMilli()
	flags := detectClipboardSensitiveFlags(protocol.KindText, []byte(text), "")
	ev, err := a.captureText(context.Background(), text, nowMs, flags, !flags.Sensitive)
	if err != nil {
		return HistoryEvent{}, fmt.Errorf("发送文字失败：%w", err)
	}
	if !flags.Sensitive {
		a.markEventSentByUser(&ev)
	}

	a.mu.RLock()
	maxAgeDays := a.cfg.Retention.ClipMaxAgeDays
	maxItems := a.cfg.Retention.ClipMaxItems
	a.mu.RUnlock()
	if _, pruneErr := a.store.Prune(context.Background(), nowMs, maxAgeDays, maxItems); pruneErr != nil {
		a.setLastError(pruneErr)
	} else {
		a.setLastError(nil)
	}
	a.notifyHistory()
	return toHistoryEvent(ev), nil
}

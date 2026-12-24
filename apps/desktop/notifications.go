//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"strings"

	"github.com/gen2brain/beeep"
	"github.com/liaozzzzzz/necto/core/notify"
	"github.com/liaozzzzzz/necto/core/service"
)

const eventNotificationReceived = "notification:received"

// desktopNotification is the Wails-facing view of one mirrored phone
// notification. Text is what the phone published; nothing was stored in
// necto.db. pendingNotifications holds it in memory only until the UI drains it.
type desktopNotification struct {
	ID           string `json:"id"`
	AppName      string `json:"app_name"`
	Package      string `json:"package"`
	Title        string `json:"title"`
	Text         string `json:"text"`
	PostedAtMs   int64  `json:"posted_at_ms"`
	Replyable    bool   `json:"replyable"`
	Origin       string `json:"origin"`
	OriginName   string `json:"origin_name"`
	ReceivedAtMs int64  `json:"received_at_ms"`
}

func (a *DesktopApp) queueNotification(n service.IncomingNotification) {
	originID := append([]byte(nil), n.Origin...)
	originName := ""
	if peer, err := a.store.GetPeer(context.Background(), originID); err == nil && strings.TrimSpace(peer.Name) != "" {
		originName = peer.Name
	} else {
		originName = hexID(originID)
		if len(originName) > 8 {
			originName = originName[:8]
		}
	}
	title, text := "", ""
	if n.Notification.Title != nil {
		title = *n.Notification.Title
	}
	if n.Notification.Text != nil {
		text = *n.Notification.Text
	}
	view := desktopNotification{
		ID: hexID(n.Notification.ID), AppName: n.Notification.AppName, Package: n.Notification.Package,
		Title: title, Text: text, PostedAtMs: n.Notification.PostedAtMs, Replyable: n.Notification.Replyable,
		Origin: hexID(originID), OriginName: originName, ReceivedAtMs: n.ReceivedAtMs,
	}
	a.notificationsMu.Lock()
	a.pendingNotifications = append(a.pendingNotifications, view)
	if len(a.pendingNotifications) > 20 {
		a.pendingNotifications = a.pendingNotifications[len(a.pendingNotifications)-20:]
	}
	a.notificationsMu.Unlock()
	a.emit(eventNotificationReceived, view)
	go notifyDesktop(view)
}

func truncateRunes(text string, max int) string {
	runes := []rune(text)
	if len(runes) <= max {
		return text
	}
	return string(runes[:max]) + "…"
}

// notifyDesktop shows the mirrored notification through the OS notification
// center as a companion to the in-app reply card. It is best effort: a denied
// notification permission must never affect sync.
func notifyDesktop(view desktopNotification) {
	title := view.AppName
	if view.Title != "" {
		title = view.Title
	}
	message := view.Text
	if message == "" {
		message = view.AppName
	}
	_ = beeep.Notify(
		"Necto · "+truncateRunes(title, 80), truncateRunes(message, 300), "",
	)
}

// GetPendingNotifications returns mirrored notifications that arrived before
// the WebView subscribed, then clears the in-memory mailbox.
func (a *DesktopApp) GetPendingNotifications() []desktopNotification {
	a.notificationsMu.Lock()
	defer a.notificationsMu.Unlock()
	out := append([]desktopNotification(nil), a.pendingNotifications...)
	a.pendingNotifications = nil
	return out
}

// ReplyNotification sends a NotifyReply back to the phone that posted the
// notification. The reply is encrypted like any other envelope.
func (a *DesktopApp) ReplyNotification(notificationID, origin, text string) (bool, error) {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return false, errors.New("尚未连接同步服务，无法回复通知")
	}
	id, err := hex.DecodeString(notificationID)
	if err != nil || len(id) != notify.IDSize {
		return false, errors.New("通知 ID 无效")
	}
	originID, err := hex.DecodeString(origin)
	if err != nil || len(originID) != notify.IDSize {
		return false, errors.New("通知来源设备无效")
	}
	if strings.TrimSpace(text) == "" {
		return false, errors.New("回复内容不能为空")
	}
	if err := rt.service.SendNotificationReply(context.Background(), id, originID, text); err != nil {
		return false, err
	}
	return true, nil
}

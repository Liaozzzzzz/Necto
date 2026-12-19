//go:build windows || darwin

package main

import (
	_ "embed"
	"fmt"
	"log"
	"runtime"
	"sync"
	"time"

	"fyne.io/systray"
)

//go:embed build/tray.ico
var trayICO []byte

//go:embed build/tray.png
var trayPNG []byte

// trayManager owns the third-party systray loop (Wails 2 has no native tray
// API) and keeps its labels in sync with the local desktop runtime.
type trayManager struct {
	app     *DesktopApp
	show    func()
	quit    func()
	startFn func()
	endFn   func()

	mu          sync.Mutex
	started     bool
	stopped     bool
	ready       chan struct{}
	readyOnce   sync.Once
	statusItem  *systray.MenuItem
	toggleItem  *systray.MenuItem
	pause60Item *systray.MenuItem
	exitCh      chan struct{}
}

func newTrayManager(app *DesktopApp, show, quit func()) *trayManager {
	t := &trayManager{
		app:    app,
		show:   show,
		quit:   quit,
		exitCh: make(chan struct{}),
		ready:  make(chan struct{}),
	}
	t.startFn, t.endFn = systray.RunWithExternalLoop(t.onReady, t.onExit)
	return t
}

// waitReady reports whether systray initialized and onReady finished. fyne's
// RunWithExternalLoop does not return an error, so readiness is the only way a
// caller can fall back to a normal window when tray creation fails.
func (t *trayManager) waitReady(timeout time.Duration) bool {
	select {
	case <-t.ready:
		return true
	case <-time.After(timeout):
		return false
	}
}

func (t *trayManager) start() {
	t.mu.Lock()
	if t.started {
		t.mu.Unlock()
		return
	}
	t.started = true
	t.mu.Unlock()
	t.startFn()
	t.refresh()
}

func (t *trayManager) stop() {
	t.mu.Lock()
	if !t.started || t.stopped {
		t.mu.Unlock()
		return
	}
	t.stopped = true
	t.mu.Unlock()
	t.endFn()
}

func (t *trayManager) onReady() {
	if runtime.GOOS == "windows" {
		systray.SetIcon(trayICO)
	} else {
		systray.SetIcon(trayPNG)
	}
	systray.SetTooltip("Necto · 结绳")
	systray.SetOnTapped(t.show)

	openItem := systray.AddMenuItem("打开 Necto", "显示 Necto 窗口")
	systray.AddSeparator()
	t.mu.Lock()
	t.statusItem = systray.AddMenuItem("正在读取状态…", "本机剪贴板监听与历史状态")
	t.statusItem.Disable()
	t.toggleItem = systray.AddMenuItem("暂停剪贴板捕获", "暂停或恢复本机剪贴板监听")
	t.pause60Item = systray.AddMenuItem("暂停 60 分钟", "暂停 60 分钟后自动恢复")
	t.mu.Unlock()
	systray.AddSeparator()
	quitItem := systray.AddMenuItem("退出 Necto", "停止监听并退出桌面端")

	go func() {
		for {
			select {
			case <-openItem.ClickedCh:
				t.show()
			case <-t.toggleItem.ClickedCh:
				t.togglePause()
			case <-t.pause60Item.ClickedCh:
				_, _ = t.app.PauseFor(60)
			case <-quitItem.ClickedCh:
				t.quit()
				return
			case <-t.exitCh:
				return
			}
		}
	}()
	// The start callback can run before onReady finishes, so refresh once more
	// here after every menu item exists.
	t.refresh()
	t.readyOnce.Do(func() { close(t.ready) })
}

func (t *trayManager) onExit() {
	t.mu.Lock()
	select {
	case <-t.exitCh:
	default:
		close(t.exitCh)
	}
	t.mu.Unlock()
}

func (t *trayManager) togglePause() {
	status, err := t.app.GetStatus()
	if err != nil {
		log.Printf("necto tray: get status: %v", err)
		return
	}
	if _, err := t.app.SetPaused(!status.Paused); err != nil {
		log.Printf("necto tray: set paused: %v", err)
	}
	t.refresh()
}

func (t *trayManager) refresh() {
	status, err := t.app.GetStatus()
	if err != nil {
		log.Printf("necto tray: get status: %v", err)
		return
	}
	label := ""
	toggleLabel := ""
	switch {
	case !status.Paired && status.Revoked:
		label = "已被撤销 · 等待重新配对"
		toggleLabel = "重新配对后才可监听"
	case !status.Paired:
		label = "未连接 NAS · 等待配对"
		toggleLabel = "连接 NAS 后才可监听"
	case status.Paused && status.PausedUntilMs > 0:
		label = fmt.Sprintf("已暂停 · %s 后恢复", humanRemaining(status.PausedUntilMs))
		toggleLabel = "立即恢复剪贴板捕获"
	case status.Paused:
		label = "已暂停剪贴板捕获"
		toggleLabel = "恢复剪贴板捕获"
	case status.LastError != "":
		label = "剪贴板后端不可用"
		toggleLabel = "暂停剪贴板捕获"
	default:
		label = fmt.Sprintf("正在监听剪贴板 · %d 条历史", status.HistoryCount)
		toggleLabel = "暂停剪贴板捕获"
	}
	t.mu.Lock()
	statusItem, toggleItem, pause60 := t.statusItem, t.toggleItem, t.pause60Item
	t.mu.Unlock()
	if statusItem != nil {
		statusItem.SetTitle(label)
	}
	if toggleItem != nil {
		toggleItem.SetTitle(toggleLabel)
		if status.Paired {
			toggleItem.Enable()
		} else {
			toggleItem.Disable()
		}
	}
	if pause60 != nil {
		if status.Paused || !status.Paired {
			pause60.Disable()
		} else {
			pause60.Enable()
		}
	}
	systray.SetTooltip("Necto · " + label)
}

func humanRemaining(untilMs int64) string {
	remaining := untilMs - time.Now().UnixMilli()
	if remaining <= 0 {
		return "稍后"
	}
	minutes := (remaining + 59_999) / 60_000
	if minutes >= 60 {
		return fmt.Sprintf("%d 小时 %d 分钟", minutes/60, minutes%60)
	}
	return fmt.Sprintf("%d 分钟", minutes)
}

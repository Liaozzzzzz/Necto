//go:build windows

package platform

import (
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	nectoWatchUser32            = windows.NewLazySystemDLL("user32.dll")
	nectoWatchKernel32          = windows.NewLazySystemDLL("kernel32.dll")
	procGetModuleHandleW        = nectoWatchKernel32.NewProc("GetModuleHandleW")
	procRegisterClassExW        = nectoWatchUser32.NewProc("RegisterClassExW")
	procCreateWindowExW         = nectoWatchUser32.NewProc("CreateWindowExW")
	procDefWindowProcW          = nectoWatchUser32.NewProc("DefWindowProcW")
	procGetMessageW             = nectoWatchUser32.NewProc("GetMessageW")
	procTranslateMessage        = nectoWatchUser32.NewProc("TranslateMessage")
	procDispatchMessageW        = nectoWatchUser32.NewProc("DispatchMessageW")
	procPostMessageW            = nectoWatchUser32.NewProc("PostMessageW")
	procPostQuitMessage         = nectoWatchUser32.NewProc("PostQuitMessage")
	procDestroyWindow           = nectoWatchUser32.NewProc("DestroyWindow")
	procAddClipboardListener    = nectoWatchUser32.NewProc("AddClipboardFormatListener")
	procRemoveClipboardListener = nectoWatchUser32.NewProc("RemoveClipboardFormatListener")
)

const (
	wmClipboardUpdate = 0x031D
	wmClose           = 0x0010
	hwndMessage       = ^uintptr(2) // HWND_MESSAGE == (HWND)-3
)

type windowClassEx struct {
	cbSize        uint32
	style         uint32
	lpfnWndProc   uintptr
	cbClsExtra    int32
	cbWndExtra    int32
	hInstance     uintptr
	hIcon         uintptr
	hCursor       uintptr
	hbrBackground uintptr
	lpszMenuName  *uint16
	lpszClassName *uint16
	hIconSm       uintptr
}

type msgStruct struct {
	hwnd     uintptr
	message  uint32
	wParam   uintptr
	lParam   uintptr
	time     uint32
	pt       struct{ x, y int32 }
	lPrivate uint32
}

type clipboardWatchState struct {
	mu    sync.RWMutex
	chans map[uintptr]chan struct{}
}

var clipboardWatches = &clipboardWatchState{chans: make(map[uintptr]chan struct{})}

// clipboardWatchProc is allocated once because syscall.NewCallback requires a
// stable code pointer for the lifetime of the process.
var clipboardWatchProc = syscall.NewCallback(func(hwnd, msg, wParam, lParam uintptr) uintptr {
	switch uint32(msg) {
	case wmClipboardUpdate:
		clipboardWatches.mu.RLock()
		ch := clipboardWatches.chans[hwnd]
		clipboardWatches.mu.RUnlock()
		if ch != nil {
			select {
			case ch <- struct{}{}:
			default:
			}
		}
		return 0
	case wmClose:
		_, _, _ = procRemoveClipboardListener.Call(hwnd)
		_, _, _ = procDestroyWindow.Call(hwnd)
		_, _, _ = procPostQuitMessage.Call(0)
		return 0
	default:
		ret, _, _ := procDefWindowProcW.Call(hwnd, msg, wParam, lParam)
		return ret
	}
})

// SubscribeChanges installs an AddClipboardFormatListener on a hidden
// message-only window owned by a dedicated locked OS thread. The existing
// polling ticker remains as a safety net; a WM_CLIPBOARDUPDATE wakes the
// watcher immediately.
func (windowsClipboard) SubscribeChanges() (<-chan struct{}, func()) {
	events := make(chan struct{}, 1)
	stopOnce := sync.Once{}
	stopCh := make(chan struct{})
	done := make(chan struct{})
	var hwndRef atomic.Uintptr
	go func() {
		defer close(done)
		defer close(events)
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		className, _ := windows.UTF16PtrFromString("NectoClipboardWatcher")
		hinst, _, _ := procGetModuleHandleW.Call(0)
		wc := windowClassEx{
			cbSize: uint32(unsafe.Sizeof(windowClassEx{})), lpfnWndProc: clipboardWatchProc,
			hInstance: hinst, lpszClassName: className,
		}
		_, _, _ = procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))
		hwnd, _, _ := procCreateWindowExW.Call(0, uintptr(unsafe.Pointer(className)), 0, 0,
			0, 0, 0, 0, hwndMessage, 0, hinst, 0)
		if hwnd == 0 {
			return
		}
		hwndRef.Store(hwnd)
		clipboardWatches.mu.Lock()
		clipboardWatches.chans[hwnd] = events
		clipboardWatches.mu.Unlock()
		if ok, _, _ := procAddClipboardListener.Call(hwnd); ok == 0 {
			clipboardWatches.mu.Lock()
			delete(clipboardWatches.chans, hwnd)
			clipboardWatches.mu.Unlock()
			_, _, _ = procPostMessageW.Call(hwnd, wmClose, 0, 0)
		}
		select {
		case <-stopCh:
			_, _, _ = procPostMessageW.Call(hwnd, wmClose, 0, 0)
		default:
		}
		var msg msgStruct
		for {
			r, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
			if int32(r) <= 0 {
				break
			}
			_, _, _ = procTranslateMessage.Call(uintptr(unsafe.Pointer(&msg)))
			_, _, _ = procDispatchMessageW.Call(uintptr(unsafe.Pointer(&msg)))
		}
		clipboardWatches.mu.Lock()
		delete(clipboardWatches.chans, hwnd)
		clipboardWatches.mu.Unlock()
	}()
	stop := func() {
		stopOnce.Do(func() {
			// Posting WM_CLOSE from a goroutine wakes the message loop; the
			// watcher thread removes its listener and exits.
			close(stopCh)
			if hwnd := hwndRef.Load(); hwnd != 0 {
				_, _, _ = procPostMessageW.Call(hwnd, wmClose, 0, 0)
			}
			<-done
		})
	}
	return events, stop
}

var _ ClipboardNotifier = windowsClipboard{}

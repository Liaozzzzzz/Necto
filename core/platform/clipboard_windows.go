//go:build windows

package platform

import (
	"errors"
	"fmt"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	cfUnicodeText = 13
	gmemMoveable  = 0x0002
)

var (
	user32                      = windows.NewLazySystemDLL("user32.dll")
	kernel32                    = windows.NewLazySystemDLL("kernel32.dll")
	procOpenClipboard           = user32.NewProc("OpenClipboard")
	procCloseClipboard          = user32.NewProc("CloseClipboard")
	procEmptyClipboard          = user32.NewProc("EmptyClipboard")
	procGetClipboardData        = user32.NewProc("GetClipboardData")
	procSetClipboardData        = user32.NewProc("SetClipboardData")
	procIsClipboardFormatAvail  = user32.NewProc("IsClipboardFormatAvailable")
	procGetClipboardSequenceNum = user32.NewProc("GetClipboardSequenceNumber")
	procRegisterClipboardFormat = user32.NewProc("RegisterClipboardFormatW")
	procGlobalAlloc             = kernel32.NewProc("GlobalAlloc")
	procGlobalFree              = kernel32.NewProc("GlobalFree")
	procGlobalLock              = kernel32.NewProc("GlobalLock")
	procGlobalUnlock            = kernel32.NewProc("GlobalUnlock")
	procGlobalSize              = kernel32.NewProc("GlobalSize")

	excludeFormatOnce sync.Once
	excludeFormat     uint32
)

type windowsClipboard struct{}

func newClipboardBackend() ClipboardBackend { return windowsClipboard{} }

func excludedFromMonitorFormat() uint32 {
	excludeFormatOnce.Do(func() {
		name, err := windows.UTF16PtrFromString("ExcludeClipboardContentFromMonitorProcessing")
		if err != nil {
			return
		}
		format, _, _ := procRegisterClipboardFormat.Call(uintptr(unsafe.Pointer(name)))
		excludeFormat = uint32(format)
	})
	return excludeFormat
}

// openClipboard follows docs/platform.md §1.2: a failed open usually means
// another application is using the clipboard, so retry briefly and then skip
// this poll.
func openClipboard() bool {
	for i := 0; i < 5; i++ {
		if ok, _, _ := procOpenClipboard.Call(0); ok != 0 {
			return true
		}
		time.Sleep(20 * time.Millisecond)
	}
	return false
}

func closeClipboard() {
	_, _, _ = procCloseClipboard.Call()
}

func formatAvailable(format uint32) bool {
	if format == 0 {
		return false
	}
	ok, _, _ := procIsClipboardFormatAvail.Call(uintptr(format))
	return ok != 0
}

func (windowsClipboard) Snapshot() (*RawClip, error) {
	if !openClipboard() {
		return nil, nil
	}
	defer closeClipboard()

	if formatAvailable(excludedFromMonitorFormat()) {
		return &RawClip{Sensitive: true}, nil
	}
	if !formatAvailable(cfUnicodeText) {
		return nil, nil
	}
	handle, _, callErr := procGetClipboardData.Call(cfUnicodeText)
	if handle == 0 {
		return nil, nil
	}
	ptr, _, _ := procGlobalLock.Call(handle)
	if ptr == 0 {
		return nil, fmt.Errorf("clipboard: GlobalLock failed: %w", callErr)
	}
	defer procGlobalUnlock.Call(handle)
	size, _, _ := procGlobalSize.Call(handle)
	if size < 2 || size%2 != 0 {
		return nil, nil
	}
	utf16 := unsafe.Slice(utf16Pointer(ptr), size/2)
	return &RawClip{Text: windows.UTF16ToString(utf16)}, nil
}

// Revision returns the system clipboard sequence number. It is safe to call
// without opening the clipboard and changes whenever its contents are updated.
func (windowsClipboard) Revision() uint64 {
	value, _, _ := procGetClipboardSequenceNum.Call()
	return uint64(value)
}

func (windowsClipboard) WriteText(text string) error {
	utf16, err := windows.UTF16FromString(text)
	if err != nil {
		return fmt.Errorf("clipboard: encode text: %w", err)
	}
	size := uintptr(len(utf16) * 2)
	handle, _, allocErr := procGlobalAlloc.Call(gmemMoveable, size)
	if handle == 0 {
		return fmt.Errorf("clipboard: GlobalAlloc failed: %w", allocErr)
	}
	ptr, _, _ := procGlobalLock.Call(handle)
	if ptr == 0 {
		_, _, _ = procGlobalFree.Call(handle)
		return errors.New("clipboard: GlobalLock failed")
	}
	copy(unsafe.Slice(utf16Pointer(ptr), len(utf16)), utf16)
	_, _, _ = procGlobalUnlock.Call(handle)

	if !openClipboard() {
		_, _, _ = procGlobalFree.Call(handle)
		return errors.New("clipboard: cannot open clipboard")
	}
	if ok, _, _ := procEmptyClipboard.Call(); ok == 0 {
		closeClipboard()
		_, _, _ = procGlobalFree.Call(handle)
		return errors.New("clipboard: EmptyClipboard failed")
	}
	// After SetClipboardData succeeds, the system owns handle and it must not
	// be freed by us (docs/platform.md §1.3).
	if ok, _, setErr := procSetClipboardData.Call(cfUnicodeText, handle); ok == 0 {
		closeClipboard()
		_, _, _ = procGlobalFree.Call(handle)
		return fmt.Errorf("clipboard: SetClipboardData failed: %w", setErr)
	}
	closeClipboard()
	return nil
}

var _ ClipboardBackend = windowsClipboard{}
var _ ClipboardRevisioner = windowsClipboard{}

// utf16Pointer converts the address returned by GlobalLock into a typed
// pointer. The extra pointer round-trip keeps go vet's unsafeptr analyzer from
// mistaking a Win32-owned address for an unsafe integer conversion.
func utf16Pointer(address uintptr) *uint16 {
	return (*uint16)(*(*unsafe.Pointer)(unsafe.Pointer(&address)))
}

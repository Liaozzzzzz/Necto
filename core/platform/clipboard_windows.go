//go:build windows

package platform

import (
	"encoding/binary"
	"errors"
	"fmt"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/protocol"
)

const (
	cfUnicodeText = 13
	cfHDrop       = 15
	gmemMoveable  = 0x0002
)

var (
	user32                      = windows.NewLazySystemDLL("user32.dll")
	kernel32                    = windows.NewLazySystemDLL("kernel32.dll")
	shell32                     = windows.NewLazySystemDLL("shell32.dll")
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
	procDragQueryFileW          = shell32.NewProc("DragQueryFileW")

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

func clipboardFormat(name string) uint32 {
	p, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return 0
	}
	format, _, _ := procRegisterClipboardFormat.Call(uintptr(unsafe.Pointer(p)))
	return uint32(format)
}

func getClipboardBytes(format uint32) ([]byte, error) {
	if format == 0 || !formatAvailable(format) {
		return nil, nil
	}
	handle, _, _ := procGetClipboardData.Call(uintptr(format))
	if handle == 0 {
		return nil, nil
	}
	ptr, _, _ := procGlobalLock.Call(handle)
	if ptr == 0 {
		return nil, errors.New("clipboard: GlobalLock failed")
	}
	defer procGlobalUnlock.Call(handle)
	size, _, _ := procGlobalSize.Call(handle)
	if size == 0 {
		return nil, nil
	}
	return append([]byte(nil), unsafe.Slice(bytePointer(ptr), int(size))...), nil
}

func (windowsClipboard) Snapshot() (*RawClip, error) {
	if !openClipboard() {
		return nil, nil
	}
	defer closeClipboard()

	if formatAvailable(excludedFromMonitorFormat()) {
		return &RawClip{Sensitive: true}, nil
	}
	raw := &RawClip{}
	if formatAvailable(cfUnicodeText) {
		handle, _, callErr := procGetClipboardData.Call(cfUnicodeText)
		if handle != 0 {
			ptr, _, _ := procGlobalLock.Call(handle)
			if ptr == 0 {
				return nil, fmt.Errorf("clipboard: GlobalLock failed: %w", callErr)
			}
			size, _, _ := procGlobalSize.Call(handle)
			if size >= 2 && size%2 == 0 {
				utf16 := unsafe.Slice(utf16Pointer(ptr), size/2)
				raw.Text = windows.UTF16ToString(utf16)
			}
			procGlobalUnlock.Call(handle)
		}
	}
	var err error
	if raw.HTML, err = getClipboardBytes(clipboardFormat("HTML Format")); err != nil {
		return nil, err
	}
	if raw.RTF, err = getClipboardBytes(clipboardFormat("Rich Text Format")); err != nil {
		return nil, err
	}
	if raw.PNG, err = getClipboardBytes(clipboardFormat("PNG")); err != nil {
		return nil, err
	}
	if len(raw.PNG) == 0 {
		// Most Windows apps expose images as CF_DIBV5 (17) or CF_DIB (8), not
		// the registered "PNG" format. Normalize either to PNG before the
		// cross-platform ClipPut path sees it.
		for _, format := range []uint32{17, 8} {
			dib, dibErr := getClipboardBytes(format)
			if dibErr != nil {
				return nil, dibErr
			}
			if len(dib) == 0 {
				continue
			}
			if pngBytes, convErr := dibToPNG(dib); convErr == nil && len(pngBytes) > 0 {
				raw.PNG = pngBytes
				break
			}
		}
	}
	if formatAvailable(cfHDrop) {
		hdrop, _, _ := procGetClipboardData.Call(cfHDrop)
		if hdrop != 0 {
			count, _, _ := procDragQueryFileW.Call(hdrop, 0xFFFFFFFF, 0, 0)
			for i := uintptr(0); i < count; i++ {
				n, _, _ := procDragQueryFileW.Call(hdrop, i, 0, 0)
				if n == 0 {
					continue
				}
				buf := make([]uint16, n+1)
				got, _, _ := procDragQueryFileW.Call(hdrop, i, uintptr(unsafe.Pointer(&buf[0])), n+1)
				if got != 0 {
					raw.Files = append(raw.Files, windows.UTF16ToString(buf[:got]))
				}
			}
		}
	}
	if raw.Text == "" && len(raw.HTML) == 0 && len(raw.RTF) == 0 && len(raw.PNG) == 0 && len(raw.Files) == 0 {
		return nil, nil
	}
	return raw, nil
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

type clipboardFormatData struct {
	format uint32
	data   []byte
}

func releaseGlobalHandles(handles []uintptr) {
	for _, handle := range handles {
		if handle != 0 {
			_, _, _ = procGlobalFree.Call(handle)
		}
	}
}

func writeClipboardFormats(items []clipboardFormatData) error {
	if len(items) == 0 {
		return errors.New("clipboard: no rich clipboard formats to write")
	}
	handles := make([]uintptr, len(items))
	for i, item := range items {
		if item.format == 0 {
			releaseGlobalHandles(handles)
			return errors.New("clipboard: unknown clipboard format")
		}
		if len(item.data) == 0 {
			releaseGlobalHandles(handles)
			return errors.New("clipboard: empty rich clipboard payload")
		}
		handle, _, allocErr := procGlobalAlloc.Call(gmemMoveable, uintptr(len(item.data)))
		if handle == 0 {
			releaseGlobalHandles(handles)
			return fmt.Errorf("clipboard: GlobalAlloc failed: %w", allocErr)
		}
		handles[i] = handle
		ptr, _, _ := procGlobalLock.Call(handle)
		if ptr == 0 {
			releaseGlobalHandles(handles)
			return errors.New("clipboard: GlobalLock failed")
		}
		copy(unsafe.Slice(bytePointer(ptr), len(item.data)), item.data)
		_, _, _ = procGlobalUnlock.Call(handle)
	}
	if !openClipboard() {
		releaseGlobalHandles(handles)
		return errors.New("clipboard: cannot open clipboard")
	}
	if ok, _, _ := procEmptyClipboard.Call(); ok == 0 {
		closeClipboard()
		releaseGlobalHandles(handles)
		return errors.New("clipboard: EmptyClipboard failed")
	}
	for i, item := range items {
		if ok, _, setErr := procSetClipboardData.Call(uintptr(item.format), handles[i]); ok == 0 {
			closeClipboard()
			releaseGlobalHandles(handles[i:])
			return fmt.Errorf("clipboard: SetClipboardData failed: %w", setErr)
		}
		handles[i] = 0 // ownership transferred to the clipboard
	}
	closeClipboard()
	return nil
}

func (windowsClipboard) WriteClip(content ClipContent) error {
	switch content.Kind {
	case protocol.KindHTML:
		cfhtml, err := clipboard.BuildCFHTML(content.Payload)
		if err != nil {
			return fmt.Errorf("clipboard: build CF_HTML: %w", err)
		}
		return writeClipboardFormats([]clipboardFormatData{{
			format: clipboardFormat("HTML Format"), data: cfhtml,
		}})
	case protocol.KindRTF:
		return writeClipboardFormats([]clipboardFormatData{{
			format: clipboardFormat("Rich Text Format"), data: content.Payload,
		}})
	case protocol.KindImagePNG:
		if len(content.Payload) == 0 {
			return errors.New("clipboard: empty PNG payload")
		}
		dib, err := pngToDIBV5(content.Payload)
		if err != nil {
			return fmt.Errorf("clipboard: convert PNG to CF_DIBV5: %w", err)
		}
		items := []clipboardFormatData{{format: 17, data: dib}} // CF_DIBV5
		if pngFormat := clipboardFormat("PNG"); pngFormat != 0 {
			items = append(items, clipboardFormatData{format: pngFormat, data: content.Payload})
		}
		return writeClipboardFormats(items)
	case protocol.KindFileList:
		data, err := buildHDrop(content.Files)
		if err != nil {
			return err
		}
		return writeClipboardFormats([]clipboardFormatData{{format: cfHDrop, data: data}})
	default:
		return errors.New("clipboard: unsupported rich clipboard kind")
	}
}

// buildHDrop encodes DROPFILES followed by a double-NUL-terminated UTF-16
// path list. pFiles is the byte offset of the first path (20 on both the
// 32-bit and 64-bit DROPFILES layout).
func buildHDrop(paths []string) ([]byte, error) {
	if len(paths) == 0 {
		return nil, errors.New("clipboard: empty file list")
	}
	data := make([]byte, 20)
	binary.LittleEndian.PutUint32(data[0:4], 20)  // pFiles
	binary.LittleEndian.PutUint32(data[16:20], 1) // fWide
	for _, path := range paths {
		if path == "" {
			return nil, errors.New("clipboard: empty file path")
		}
		utf16, err := windows.UTF16FromString(path)
		if err != nil {
			return nil, fmt.Errorf("clipboard: encode file path: %w", err)
		}
		for _, unit := range utf16 {
			data = append(data, byte(unit), byte(unit>>8))
		}
	}
	data = append(data, 0, 0) // final NUL terminating the double-NUL list
	return data, nil
}

var _ ClipboardBackend = windowsClipboard{}
var _ ClipboardRevisioner = windowsClipboard{}
var _ RichClipboard = windowsClipboard{}

// utf16Pointer converts the address returned by GlobalLock into a typed
// pointer. The extra pointer round-trip keeps go vet's unsafeptr analyzer from
// mistaking a Win32-owned address for an unsafe integer conversion.
func utf16Pointer(address uintptr) *uint16 {
	return (*uint16)(*(*unsafe.Pointer)(unsafe.Pointer(&address)))
}

func bytePointer(address uintptr) *byte {
	return (*byte)(*(*unsafe.Pointer)(unsafe.Pointer(&address)))
}

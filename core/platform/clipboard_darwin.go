//go:build darwin

package platform

/*
#cgo LDFLAGS: -framework AppKit
#include <stdbool.h>
#include <stdlib.h>

char *nectoClipboardRead(long *length, bool *sensitive);
void nectoClipboardFree(char *ptr);
long nectoClipboardChangeCount(void);
bool nectoClipboardWrite(const char *bytes, long length);
*/
import "C"

import (
	"errors"
	"unsafe"
)

type darwinClipboard struct{}

func newClipboardBackend() ClipboardBackend { return darwinClipboard{} }

// Snapshot reads NSPasteboard generalPasteboard using the macOS text type. The
// ConcealedType marker is checked before reading the string, matching the
// mandatory sensitive-content order in docs/clipboard.md §3.5.
func (darwinClipboard) Snapshot() (*RawClip, error) {
	var length C.long
	var sensitive C.bool
	ptr := C.nectoClipboardRead(&length, &sensitive)
	if bool(sensitive) {
		return &RawClip{Sensitive: true}, nil
	}
	if ptr == nil {
		return nil, nil
	}
	defer C.nectoClipboardFree(ptr)
	if length < 0 {
		return nil, errors.New("platform: negative clipboard length")
	}
	data := C.GoBytes(unsafe.Pointer(ptr), C.int(length))
	if len(data) == 0 {
		return nil, nil
	}
	return &RawClip{Text: string(data)}, nil
}

// Revision returns NSPasteboard.changeCount. macOS has no clipboard change
// notification, so the desktop watcher polls this cheap counter.
func (darwinClipboard) Revision() uint64 {
	return uint64(C.nectoClipboardChangeCount())
}

func (darwinClipboard) WriteText(text string) error {
	data := []byte(text)
	var ptr *C.char
	if len(data) > 0 {
		// The C helper copies the bytes into an NSString before returning and
		// never retains the Go pointer.
		ptr = (*C.char)(unsafe.Pointer(&data[0]))
	}
	if ok := C.nectoClipboardWrite(ptr, C.long(len(data))); !bool(ok) {
		return errors.New("platform: NSPasteboard write failed")
	}
	return nil
}

var _ ClipboardBackend = darwinClipboard{}
var _ ClipboardRevisioner = darwinClipboard{}

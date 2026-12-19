//go:build darwin

package platform

/*
#cgo LDFLAGS: -framework AppKit
#include <stdbool.h>
#include <stdlib.h>

char *nectoClipboardRead(long *length, bool *sensitive);
char *nectoClipboardReadData(const char *type, long *length);
void nectoClipboardFree(char *ptr);
long nectoClipboardChangeCount(void);
bool nectoClipboardWrite(const char *bytes, long length);
bool nectoClipboardWriteData(int kind, const char *bytes, long length);
char *nectoClipboardReadFiles(long *length);
bool nectoClipboardWriteFiles(const char *bytes, long length);
bool nectoClipboardIsLazy(void);
*/
import "C"

import (
	"bytes"
	"errors"
	"unsafe"

	"github.com/liaozzzzzz/necto/core/protocol"
)

type darwinClipboard struct{}

func newClipboardBackend() ClipboardBackend { return darwinClipboard{} }

// Snapshot reads NSPasteboard generalPasteboard using the macOS text type. The
// ConcealedType marker is checked before reading the string, matching the
// mandatory sensitive-content order in docs/clipboard.md §3.5.
func (darwinClipboard) Snapshot() (*RawClip, error) {
	if bool(C.nectoClipboardIsLazy()) {
		// A Necto lazy file promise is on the clipboard. Reading the file URLs
		// would invoke the provider and download bytes immediately, defeating
		// lazy paste; the promise is internal state, not a user copy.
		return nil, nil
	}
	var length C.long
	var sensitive C.bool
	ptr := C.nectoClipboardRead(&length, &sensitive)
	if bool(sensitive) {
		return &RawClip{Sensitive: true}, nil
	}
	var raw RawClip
	if ptr != nil {
		defer C.nectoClipboardFree(ptr)
		if length < 0 {
			return nil, errors.New("platform: negative clipboard length")
		}
		data := C.GoBytes(unsafe.Pointer(ptr), C.int(length))
		raw.Text = string(data)
	}
	html, err := readClipboardData("public.html")
	if err != nil {
		return nil, err
	}
	rtf, err := readClipboardData("public.rtf")
	if err != nil {
		return nil, err
	}
	png, err := readClipboardData("public.png")
	if err != nil {
		return nil, err
	}
	raw.HTML, raw.RTF, raw.PNG = html, rtf, png
	var fileLength C.long
	filePtr := C.nectoClipboardReadFiles(&fileLength)
	if filePtr != nil {
		defer C.nectoClipboardFree(filePtr)
		if fileLength > 0 {
			data := C.GoBytes(unsafe.Pointer(filePtr), C.int(fileLength))
			for _, part := range bytes.Split(data, []byte{0}) {
				if len(part) > 0 {
					raw.Files = append(raw.Files, string(part))
				}
			}
		}
	}
	if raw.Text == "" && len(html) == 0 && len(rtf) == 0 && len(png) == 0 && len(raw.Files) == 0 {
		return nil, nil
	}
	return &raw, nil
}

func readClipboardData(typeName string) ([]byte, error) {
	name := C.CString(typeName)
	defer C.free(unsafe.Pointer(name))
	var length C.long
	ptr := C.nectoClipboardReadData(name, &length)
	if ptr == nil {
		return nil, nil
	}
	defer C.nectoClipboardFree(ptr)
	if length < 0 {
		return nil, errors.New("platform: negative clipboard data length")
	}
	return C.GoBytes(unsafe.Pointer(ptr), C.int(length)), nil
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

func (darwinClipboard) WriteClip(content ClipContent) error {
	if content.Kind == protocol.KindFileList {
		if len(content.Files) == 0 {
			return errors.New("platform: empty file-list clipboard")
		}
		var data []byte
		for _, path := range content.Files {
			data = append(data, []byte(path)...)
			data = append(data, 0)
		}
		ptr := (*C.char)(unsafe.Pointer(&data[0]))
		if ok := C.nectoClipboardWriteFiles(ptr, C.long(len(data))); !bool(ok) {
			return errors.New("platform: NSPasteboard file-list write failed")
		}
		return nil
	}
	if content.Kind != protocol.KindHTML && content.Kind != protocol.KindRTF && content.Kind != protocol.KindImagePNG {
		return errors.New("platform: unsupported rich clipboard kind")
	}
	if len(content.Payload) == 0 {
		return errors.New("platform: empty rich clipboard payload")
	}
	data := content.Payload
	ptr := (*C.char)(unsafe.Pointer(&data[0]))
	if ok := C.nectoClipboardWriteData(C.int(content.Kind), ptr, C.long(len(data))); !bool(ok) {
		return errors.New("platform: NSPasteboard rich write failed")
	}
	return nil
}

var _ ClipboardBackend = darwinClipboard{}
var _ ClipboardRevisioner = darwinClipboard{}
var _ RichClipboard = darwinClipboard{}

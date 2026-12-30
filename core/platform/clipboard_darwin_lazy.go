//go:build darwin

package platform

/*
#cgo LDFLAGS: -framework AppKit
#include <stdbool.h>
#include <stdlib.h>

bool nectoClipboardWriteLazyFiles(const char *names, long length, long long handle);
void nectoClipboardReleaseLazy(long long handle);
*/
import "C"

import (
	"bytes"
	"errors"
	"sync"
	"sync/atomic"
	"unsafe"
)

type lazyFileFetch func(index int) (string, error)

var lazyFiles = struct {
	sync.RWMutex
	next    atomic.Int64
	last    atomic.Int64
	fetches map[int64]lazyFileFetch
}{fetches: make(map[int64]lazyFileFetch)}

func registerLazyFetch(fetch lazyFileFetch) int64 {
	id := lazyFiles.next.Add(1)
	lazyFiles.Lock()
	lazyFiles.fetches[id] = fetch
	lazyFiles.Unlock()
	return id
}

func unregisterLazyFetch(id int64) {
	lazyFiles.Lock()
	delete(lazyFiles.fetches, id)
	lazyFiles.Unlock()
}

// WriteLazyFiles installs NSPasteboardItemDataProvider promises. The provider
// calls back into nectoGoMaterializeFile when Finder asks for a file URL.
func (darwinClipboard) WriteLazyFiles(files []LazyFile, fetch func(index int) (string, error)) error {
	if len(files) == 0 {
		return errors.New("platform: empty lazy file list")
	}
	if fetch == nil {
		return errors.New("platform: nil lazy file fetcher")
	}
	var data []byte
	for _, f := range files {
		if f.Name == "" || bytes.IndexByte([]byte(f.Name), 0) >= 0 {
			return errors.New("platform: invalid lazy file name")
		}
		data = append(data, []byte(f.Name)...)
		data = append(data, 0)
	}
	handle := registerLazyFetch(fetch)
	ptr := (*C.char)(unsafe.Pointer(&data[0]))
	if ok := C.nectoClipboardWriteLazyFiles(ptr, C.long(len(data)), C.longlong(handle)); !bool(ok) {
		unregisterLazyFetch(handle)
		return errors.New("platform: NSPasteboard lazy file write failed")
	}
	if old := lazyFiles.last.Swap(handle); old > 0 {
		unregisterLazyFetch(old)
	}
	return nil
}

// nectoGoMaterializeFile is called synchronously from the Objective-C data
// provider. It may block while the sync engine downloads the file. The caller
// owns the returned C string and error string and frees them with free().
//
//export nectoGoMaterializeFile
func nectoGoMaterializeFile(handle C.longlong, index C.int, outLen *C.long, outErr **C.char) *C.char {
	if outLen != nil {
		*outLen = 0
	}
	if outErr != nil {
		*outErr = nil
	}
	lazyFiles.RLock()
	fetch := lazyFiles.fetches[int64(handle)]
	lazyFiles.RUnlock()
	if fetch == nil {
		setLazyError(outErr, "lazy file promise is no longer available")
		return nil
	}
	path, err := fetch(int(index))
	if err != nil {
		setLazyError(outErr, err.Error())
		return nil
	}
	if path == "" {
		setLazyError(outErr, "empty materialized path")
		return nil
	}
	cpath := C.CString(path)
	if outLen != nil {
		*outLen = C.long(len(path))
	}
	return cpath
}

func setLazyError(out **C.char, message string) {
	if out != nil {
		*out = C.CString(message)
	}
}

// ReleaseLazyFiles drops the Go callbacks associated with the current lazy
// clipboard. Platform code may keep providers alive until the next clipboard
// owner replaces the pasteboard; this helper is used by tests.
func (darwinClipboard) ReleaseLazyFiles() {
	lazyFiles.Lock()
	clear(lazyFiles.fetches)
	lazyFiles.Unlock()
}

var _ LazyFileClipboard = darwinClipboard{}

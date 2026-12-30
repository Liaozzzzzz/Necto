package main

/*
#include <stdint.h>
#include <stdlib.h>
*/
import "C"

import (
	"errors"
	"io"
	"time"
	"unsafe"
)

// The C ABI is intentionally small (ten functions including free):
//
//	nectoQuicListen                    -> listener handle + bound address
//	nectoQuicAccept                    -> connection handle
//	nectoQuicDial                      -> connection handle
//	nectoQuicOpenStream                -> bidirectional stream handle
//	nectoQuicAcceptStream              -> bidirectional stream handle
//	nectoQuicRead                      -> bytes from a stream
//	nectoQuicWrite                     -> bytes to a stream
//	nectoQuicExportKeyingMaterial      -> TLS exporter secret
//	nectoQuicClose                     -> close listener/connection/stream
//	nectoQuicCloseAll                  -> close every live handle (JS reload)
//	nectoQuicFreeString                -> release an error/address string
//
// Every function that can fail returns 0 for success and -1 for failure and
// writes a newly allocated C string through errOut. The caller owns that
// string and must release it with nectoQuicFreeString. nectoQuicRead mirrors
// io.Reader: it returns 0 with no error at EOF, a positive byte count, or -1.
// All handles are opaque; zero is never a valid handle.

var defaultBridge = NewBridge()

func setCError(errOut **C.char, err error) {
	if errOut != nil && err != nil {
		*errOut = C.CString(err.Error())
	}
}

func timeoutDuration(timeoutMs C.int) time.Duration {
	if timeoutMs <= 0 {
		return 0
	}
	return time.Duration(timeoutMs) * time.Millisecond
}

func cBytes(buf *C.uint8_t, length C.int) []byte {
	if buf == nil || length <= 0 {
		return nil
	}
	return unsafe.Slice((*byte)(unsafe.Pointer(buf)), int(length))
}

//export nectoQuicListen
func nectoQuicListen(addr *C.char, alpn *C.char, outListener *C.uint64_t, outAddr **C.char, errOut **C.char) C.int {
	if addr == nil || alpn == nil || outListener == nil {
		setCError(errOut, errors.New("quicbridge: listen requires addr, alpn and outListener"))
		return -1
	}
	handle, bound, err := defaultBridge.Listen(C.GoString(addr), C.GoString(alpn))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outListener = C.uint64_t(handle)
	if outAddr != nil {
		*outAddr = C.CString(bound)
	}
	return 0
}

//export nectoQuicAccept
func nectoQuicAccept(listener C.uint64_t, timeoutMs C.int, outConn *C.uint64_t, errOut **C.char) C.int {
	if outConn == nil {
		setCError(errOut, errors.New("quicbridge: accept requires outConn"))
		return -1
	}
	handle, err := defaultBridge.Accept(uint64(listener), timeoutDuration(timeoutMs))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outConn = C.uint64_t(handle)
	return 0
}

//export nectoQuicDial
func nectoQuicDial(addr *C.char, alpn *C.char, timeoutMs C.int, outConn *C.uint64_t, errOut **C.char) C.int {
	if addr == nil || alpn == nil || outConn == nil {
		setCError(errOut, errors.New("quicbridge: dial requires addr, alpn and outConn"))
		return -1
	}
	handle, err := defaultBridge.Dial(C.GoString(addr), C.GoString(alpn), timeoutDuration(timeoutMs))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outConn = C.uint64_t(handle)
	return 0
}

//export nectoQuicOpenStream
func nectoQuicOpenStream(conn C.uint64_t, outStream *C.uint64_t, errOut **C.char) C.int {
	if outStream == nil {
		setCError(errOut, errors.New("quicbridge: openStream requires outStream"))
		return -1
	}
	handle, err := defaultBridge.OpenStream(uint64(conn))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outStream = C.uint64_t(handle)
	return 0
}

//export nectoQuicAcceptStream
func nectoQuicAcceptStream(conn C.uint64_t, timeoutMs C.int, outStream *C.uint64_t, errOut **C.char) C.int {
	if outStream == nil {
		setCError(errOut, errors.New("quicbridge: acceptStream requires outStream"))
		return -1
	}
	handle, err := defaultBridge.AcceptStream(uint64(conn), timeoutDuration(timeoutMs))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outStream = C.uint64_t(handle)
	return 0
}

//export nectoQuicRead
func nectoQuicRead(stream C.uint64_t, buf *C.uint8_t, maxLen C.int, errOut **C.char) C.int {
	if maxLen < 0 || (maxLen > 0 && buf == nil) {
		setCError(errOut, errors.New("quicbridge: read requires a buffer of maxLen bytes"))
		return -1
	}
	n, err := defaultBridge.Read(uint64(stream), cBytes(buf, maxLen))
	if err != nil {
		if errors.Is(err, io.EOF) {
			return 0
		}
		setCError(errOut, err)
		return -1
	}
	return C.int(n)
}

//export nectoQuicWrite
func nectoQuicWrite(stream C.uint64_t, buf *C.uint8_t, length C.int, errOut **C.char) C.int {
	if length < 0 || (length > 0 && buf == nil) {
		setCError(errOut, errors.New("quicbridge: write requires a buffer of length bytes"))
		return -1
	}
	n, err := defaultBridge.Write(uint64(stream), cBytes(buf, length))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	return C.int(n)
}

//export nectoQuicExportKeyingMaterial
func nectoQuicExportKeyingMaterial(conn C.uint64_t, label *C.char, length C.int, outBuf *C.uint8_t, errOut **C.char) C.int {
	if label == nil || outBuf == nil || length <= 0 {
		setCError(errOut, errors.New("quicbridge: exporter requires label, outBuf and positive length"))
		return -1
	}
	secret, err := defaultBridge.ExportKeyingMaterial(uint64(conn), C.GoString(label), int(length))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	copy(cBytes(outBuf, length), secret)
	return length
}

//export nectoQuicClose
func nectoQuicClose(handle C.uint64_t) C.int {
	if err := defaultBridge.Close(uint64(handle)); err != nil {
		return -1
	}
	return 0
}

//export nectoQuicCloseAll
func nectoQuicCloseAll() {
	defaultBridge.CloseAll()
}

//export nectoQuicFreeString
func nectoQuicFreeString(value *C.char) {
	if value != nil {
		C.free(unsafe.Pointer(value))
	}
}

func main() {}

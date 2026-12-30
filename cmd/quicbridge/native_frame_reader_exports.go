package main

/*
#include <stdint.h>
#include <stdlib.h>
*/
import "C"

import (
	"encoding/base64"
	"errors"
)

//export nectoFrameReaderInit
func nectoFrameReaderInit(stream C.uint64_t, initialB64 *C.char, errOut **C.char) C.int {
	if initialB64 == nil {
		setCError(errOut, errors.New("quicbridge: frame reader init requires initial bytes"))
		return -1
	}
	initial, err := base64.StdEncoding.DecodeString(C.GoString(initialB64))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	if err := nativeFrameReaderInit(uint64(stream), initial); err != nil {
		setCError(errOut, err)
		return -1
	}
	return 0
}

//export nectoFrameReaderNext
func nectoFrameReaderNext(
	stream C.uint64_t,
	keyB64 *C.char,
	direction C.uint32_t,
	outJSON **C.char,
	errOut **C.char,
) C.int {
	if keyB64 == nil || outJSON == nil {
		setCError(errOut, errors.New("quicbridge: frame reader next requires a key"))
		return -1
	}
	key, err := base64.StdEncoding.DecodeString(C.GoString(keyB64))
	if err != nil || len(key) != 32 {
		setCError(errOut, errors.New("quicbridge: frame reader key must be 32 bytes"))
		return -1
	}
	reader := nativeFrameReaderFor(uint64(stream))
	if reader == nil {
		setCError(errOut, errors.New("quicbridge: native frame reader is not initialized"))
		return -1
	}
	result, err := reader.next(key, byte(direction))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outJSON = C.CString(result)
	return 0
}

//export nectoFrameReaderClose
func nectoFrameReaderClose(stream C.uint64_t) {
	nativeFrameReaderClose(uint64(stream))
}

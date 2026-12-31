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

//export nectoFileHash
func nectoFileHash(path *C.char, outSize *C.uint64_t, outHash **C.char, errOut **C.char) C.int {
	if path == nil || outSize == nil || outHash == nil {
		setCError(errOut, errors.New("quicbridge: file hash requires path and outputs"))
		return -1
	}
	hash, size, err := hashFileContentID(C.GoString(path))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outSize = C.uint64_t(size)
	*outHash = C.CString(base64.StdEncoding.EncodeToString(hash))
	return 0
}

//export nectoFileOpen
func nectoFileOpen(path, fileKeyB64, contentIDB64, transferIDB64 *C.char, outHandle *C.uint64_t, outSize *C.uint64_t, errOut **C.char) C.int {
	if path == nil || fileKeyB64 == nil || contentIDB64 == nil || transferIDB64 == nil || outHandle == nil || outSize == nil {
		setCError(errOut, errors.New("quicbridge: file open requires path, keys, handle and size"))
		return -1
	}
	handle, size, err := filePreparations.open(
		C.GoString(path), C.GoString(fileKeyB64), C.GoString(contentIDB64), C.GoString(transferIDB64),
	)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outHandle = C.uint64_t(handle)
	*outSize = C.uint64_t(size)
	return 0
}

//export nectoFileNext
func nectoFileNext(handle C.uint64_t, outJSON **C.char, errOut **C.char) C.int {
	if outJSON == nil {
		setCError(errOut, errors.New("quicbridge: file next requires outJSON"))
		return -1
	}
	value, err := filePreparations.next(uint64(handle))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	if value != "" {
		*outJSON = C.CString(value)
	}
	return 0
}

//export nectoFileFinish
func nectoFileFinish(handle C.uint64_t, name, mime *C.char, epoch C.uint32_t, createdAtMs C.int64_t, outJSON **C.char, errOut **C.char) C.int {
	if name == nil || mime == nil || outJSON == nil {
		setCError(errOut, errors.New("quicbridge: file finish requires name, mime and outJSON"))
		return -1
	}
	value, err := filePreparations.finish(
		uint64(handle), C.GoString(name), C.GoString(mime), uint32(epoch), int64(createdAtMs),
	)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outJSON = C.CString(value)
	return 0
}

//export nectoFileClose
func nectoFileClose(handle C.uint64_t) C.int {
	if err := filePreparations.close(uint64(handle)); err != nil {
		return -1
	}
	return 0
}

//export nectoFileUpload
func nectoFileUpload(handle, stream C.uint64_t, sendKeyB64 *C.char, direction C.int,
	outChunks *C.uint32_t, outBytes *C.uint64_t, errOut **C.char) C.int {
	if sendKeyB64 == nil || outChunks == nil || outBytes == nil {
		setCError(errOut, errors.New("quicbridge: file upload requires a key, chunk count and byte count"))
		return -1
	}
	chunks, uploadedBytes, err := filePreparations.upload(
		uint64(handle), uint64(stream), C.GoString(sendKeyB64), int(direction), defaultBridge,
	)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outChunks = C.uint32_t(chunks)
	*outBytes = C.uint64_t(uploadedBytes)
	return 0
}

//export nectoFileCancelUpload
func nectoFileCancelUpload(handle C.uint64_t) C.int {
	if err := filePreparations.cancelUpload(uint64(handle)); err != nil {
		return -1
	}
	return 0
}

//export nectoFileUploadProgress
func nectoFileUploadProgress(handle C.uint64_t, outChunks *C.uint32_t,
	outBytes *C.uint64_t, errOut **C.char) C.int {
	if outChunks == nil || outBytes == nil {
		setCError(errOut, errors.New("quicbridge: file upload progress requires output pointers"))
		return -1
	}
	chunks, uploadedBytes, err := filePreparations.uploadProgress(uint64(handle))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outChunks = C.uint32_t(chunks)
	*outBytes = C.uint64_t(uploadedBytes)
	return 0
}

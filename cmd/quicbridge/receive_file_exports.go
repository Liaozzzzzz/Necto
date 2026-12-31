package main

/*
#include <stdint.h>
#include <stdlib.h>
*/
import "C"

import (
	"encoding/base64"
	"encoding/json"
	"errors"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/transfer"
)

// nectoRecvOpen registers one direct-peer incoming file. The returned JSON
// contains the opaque handle, size and staging-file path. The Go core keeps
// the file open for chunk writes until the JS state machine closes it.
//
//export nectoRecvOpen
func nectoRecvOpen(
	dir, transferIDB64, manifestB64, fileKeyB64, contentIDB64 *C.char,
	outJSON **C.char, errOut **C.char,
) C.int {
	if dir == nil || transferIDB64 == nil || fileKeyB64 == nil || contentIDB64 == nil ||
		manifestB64 == nil || outJSON == nil {
		setCError(errOut, errors.New("quicbridge: receive open requires dir, transfer id, file key, content id and manifest"))
		return -1
	}
	result, err := receiveFiles.open(
		C.GoString(dir),
		C.GoString(transferIDB64),
		C.GoString(manifestB64),
		C.GoString(fileKeyB64),
		C.GoString(contentIDB64),
	)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outJSON = C.CString(result)
	return 0
}

// nectoRecvChunk consumes one session-decrypted ChunkFrame. It returns an
// empty result (NULL) when no native receive transaction owns its transfer
// id, allowing the JS fallback path for hub receives to keep working.
//
//export nectoRecvChunk
func nectoRecvChunk(payloadB64 *C.char, outJSON **C.char, errOut **C.char) C.int {
	if payloadB64 == nil || outJSON == nil {
		setCError(errOut, errors.New("quicbridge: receive chunk requires a payload"))
		return -1
	}
	payload, err := base64.StdEncoding.DecodeString(C.GoString(payloadB64))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	frame, err := transfer.DecodeChunkFrame(payload)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	item := receiveFiles.findByTransferID(frame.TransferID)
	if item == nil {
		return 0
	}
	result, err := item.consume(frame)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outJSON = C.CString(string(encoded))
	return 0
}

//export nectoRecvClose
func nectoRecvClose(handle C.uint64_t, errOut **C.char) C.int {
	item := receiveFiles.remove(uint64(handle))
	if item != nil {
		if err := item.close(); err != nil {
			setCError(errOut, err)
			return -1
		}
	}
	return 0
}

// nectoRecvBlobChunk is the combined fast path for a received BLOB_CHUNK:
// decrypt the outer session frame, decode its ChunkFrame and (when a native
// receive session owns the transfer) decrypt, verify and write the chunk.
// The large chunk body never goes back through JavaScript. When no receive
// session matches, the outer plaintext is returned as base64 so the JS
// fallback path can process hub/replayed transfers as before.
//
//export nectoRecvBlobChunk
func nectoRecvBlobChunk(
	keyB64 *C.char,
	direction C.uint32_t,
	typ C.uint32_t,
	flags C.uint32_t,
	payloadB64 *C.char,
	outJSON **C.char,
	errOut **C.char,
) C.int {
	if keyB64 == nil || payloadB64 == nil || outJSON == nil {
		setCError(errOut, errors.New("quicbridge: receive blob chunk requires a key and payload"))
		return -1
	}
	key, err := base64.StdEncoding.DecodeString(C.GoString(keyB64))
	if err != nil || len(key) != 32 {
		setCError(errOut, errors.New("quicbridge: receive blob chunk key must be 32 bytes"))
		return -1
	}
	defer crypto.Wipe(key)
	payload, err := base64.StdEncoding.DecodeString(C.GoString(payloadB64))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	plaintext, err := frame.OpenPayload(
		key,
		frame.Frame{Type: frame.Type(typ), Flags: uint16(flags), Payload: payload},
		byte(direction),
	)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	cf, err := transfer.DecodeChunkFrame(plaintext)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	var encoded []byte
	item := receiveFiles.findByTransferID(cf.TransferID)
	if item == nil {
		encoded, err = json.Marshal(map[string]any{
			"handled":   false,
			"plaintext": base64.StdEncoding.EncodeToString(plaintext),
		})
	} else {
		result, consumeErr := item.consume(cf)
		if consumeErr != nil {
			setCError(errOut, consumeErr)
			return -1
		}
		encoded, err = json.Marshal(map[string]any{
			"handled":  true,
			"progress": result,
		})
	}
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outJSON = C.CString(string(encoded))
	return 0
}

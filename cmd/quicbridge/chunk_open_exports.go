package main

/*
#include <stdint.h>
#include <stdlib.h>
*/
import "C"

import (
	"encoding/base64"
	"errors"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/crypto"
)

// nectoChunkOpen runs chunk.Open in the Go core so an Android receiver does
// not have to perform XChaCha20-Poly1305 decryption and BLAKE3 CID verification
// on the Hermes thread for every incoming file chunk.
//
//export nectoChunkOpen
func nectoChunkOpen(
	fileKeyB64, contentIDB64 *C.char,
	index C.uint32_t,
	offset C.uint64_t,
	ciphertextB64, cidB64 *C.char,
	plainLen C.uint32_t,
	outPlain **C.char,
	errOut **C.char,
) C.int {
	if fileKeyB64 == nil || contentIDB64 == nil || ciphertextB64 == nil ||
		cidB64 == nil || outPlain == nil {
		setCError(errOut, errors.New("quicbridge: chunk open requires keys, ciphertext and cid"))
		return -1
	}
	fileKey, err := base64.StdEncoding.DecodeString(C.GoString(fileKeyB64))
	if err != nil || len(fileKey) != 32 {
		setCError(errOut, errors.New("quicbridge: chunk open file key must be 32 bytes"))
		return -1
	}
	defer crypto.Wipe(fileKey)
	contentID, err := base64.StdEncoding.DecodeString(C.GoString(contentIDB64))
	if err != nil || len(contentID) != 32 {
		setCError(errOut, errors.New("quicbridge: chunk open content id must be 32 bytes"))
		return -1
	}
	ciphertext, err := base64.StdEncoding.DecodeString(C.GoString(ciphertextB64))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	cid, err := base64.StdEncoding.DecodeString(C.GoString(cidB64))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	plain, err := chunk.Open(
		fileKey, contentID, uint32(index), uint64(offset),
		ciphertext, cid, uint32(plainLen),
	)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outPlain = C.CString(base64.StdEncoding.EncodeToString(plain))
	return 0
}

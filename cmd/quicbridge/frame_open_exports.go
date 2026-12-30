package main

/*
#include <stdint.h>
#include <stdlib.h>
*/
import "C"

import (
	"encoding/base64"
	"errors"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/frame"
)

// nectoFrameOpenPayload authenticates and decrypts one session-sealed frame
// payload in the Go core. QuicClient still owns frame parsing and the session
// state machine; this export only takes the per-chunk XChaCha20-Poly1305 work
// off Hermes.
//
//export nectoFrameOpenPayload
func nectoFrameOpenPayload(
	keyB64 *C.char,
	direction C.uint32_t,
	typ C.uint32_t,
	flags C.uint32_t,
	payloadB64 *C.char,
	outPlain **C.char,
	errOut **C.char,
) C.int {
	if keyB64 == nil || payloadB64 == nil || outPlain == nil {
		setCError(errOut, errors.New("quicbridge: frame open requires a key and payload"))
		return -1
	}
	key, err := base64.StdEncoding.DecodeString(C.GoString(keyB64))
	if err != nil || len(key) != 32 {
		setCError(errOut, errors.New("quicbridge: frame open key must be 32 bytes"))
		return -1
	}
	defer crypto.Wipe(key)
	payload, err := base64.StdEncoding.DecodeString(C.GoString(payloadB64))
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	plain, err := frame.OpenPayload(
		key,
		frame.Frame{Type: frame.Type(typ), Flags: uint16(flags), Payload: payload},
		byte(direction),
	)
	if err != nil {
		setCError(errOut, err)
		return -1
	}
	*outPlain = C.CString(base64.StdEncoding.EncodeToString(plain))
	return 0
}

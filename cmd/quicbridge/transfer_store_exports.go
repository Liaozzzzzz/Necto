package main

/*
#include <stdint.h>
#include <stdlib.h>
*/
import "C"

import (
	"encoding/json"
	"errors"
)

// nectoTransferRequest is the single C/JNI entry point for the mobile
// persistent ledger and transfer-spool bridge. method selects one narrow
// operation; payload and the result are UTF-8 JSON. Keeping one ABI entry
// avoids growing the JNI surface for every ledger query.
//
//export nectoTransferRequest
func nectoTransferRequest(method *C.char, payload *C.char, outJSON **C.char, errOut **C.char) C.int {
	if method == nil || payload == nil || outJSON == nil {
		setCError(errOut, errors.New("quicbridge: transfer request requires method, payload and output"))
		return -1
	}
	result, err := mobileTransfers.request(C.GoString(method), []byte(C.GoString(payload)))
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

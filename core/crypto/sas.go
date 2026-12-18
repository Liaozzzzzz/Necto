package crypto

import (
	"crypto/subtle"
	"encoding/binary"
	"fmt"
)

// SASCode returns the 20-bit value displayed as a 6-digit pairing code:
//
//	uint32_be(BLAKE3("necto/1/sas" ‖ transcript)[:4]) % 1_000_000
func SASCode(transcript []byte) uint32 {
	sum := Hash([]byte("necto/1/sas"), transcript)
	return binary.BigEndian.Uint32(sum[:4]) % 1_000_000
}

// SAS formats the short authentication string as six zero-padded digits.
func SAS(transcript []byte) string {
	return fmt.Sprintf("%06d", SASCode(transcript))
}

// EqualSASCode compares two SAS values in constant time. Safe to use when
// checking a user-entered code against the locally derived one.
func EqualSASCode(a, b uint32) bool {
	return subtle.ConstantTimeEq(int32(a), int32(b)) == 1
}

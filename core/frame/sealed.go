package frame

import (
	"errors"
	"fmt"
	"io"

	"github.com/liaozzzzzz/necto/core/crypto"
)

// Direction tags are part of the session-layer AAD and must match the sender.
// They prevent a client frame from being reflected back as a server frame.
const (
	DirectionClientToServer byte = 0x00
	DirectionServerToClient byte = 0x01
)

// ErrBadDirection means a direction tag other than 0x00 or 0x01 was used.
var ErrBadDirection = errors.New("frame: invalid direction tag")

// SealPayload encrypts plaintext into an encrypted frame payload:
//
//	nonce(24) ‖ ciphertext ‖ tag(16)
//
// The AAD is the 13-byte frame header (with the final payload length) followed
// by the one-byte direction tag (protocol.md §3.3). r supplies the 24-byte
// nonce; production callers pass crypto/rand.Reader.
func SealPayload(key []byte, typ Type, flags uint16, plaintext []byte, direction byte, r io.Reader) (Frame, error) {
	if err := validateFlags(flags); err != nil {
		return Frame{}, err
	}
	if r == nil {
		return Frame{}, errors.New("frame: nil random reader")
	}
	if direction != DirectionClientToServer && direction != DirectionServerToClient {
		return Frame{}, fmt.Errorf("%w: 0x%02x", ErrBadDirection, direction)
	}
	payloadLen := crypto.NonceSize + len(plaintext) + crypto.TagSize
	if payloadLen > MaxPayload {
		return Frame{}, fmt.Errorf("%w: sealed payload %d bytes", ErrPayloadTooLarge, payloadLen)
	}
	header := Header{Type: typ, Flags: flags, PayloadLen: uint32(payloadLen)}.Encode()
	aad := make([]byte, 0, HeaderSize+1)
	aad = append(aad, header...)
	aad = append(aad, direction)
	nonce, ct, err := crypto.SealRandom(key, plaintext, aad, r)
	if err != nil {
		return Frame{}, err
	}
	payload := make([]byte, 0, payloadLen)
	payload = append(payload, nonce...)
	payload = append(payload, ct...)
	return Frame{Type: typ, Flags: flags, Payload: payload}, nil
}

// OpenPayload authenticates and decrypts a frame produced by SealPayload. The
// frame header and direction are reconstructed exactly as the sender did.
func OpenPayload(key []byte, f Frame, direction byte) ([]byte, error) {
	if direction != DirectionClientToServer && direction != DirectionServerToClient {
		return nil, fmt.Errorf("%w: 0x%02x", ErrBadDirection, direction)
	}
	if len(f.Payload) < crypto.NonceSize+crypto.TagSize {
		return nil, crypto.ErrDecrypt
	}
	if len(f.Payload) > MaxPayload {
		return nil, fmt.Errorf("%w: %d bytes", ErrPayloadTooLarge, len(f.Payload))
	}
	header := Header{Type: f.Type, Flags: f.Flags, PayloadLen: uint32(len(f.Payload))}.Encode()
	aad := make([]byte, 0, HeaderSize+1)
	aad = append(aad, header...)
	aad = append(aad, direction)
	nonce := f.Payload[:crypto.NonceSize]
	ct := f.Payload[crypto.NonceSize:]
	return crypto.Open(key, nonce, ct, aad)
}

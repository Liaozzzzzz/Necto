// Package envelope implements the content-layer Envelope from
// docs/protocol.md §5.1.
//
// The NAS can parse Header (fields 1..9) but cannot decrypt Body. The sender
// signs the canonical message map, the canonical header and the nonce, so a
// member who also has k_env cannot forge a different sender.
package envelope

import (
	"bytes"
	"crypto/ed25519"
	"errors"
	"fmt"
	"io"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// Version is the only Envelope.v value implemented.
const Version uint8 = 1

// SignatureDomain is the domain-separation prefix for BodyWrapper.sig.
const SignatureDomain = "necto/1/env"

var (
	// ErrBadEnvelope means the envelope structure or a field is invalid.
	ErrBadEnvelope = errors.New("envelope: invalid envelope")
	// ErrBadSignature means BodyWrapper.sig did not verify.
	ErrBadSignature = errors.New("envelope: bad signature")
	// ErrSenderMismatch means the supplied identity key does not derive the
	// sender device_id stored in the clear header.
	ErrSenderMismatch = errors.New("envelope: sender does not match identity key")
)

// Header is the clear part of an Envelope (fields 1..9). Its canonical CBOR
// encoding is the AEAD additional authenticated data and part of the signed
// input.
type Header struct {
	Version    uint8
	GroupID     []byte
	Epoch      uint32
	Sender     []byte
	MsgID      []byte
	SentAtMs   int64
	TTLMs      uint64
	Recipients [][]byte // empty means every member except Sender
	BodyType   protocol.MessageType
	// ThreadID is an optional 16-byte clear grouping hint. It is deliberately
	// outside AAD_bytes so old peers ignore it; it is not authenticated and is
	// only used to fold related envelopes into one admin queue row.
	ThreadID []byte
	// Backlog marks a message that was queued because the sender had no live
	// path to the recipient at creation time (or a retry of such a queued
	// item). It lets the receiver enforce its reconnect-catch-up policy
	// without comparing the sender's wall clock with its own. Like ThreadID it
	// is a clear hint outside AAD_bytes; it cannot grant access or change
	// which applier runs and an altered value can only suppress delivery.
	Backlog bool
}

// Envelope is a complete content-layer envelope.
type Envelope struct {
	Header
	Nonce []byte // 24-byte XChaCha20-Poly1305 nonce
	Body  []byte // ciphertext with trailing 16-byte tag
}

// Body is a decrypted and authenticated BodyWrapper.
type Body struct {
	Sig      []byte
	Msg      map[uint8]any
	MsgBytes []byte // canonical CBOR of Msg (the signed bytes)
}

func (h Header) validate() error {
	if h.Version != Version {
		return fmt.Errorf("%w: version %d, want %d", ErrBadEnvelope, h.Version, Version)
	}
	if len(h.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("%w: group_id is %d bytes", ErrBadEnvelope, len(h.GroupID))
	}
	if len(h.Sender) != ids.DeviceIDSize {
		return fmt.Errorf("%w: sender is %d bytes", ErrBadEnvelope, len(h.Sender))
	}
	if len(h.MsgID) != ids.MsgIDSize {
		return fmt.Errorf("%w: msg_id is %d bytes", ErrBadEnvelope, len(h.MsgID))
	}
	if h.BodyType == 0 {
		return fmt.Errorf("%w: body_type is 0", ErrBadEnvelope)
	}
	if len(h.ThreadID) != 0 && len(h.ThreadID) != ids.ThreadIDSize {
		return fmt.Errorf("%w: thread_id is %d bytes", ErrBadEnvelope, len(h.ThreadID))
	}
	for i, r := range h.Recipients {
		if len(r) != ids.DeviceIDSize {
			return fmt.Errorf("%w: recipient %d is %d bytes", ErrBadEnvelope, i, len(r))
		}
	}
	return nil
}

// Validate checks the clear header fields.
func (h Header) Validate() error { return h.validate() }

func recipientsToAny(rs [][]byte) []any {
	out := make([]any, len(rs))
	for i, r := range rs {
		out[i] = r
	}
	return out
}

// Encode returns AAD_bytes: canonical_cbor({1..9}). It includes body_type but
// excludes nonce, body, and the optional unauthenticated ThreadID grouping hint.
func (h Header) Encode() ([]byte, error) {
	if err := h.validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{
		1: h.Version,
		2: h.GroupID,
		3: h.Epoch,
		4: h.Sender,
		5: h.MsgID,
		6: h.SentAtMs,
		7: h.TTLMs,
		8: recipientsToAny(h.Recipients),
		9: uint16(h.BodyType),
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	return b, nil
}

// Validate checks both the clear header and the nonce/body lengths.
func (e Envelope) Validate() error {
	if err := e.Header.validate(); err != nil {
		return err
	}
	if len(e.Nonce) != crypto.NonceSize {
		return fmt.Errorf("%w: nonce is %d bytes, want %d", ErrBadEnvelope, len(e.Nonce), crypto.NonceSize)
	}
	if len(e.Body) < crypto.TagSize {
		return fmt.Errorf("%w: body is %d bytes, want at least %d", ErrBadEnvelope, len(e.Body), crypto.TagSize)
	}
	return nil
}

// Encode returns the canonical CBOR of the complete envelope {1..11}.
func (e Envelope) Encode() ([]byte, error) {
	if err := e.Validate(); err != nil {
		return nil, err
	}
	fields := map[uint8]any{
		1:  e.Version,
		2:  e.GroupID,
		3:  e.Epoch,
		4:  e.Sender,
		5:  e.MsgID,
		6:  e.SentAtMs,
		7:  e.TTLMs,
		8:  recipientsToAny(e.Recipients),
		9:  uint16(e.BodyType),
		10: e.Nonce,
		11: e.Body,
	}
	if len(e.ThreadID) != 0 {
		fields[12] = e.ThreadID
	}
	if e.Backlog {
		fields[13] = true
	}
	b, err := codec.Encode(fields)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	return b, nil
}

// Decode parses a complete canonical Envelope. Unknown keys are skipped.
func Decode(data []byte) (Envelope, error) {
	var e Envelope
	v, err := codec.Decode(data)
	if err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if e.Version, err = codec.GetUint8(m, 1); err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if e.GroupID, err = codec.GetBytes(m, 2); err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if e.Epoch, err = codec.GetUint32(m, 3); err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if e.Sender, err = codec.GetBytes(m, 4); err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if e.MsgID, err = codec.GetBytes(m, 5); err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if e.SentAtMs, err = codec.GetInt(m, 6); err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if e.TTLMs, err = codec.GetUint(m, 7); err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	rawRecipients, err := codec.GetArray(m, 8)
	if err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if len(rawRecipients) > 0 {
		e.Recipients = make([][]byte, len(rawRecipients))
		for i, raw := range rawRecipients {
			b, err := codec.AsBytes(raw)
			if err != nil {
				return e, fmt.Errorf("%w: recipient %d: %v", ErrBadEnvelope, i, err)
			}
			e.Recipients[i] = b
		}
	}
	bodyType, err := codec.GetUint16(m, 9)
	if err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	e.BodyType = protocol.MessageType(bodyType)
	if e.Nonce, err = codec.GetBytes(m, 10); err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if e.Body, err = codec.GetBytes(m, 11); err != nil {
		return e, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if raw, ok := m[12]; ok && raw != nil {
		if e.ThreadID, err = codec.AsBytes(raw); err != nil {
			return e, fmt.Errorf("%w: thread_id: %v", ErrBadEnvelope, err)
		}
	}
	if raw, ok := m[13]; ok {
		if flag, ok := raw.(bool); ok {
			e.Backlog = flag
		}
	}
	if err := e.Validate(); err != nil {
		return e, err
	}
	return e, nil
}

// SignatureInput builds the exact byte string passed to Ed25519:
//
//	"necto/1/env" ‖ AAD_bytes ‖ nonce ‖ canonical_cbor(msg)
//
// It deliberately does not include sig or the ciphertext; see protocol.md §5.1.
func SignatureInput(aadBytes, nonce, msgCBOR []byte) []byte {
	out := make([]byte, 0, len(SignatureDomain)+len(aadBytes)+len(nonce)+len(msgCBOR))
	out = append(out, SignatureDomain...)
	out = append(out, aadBytes...)
	out = append(out, nonce...)
	out = append(out, msgCBOR...)
	return out
}

// Seal encrypts and signs a message. The caller supplies the clear header
// (all fields except nonce/body), the current group key, the sender's Ed25519
// private key, and the message map from protocol.md §7. r supplies the 24-byte
// nonce; production callers use crypto/rand.Reader.
func Seal(h Header, groupKey []byte, senderKey ed25519.PrivateKey, msg map[uint8]any, r io.Reader) (Envelope, error) {
	var env Envelope
	msgCBOR, err := codec.Encode(msg)
	if err != nil {
		return env, fmt.Errorf("%w: msg: %v", ErrBadEnvelope, err)
	}
	return sealCBOR(h, groupKey, senderKey, msgCBOR, r)
}

// SealCBOR is Seal for callers that already encoded a typed message body. The
// bytes must be canonical CBOR for a map of integer-keyed fields.
func SealCBOR(h Header, groupKey []byte, senderKey ed25519.PrivateKey, msgCBOR []byte, r io.Reader) (Envelope, error) {
	return sealCBOR(h, groupKey, senderKey, msgCBOR, r)
}

func sealCBOR(h Header, groupKey []byte, senderKey ed25519.PrivateKey, msgCBOR []byte, r io.Reader) (Envelope, error) {
	var env Envelope
	if err := h.validate(); err != nil {
		return env, err
	}
	if len(senderKey) != ed25519.PrivateKeySize {
		return env, fmt.Errorf("%w: sender private key is %d bytes", ErrBadEnvelope, len(senderKey))
	}
	if r == nil {
		return env, fmt.Errorf("%w: nil random reader", ErrBadEnvelope)
	}
	pub, ok := senderKey.Public().(ed25519.PublicKey)
	if !ok {
		return env, fmt.Errorf("%w: sender key is not Ed25519", ErrBadEnvelope)
	}
	derived, err := ids.DeviceID(pub)
	if err != nil {
		return env, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if !bytes.Equal(derived, h.Sender) {
		return env, ErrSenderMismatch
	}
	aad, err := h.Encode()
	if err != nil {
		return env, err
	}
	msg, err := decodeMessageCBOR(msgCBOR)
	if err != nil {
		return env, err
	}
	nonce := make([]byte, crypto.NonceSize)
	if _, err := io.ReadFull(r, nonce); err != nil {
		return env, fmt.Errorf("%w: read nonce: %v", ErrBadEnvelope, err)
	}
	sig, err := crypto.SignEd25519(senderKey, SignatureInput(aad, nonce, msgCBOR))
	if err != nil {
		return env, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	bodyPlain, err := codec.Encode(map[uint8]any{
		1: sig,
		2: msg,
	})
	if err != nil {
		return env, fmt.Errorf("%w: body: %v", ErrBadEnvelope, err)
	}
	kEnv, err := crypto.DeriveEnvKey(groupKey)
	if err != nil {
		return env, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	defer crypto.Wipe(kEnv)
	body, err := crypto.Seal(kEnv, nonce, bodyPlain, aad)
	if err != nil {
		return env, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	return Envelope{Header: h, Nonce: nonce, Body: body}, nil
}

func decodeMessageCBOR(msgCBOR []byte) (map[uint8]any, error) {
	v, err := codec.Decode(msgCBOR)
	if err != nil {
		return nil, fmt.Errorf("%w: msg: %v", ErrBadEnvelope, err)
	}
	msg, err := codec.AsMap(v)
	if err != nil {
		return nil, fmt.Errorf("%w: msg: %v", ErrBadEnvelope, err)
	}
	again, err := codec.Encode(v)
	if err != nil {
		return nil, fmt.Errorf("%w: msg: %v", ErrBadEnvelope, err)
	}
	if !bytes.Equal(again, msgCBOR) {
		return nil, fmt.Errorf("%w: msg is not canonical CBOR", ErrBadEnvelope)
	}
	return msg, nil
}

// Open decrypts Body and verifies BodyWrapper.sig against senderPub. The
// public key must derive the sender device_id carried in the clear header.
func (e Envelope) Open(groupKey []byte, senderPub ed25519.PublicKey) (*Body, error) {
	if err := e.Validate(); err != nil {
		return nil, err
	}
	if len(senderPub) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("%w: sender public key is %d bytes", ErrBadEnvelope, len(senderPub))
	}
	derived, err := ids.DeviceID(senderPub)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	if !bytes.Equal(derived, e.Sender) {
		return nil, ErrSenderMismatch
	}
	aad, err := e.Header.Encode()
	if err != nil {
		return nil, err
	}
	kEnv, err := crypto.DeriveEnvKey(groupKey)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadEnvelope, err)
	}
	defer crypto.Wipe(kEnv)
	plain, err := crypto.Open(kEnv, e.Nonce, e.Body, aad)
	if err != nil {
		return nil, fmt.Errorf("envelope: open body: %w", err)
	}
	v, err := codec.Decode(plain)
	if err != nil {
		return nil, fmt.Errorf("%w: body wrapper: %v", ErrBadEnvelope, err)
	}
	wrapper, err := codec.AsMap(v)
	if err != nil {
		return nil, fmt.Errorf("%w: body wrapper: %v", ErrBadEnvelope, err)
	}
	sig, err := codec.GetBytes(wrapper, 1)
	if err != nil {
		return nil, fmt.Errorf("%w: body wrapper: %v", ErrBadEnvelope, err)
	}
	msg, err := codec.GetMap(wrapper, 2)
	if err != nil {
		return nil, fmt.Errorf("%w: body wrapper: %v", ErrBadEnvelope, err)
	}
	msgCBOR, err := codec.Encode(msg)
	if err != nil {
		return nil, fmt.Errorf("%w: msg: %v", ErrBadEnvelope, err)
	}
	if len(sig) != ed25519.SignatureSize ||
		!crypto.VerifyEd25519(senderPub, SignatureInput(aad, e.Nonce, msgCBOR), sig) {
		return nil, ErrBadSignature
	}
	return &Body{Sig: sig, Msg: msg, MsgBytes: msgCBOR}, nil
}

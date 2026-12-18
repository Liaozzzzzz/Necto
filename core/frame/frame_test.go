package frame

import (
	"bytes"
	"encoding/hex"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/crypto"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func unhex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestHeaderLayout(t *testing.T) {
	got := Header{Type: TypeSealed, Flags: 0, PayloadLen: 3}.Encode()
	want := unhex(t, "4e43544f010002000000000003")
	if !bytes.Equal(got, want) {
		t.Fatalf("header = %x, want %x", got, want)
	}
	got = Header{Type: TypeBlobChunk, Flags: FlagAckReq, PayloadLen: 0x01020304}.Encode()
	want = unhex(t, "4e43544f010003000201020304")
	if !bytes.Equal(got, want) {
		t.Fatalf("header = %x, want %x", got, want)
	}
}

func TestFrameRoundTrip(t *testing.T) {
	f := Frame{Type: TypeSealed, Flags: FlagAckReq, Payload: []byte("opaque bytes")}
	wire, err := EncodeFrame(f)
	if err != nil {
		t.Fatal(err)
	}
	if len(wire) != HeaderSize+len(f.Payload) {
		t.Fatalf("wire length = %d", len(wire))
	}
	if got := wire[:4]; string(got) != Magic || wire[4] != Version {
		t.Fatalf("bad prefix %x", wire[:5])
	}
	got, err := DecodeFrame(wire)
	if err != nil {
		t.Fatal(err)
	}
	if got.Type != f.Type || got.Flags != f.Flags || !bytes.Equal(got.Payload, f.Payload) {
		t.Fatalf("decoded frame = %+v", got)
	}
	// Empty payload is valid and decodes to nil/empty.
	wire, _ = EncodeFrame(Frame{Type: TypePing})
	empty, err := DecodeFrame(wire)
	if err != nil || empty.Type != TypePing || len(empty.Payload) != 0 {
		t.Fatalf("empty frame = %+v, %v", empty, err)
	}
	// The decoded payload must not alias the input buffer.
	wire, _ = EncodeFrame(Frame{Type: TypePing, Payload: []byte("abc")})
	decoded, _ := DecodeFrame(wire)
	wire[HeaderSize] = 'X'
	if string(decoded.Payload) != "abc" {
		t.Fatal("decoded payload aliases the wire buffer")
	}
}

func TestUnknownFrameTypeIsDecodable(t *testing.T) {
	unknown := Type(0x7777)
	if unknown.Known() {
		t.Fatal("unknown type reported as known")
	}
	wire, err := EncodeFrame(Frame{Type: unknown, Payload: []byte("new feature")})
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeFrame(wire)
	if err != nil {
		t.Fatal(err)
	}
	if got.Type != unknown {
		t.Fatalf("type = %x", uint16(got.Type))
	}
	if !TypeSealed.Known() || !TypeError.Known() {
		t.Fatal("known types reported as unknown")
	}
	if got := TypeSealed.String(); got != "SEALED" {
		t.Fatalf("TypeSealed.String = %q", got)
	}
}

func TestDecodeErrors(t *testing.T) {
	valid, _ := EncodeFrame(Frame{Type: TypePing, Payload: []byte("12345678")})
	mutate := func(at int, b byte) []byte {
		x := append([]byte(nil), valid...)
		x[at] = b
		return x
	}
	tests := []struct {
		name string
		in   []byte
		want error
	}{
		{"empty", nil, ErrShort},
		{"short header", valid[:12], ErrShort},
		{"bad magic", mutate(0, 'X'), ErrBadMagic},
		{"bad version", mutate(4, 2), ErrBadVersion},
		{"reserved MORE flag", mutate(8, 0x01), ErrBadFlags},
		{"unknown flag bit", mutate(7, 0x80), ErrBadFlags},
		{"truncated payload", valid[:len(valid)-1], ErrLengthMismatch},
		{"trailing bytes", append(append([]byte(nil), valid...), 0), ErrLengthMismatch},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := DecodeFrame(tc.in); !errors.Is(err, tc.want) {
				t.Fatalf("DecodeFrame error = %v, want %v", err, tc.want)
			}
		})
	}

	// Announced length over the hard limit must be rejected from the header
	// alone, before trying to match the buffer length.
	huge := append([]byte(nil), valid[:HeaderSize]...)
	huge[9], huge[10], huge[11], huge[12] = 0x00, 0x10, 0x00, 0x01 // 1 MiB + 1
	if _, err := DecodeFrame(huge); !errors.Is(err, ErrPayloadTooLarge) {
		t.Fatalf("oversize length error = %v, want ErrPayloadTooLarge", err)
	}

	// The encoder enforces the same limits.
	if _, err := EncodeFrame(Frame{Type: TypeSealed, Flags: FlagMore}); !errors.Is(err, ErrBadFlags) {
		t.Errorf("EncodeFrame(FlagMore) = %v, want ErrBadFlags", err)
	}
	if _, err := EncodeFrame(Frame{Type: TypeSealed, Payload: make([]byte, MaxPayload+1)}); !errors.Is(err, ErrPayloadTooLarge) {
		t.Errorf("EncodeFrame(oversize) = %v, want ErrPayloadTooLarge", err)
	}
	// Exactly 1 MiB is allowed.
	if _, err := EncodeFrame(Frame{Type: TypeSealed, Payload: make([]byte, MaxPayload)}); err != nil {
		t.Errorf("EncodeFrame(1 MiB) = %v", err)
	}
}

func TestSealedFrameGolden(t *testing.T) {
	key := seq(0, 32)
	nonceReader := bytes.NewReader(seq(100, crypto.NonceSize))
	f, err := SealPayload(key, TypeSealed, FlagAckReq, []byte("hello sealed"), DirectionClientToServer, nonceReader)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := EncodeFrame(f)
	if err != nil {
		t.Fatal(err)
	}
	const want = "4e43544f0100020002000000346465666768696a6b6c6d6e6f707172737475767778797a7b141695dc900efae7e65cf85bab47f9013ccd6b67170077377dea99ca"
	if got := hex.EncodeToString(wire); got != want {
		t.Fatalf("sealed frame = %s, want %s", got, want)
	}
	back, err := OpenPayload(key, f, DirectionClientToServer)
	if err != nil || string(back) != "hello sealed" {
		t.Fatalf("OpenPayload = %q, %v", back, err)
	}
}

func TestSealedFrameAADBinding(t *testing.T) {
	key := seq(1, 32)
	f, err := SealPayload(key, TypeSealed, 0, []byte("payload"), DirectionClientToServer,
		bytes.NewReader(seq(0, crypto.NonceSize)))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := OpenPayload(key, f, DirectionServerToClient); !errors.Is(err, crypto.ErrDecrypt) {
		t.Error("direction flip was not detected")
	}
	flippedType := f
	flippedType.Type = TypeBlobChunk
	if _, err := OpenPayload(key, flippedType, DirectionClientToServer); !errors.Is(err, crypto.ErrDecrypt) {
		t.Error("frame type change was not detected")
	}
	flippedFlags := f
	flippedFlags.Flags = FlagAckReq
	if _, err := OpenPayload(key, flippedFlags, DirectionClientToServer); !errors.Is(err, crypto.ErrDecrypt) {
		t.Error("frame flags change was not detected")
	}
	tampered := f
	tampered.Payload = append([]byte(nil), f.Payload...)
	tampered.Payload[len(tampered.Payload)-1] ^= 1
	if _, err := OpenPayload(key, tampered, DirectionClientToServer); !errors.Is(err, crypto.ErrDecrypt) {
		t.Error("ciphertext tag tamper was not detected")
	}
	if _, err := OpenPayload(seq(2, 32), f, DirectionClientToServer); !errors.Is(err, crypto.ErrDecrypt) {
		t.Error("wrong key was not detected")
	}
	if _, err := OpenPayload(key, Frame{Type: TypeSealed}, DirectionClientToServer); !errors.Is(err, crypto.ErrDecrypt) {
		t.Error("short payload must fail authentication")
	}
	if _, err := SealPayload(key, TypeSealed, 0, []byte("x"), 0x02, bytes.NewReader(seq(0, 24))); !errors.Is(err, ErrBadDirection) {
		t.Error("bad direction must be rejected")
	}
	if _, err := OpenPayload(key, f, 0x02); !errors.Is(err, ErrBadDirection) {
		t.Error("bad open direction must be rejected")
	}
	// Plaintext too large to fit with nonce+tag must fail before encryption.
	if _, err := SealPayload(key, TypeSealed, 0, make([]byte, MaxPayload), DirectionClientToServer,
		bytes.NewReader(seq(0, 24))); !errors.Is(err, ErrPayloadTooLarge) {
		t.Errorf("oversize plaintext error = %v, want ErrPayloadTooLarge", err)
	}
}

func FuzzDecodeFrameNoPanic(f *testing.F) {
	seeds := [][]byte{
		{},
		unhexF("4e43544f0100020000000000"),
		unhexF("4e43544f01000200020000000161"),
		unhexF("4e43544f0100090000000000"),
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		fr, err := DecodeFrame(data)
		if err != nil {
			return
		}
		again, err := EncodeFrame(fr)
		if err != nil {
			t.Fatalf("decoded frame failed to encode: %v", err)
		}
		if !bytes.Equal(again, data) {
			t.Fatalf("decode/encode changed bytes: %x -> %x", data, again)
		}
	})
}

func unhexF(s string) []byte {
	b, _ := hex.DecodeString(s)
	return b
}

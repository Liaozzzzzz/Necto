package codec

import (
	"bytes"
	"encoding/hex"
	"errors"
	"math"
	"reflect"
	"testing"
)

func unhex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestEncodePrimitiveVectors(t *testing.T) {
	tests := []struct {
		name string
		in   any
		hex  string
	}{
		{"uint 0", uint64(0), "00"},
		{"uint 23", uint64(23), "17"},
		{"uint 24", uint64(24), "1818"},
		{"uint 255", uint64(255), "18ff"},
		{"uint 256", uint64(256), "190100"},
		{"uint 65535", uint64(65535), "19ffff"},
		{"uint 65536", uint64(65536), "1a00010000"},
		{"uint max32", uint64(math.MaxUint32), "1affffffff"},
		{"uint max64", uint64(math.MaxUint64), "1bffffffffffffffff"},
		{"neg -1", int64(-1), "20"},
		{"neg -24", int64(-24), "37"},
		{"neg -25", int64(-25), "3818"},
		{"neg -256", int64(-256), "38ff"},
		{"neg -257", int64(-257), "390100"},
		{"neg min64", int64(math.MinInt64), "3b7fffffffffffffff"},
		{"false", false, "f4"},
		{"true", true, "f5"},
		{"null", nil, "f6"},
		{"empty text", "", "60"},
		{"text", "a", "6161"},
		{"text hello", "hello", "6568656c6c6f"},
		{"empty bytes", []byte{}, "40"},
		{"bytes", []byte{0, 1, 2, 3}, "4400010203"},
		{"empty array", []any{}, "80"},
		{"array", []any{uint64(1), uint64(2), uint64(3)}, "83010203"},
		{"empty map", map[uint8]any{}, "a0"},
		{"map sorted", map[uint8]any{2: "b", 1: "a"}, "a2016161026162"},
		{"nested", map[uint8]any{1: []any{uint64(1), "x"}, 2: map[uint8]any{}}, "a2018201617802a0"},
		{"uint shapes encode same", uint(7), "07"},
		{"int zero", int(0), "00"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Encode(tc.in)
			if err != nil {
				t.Fatal(err)
			}
			want := unhex(t, tc.hex)
			if !bytes.Equal(got, want) {
				t.Fatalf("Encode(%#v) = %x, want %x", tc.in, got, want)
			}
			back, err := Decode(got)
			if err != nil {
				t.Fatalf("Decode(%x): %v", got, err)
			}
			again, err := Encode(back)
			if err != nil {
				t.Fatalf("re-Encode: %v", err)
			}
			if !bytes.Equal(again, got) {
				t.Fatalf("round-trip bytes = %x, want %x", again, got)
			}
		})
	}
}

func TestRoundTripStructured(t *testing.T) {
	in := map[uint8]any{
		1:   uint64(1),
		2:   []byte("group-id-16-byte"),
		3:   []any{uint64(0x10), int64(-5), "x", map[uint8]any{1: true, 2: nil}},
		200: "unknown field kept by the generic decoder",
	}
	enc, err := Encode(in)
	if err != nil {
		t.Fatal(err)
	}
	got, err := Decode(enc)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, in) {
		t.Fatalf("Decode(Encode(x)) = %#v, want %#v", got, in)
	}
	again, err := Encode(got)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(enc, again) {
		t.Fatalf("re-encode changed bytes:\n got %x\nwant %x", again, enc)
	}
}

func TestDecodeRejectsNonCanonical(t *testing.T) {
	tests := []struct {
		name string
		hex  string
		want error
	}{
		{"unordered map", "a2026161016162", ErrNonCanonical},
		{"duplicate map key", "a201020103", ErrNonCanonical},
		{"reserved key zero", "a10001", ErrInvalidKey},
		{"text key", "a1616101", ErrInvalidKey},
		{"key above 255", "a119010001", ErrInvalidKey},
		{"non-shortest uint8", "1817", ErrNonCanonical},
		{"non-shortest uint16", "1900ff", ErrNonCanonical},
		{"non-shortest uint32", "1a0000ffff", ErrNonCanonical},
		{"non-shortest uint64", "1b00000000ffffffff", ErrNonCanonical},
		{"non-shortest negative", "3817", ErrNonCanonical},
		{"float", "f93e00", ErrUnsupported},
		{"tag", "c000", ErrUnsupported},
		{"undefined", "f7", ErrUnsupported},
		{"indefinite array", "9fff", ErrUnsupported},
		{"indefinite bytes", "5f41ff", ErrUnsupported},
		{"non-utf8 text", "61ff", ErrUnsupported},
		{"negative out of range", "3bffffffffffffffff", ErrUnsupported},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Decode(unhex(t, tc.hex))
			if !errors.Is(err, tc.want) {
				t.Fatalf("Decode(%s) error = %v, want %v", tc.hex, err, tc.want)
			}
		})
	}
}

func TestDecodeRejectsTruncatedAndTrailing(t *testing.T) {
	bad := []string{
		"", "1a", "1a00", "1b00000000000000", "41", "61", "82", "81",
		"a101", "f8", "9f",
	}
	for _, h := range bad {
		if _, err := Decode(unhex(t, h)); err == nil {
			t.Errorf("Decode(%q) unexpectedly succeeded", h)
		}
	}
	if _, err := Decode(unhex(t, "0000")); !errors.Is(err, ErrTrailingData) {
		t.Fatalf("trailing data error = %v, want ErrTrailingData", err)
	}
}

func TestDepthLimit(t *testing.T) {
	// One array per nesting level: 0x81 <item>.
	deep := make([]byte, MaxDepth+2)
	for i := range deep {
		deep[i] = 0x81
	}
	deep[len(deep)-1] = 0
	if _, err := Decode(deep); !errors.Is(err, ErrTooDeep) {
		t.Fatalf("deep nesting error = %v, want ErrTooDeep", err)
	}
	// The encoder has the same guard.
	var v any = uint64(0)
	for i := 0; i <= MaxDepth; i++ {
		v = []any{v}
	}
	if _, err := Encode(v); !errors.Is(err, ErrTooDeep) {
		t.Fatalf("deep Encode error = %v, want ErrTooDeep", err)
	}
}

func TestEncodeRejectsUnsupportedTypes(t *testing.T) {
	for _, v := range []any{
		float64(1.5), float32(1), map[string]any{"a": 1}, []string{"a"},
		struct{}{}, make(chan int),
	} {
		if _, err := Encode(v); !errors.Is(err, ErrType) {
			t.Errorf("Encode(%T) error = %v, want ErrType", v, err)
		}
	}
	if _, err := Encode(map[uint8]any{0: uint64(1)}); !errors.Is(err, ErrInvalidKey) {
		t.Fatalf("key zero Encode error = %v, want ErrInvalidKey", err)
	}
}

func TestDecodeMapKeyOrderAcrossLengths(t *testing.T) {
	// Keys 23, 24, 255, 256 are impossible as uint8 (256 out of range), but
	// 23 -> 24 crosses the one-byte boundary. The encoder must still emit 23
	// before 24, and the decoder must accept that order.
	in := map[uint8]any{24: uint64(2), 23: uint64(1)}
	b, err := Encode(in)
	if err != nil {
		t.Fatal(err)
	}
	want := unhex(t, "a21701181802")
	if !bytes.Equal(b, want) {
		t.Fatalf("Encode = %x, want %x", b, want)
	}
	if _, err := Decode(b); err != nil {
		t.Fatal(err)
	}
}

func FuzzDecodeNoPanic(f *testing.F) {
	seeds := [][]byte{
		{},
		{0x00},
		{0xa2, 0x01, 0x02, 0x02, 0x03},
		{0x83, 0x01, 0x61, 0x61, 0x41, 0x00},
		{0xf9, 0x3e, 0x00},
		{0x9f, 0x01, 0xff},
	}
	for _, seed := range seeds {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		v, err := Decode(data)
		if err != nil {
			return
		}
		// Any accepted value must re-encode to exactly the same bytes.
		again, err := Encode(v)
		if err != nil {
			t.Fatalf("accepted value failed to encode: %v", err)
		}
		if !bytes.Equal(again, data) {
			t.Fatalf("accepted non-canonical bytes:\n got %x\nwant %x", data, again)
		}
	})
}

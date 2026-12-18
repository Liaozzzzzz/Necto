// Package codec implements the restricted canonical CBOR profile used by
// necto/1 (docs/protocol.md §1.2, ADR-0005).
//
// The profile is deliberately tiny:
//
//   - maps have unsigned integer keys in 1..255, strictly ascending;
//   - integers use their shortest encoding;
//   - floats, tags, indefinite lengths, and bignums are rejected;
//   - decoded values are uint64, int64, bool, nil, string, []byte, []any or
//     map[uint8]any.
//
// Decoders reject non-canonical input. That matters because transcript hashes
// and signatures are computed over encoded bytes: accepting a second encoding
// of the same value would let two peers disagree about what was signed.
package codec

import (
	"errors"
	"fmt"
	"math"
	"unicode/utf8"
)

// Limits keep malformed input from allocating unbounded memory. Frames are
// capped at 1 MiB, so these are generous for legitimate protocol messages.
const (
	MaxDepth = 32
	maxItems = 1 << 20
)

var (
	// ErrTruncated means the input ended inside a CBOR item.
	ErrTruncated = errors.New("codec: truncated input")
	// ErrNonCanonical means the input is valid CBOR but outside the necto/1
	// canonical profile (non-minimal integer, unordered/duplicate map keys).
	ErrNonCanonical = errors.New("codec: non-canonical encoding")
	// ErrUnsupported means the CBOR major type or simple value is not part of
	// the necto/1 profile (float, tag, undefined, indefinite length, ...).
	ErrUnsupported = errors.New("codec: unsupported CBOR item")
	// ErrInvalidKey means a map key was not an integer in 1..255.
	ErrInvalidKey = errors.New("codec: invalid map key")
	// ErrTooDeep means nesting exceeded MaxDepth.
	ErrTooDeep = errors.New("codec: nesting too deep")
	// ErrTrailingData means bytes followed the top-level CBOR item.
	ErrTrailingData = errors.New("codec: trailing data")
	// ErrType means a Go value cannot be represented in the necto/1 profile.
	ErrType = errors.New("codec: unsupported Go type")
)

// Encode returns the canonical CBOR encoding of v.
//
// Supported Go values: nil, bool, all built-in integer types, string, []byte,
// []any, and map[uint8]any. Maps are emitted in ascending key order. Callers
// must convert signed values that may be negative to int/int64 (not uint64).
func Encode(v any) ([]byte, error) {
	e := encoder{buf: make([]byte, 0, 64)}
	if err := e.value(v, 0); err != nil {
		return nil, err
	}
	return e.buf, nil
}

// MustEncode is Encode for code-generated static data and tests. It panics on
// error; production protocol code must use Encode.
func MustEncode(v any) []byte {
	b, err := Encode(v)
	if err != nil {
		panic(err)
	}
	return b
}

type encoder struct {
	buf []byte
}

func (e *encoder) value(v any, depth int) error {
	if depth > MaxDepth {
		return ErrTooDeep
	}
	switch x := v.(type) {
	case nil:
		e.buf = append(e.buf, 0xf6)
	case bool:
		if x {
			e.buf = append(e.buf, 0xf5)
		} else {
			e.buf = append(e.buf, 0xf4)
		}
	case uint:
		e.uint(uint64(x))
	case uint8:
		e.uint(uint64(x))
	case uint16:
		e.uint(uint64(x))
	case uint32:
		e.uint(uint64(x))
	case uint64:
		e.uint(x)
	case int:
		e.integer(int64(x))
	case int8:
		e.integer(int64(x))
	case int16:
		e.integer(int64(x))
	case int32:
		e.integer(int64(x))
	case int64:
		e.integer(x)
	case string:
		e.head(3, uint64(len(x)))
		e.buf = append(e.buf, x...)
	case []byte:
		e.head(2, uint64(len(x)))
		e.buf = append(e.buf, x...)
	case []any:
		e.head(4, uint64(len(x)))
		for _, item := range x {
			if err := e.value(item, depth+1); err != nil {
				return err
			}
		}
	case map[uint8]any:
		for key := range x {
			if key == 0 {
				return fmt.Errorf("%w: key 0 is reserved", ErrInvalidKey)
			}
		}
		e.head(5, uint64(len(x)))
		// Iterating numeric keys in order is cheaper and more obviously
		// canonical than sorting a slice. 0 is reserved, so walk 1..255.
		for key := uint16(1); key <= 255; key++ {
			item, ok := x[uint8(key)]
			if !ok {
				continue
			}
			e.uint(uint64(key))
			if err := e.value(item, depth+1); err != nil {
				return err
			}
		}
	default:
		return fmt.Errorf("%w: %T", ErrType, v)
	}
	return nil
}

// integer encodes signed integers as shortest-form CBOR major types 0/1.
func (e *encoder) integer(v int64) {
	if v >= 0 {
		e.uint(uint64(v))
		return
	}
	// ^v is -1-v without overflowing at math.MinInt64.
	e.head(1, ^uint64(v))
}

func (e *encoder) uint(v uint64) { e.head(0, v) }

func (e *encoder) head(major byte, n uint64) {
	prefix := major << 5
	switch {
	case n < 24:
		e.buf = append(e.buf, prefix|byte(n))
	case n <= math.MaxUint8:
		e.buf = append(e.buf, prefix|24, byte(n))
	case n <= math.MaxUint16:
		e.buf = append(e.buf, prefix|25, byte(n>>8), byte(n))
	case n <= math.MaxUint32:
		e.buf = append(e.buf, prefix|26,
			byte(n>>24), byte(n>>16), byte(n>>8), byte(n))
	default:
		e.buf = append(e.buf, prefix|27,
			byte(n>>56), byte(n>>48), byte(n>>40), byte(n>>32),
			byte(n>>24), byte(n>>16), byte(n>>8), byte(n))
	}
}

// Decode parses exactly one canonical CBOR item. Trailing bytes are an error.
//
// Decoded Go types are uint64, int64, bool, nil, string, []byte, []any and
// map[uint8]any. Unknown integer keys remain in the map; typed message decoders
// decide which keys they understand and skip the rest.
func Decode(data []byte) (any, error) {
	d := decoder{data: data}
	v, err := d.value(0)
	if err != nil {
		return nil, err
	}
	if d.off != len(data) {
		return nil, fmt.Errorf("%w: %d byte(s) after top-level item", ErrTrailingData, len(data)-d.off)
	}
	return v, nil
}

type decoder struct {
	data []byte
	off  int
}

func (d *decoder) value(depth int) (any, error) {
	if depth > MaxDepth {
		return nil, ErrTooDeep
	}
	major, arg, err := d.head()
	if err != nil {
		return nil, err
	}
	switch major {
	case 0:
		return arg, nil
	case 1:
		if arg > math.MaxInt64 {
			return nil, fmt.Errorf("%w: negative integer out of int64 range", ErrUnsupported)
		}
		// -1-arg, computed without overflowing.
		return ^int64(arg), nil
	case 2:
		b, err := d.take(arg)
		if err != nil {
			return nil, err
		}
		out := make([]byte, len(b))
		copy(out, b)
		return out, nil
	case 3:
		b, err := d.take(arg)
		if err != nil {
			return nil, err
		}
		if !utf8.Valid(b) {
			return nil, fmt.Errorf("%w: text string is not UTF-8", ErrUnsupported)
		}
		return string(b), nil
	case 4:
		if arg > maxItems || arg > uint64(len(d.data)-d.off) {
			if arg > uint64(len(d.data)-d.off) {
				return nil, ErrTruncated
			}
			return nil, fmt.Errorf("%w: array has too many items", ErrUnsupported)
		}
		out := make([]any, 0, int(arg))
		for i := uint64(0); i < arg; i++ {
			item, err := d.value(depth + 1)
			if err != nil {
				return nil, err
			}
			out = append(out, item)
		}
		return out, nil
	case 5:
		if arg > maxItems || arg > uint64(len(d.data)-d.off)/2 {
			if arg > uint64(len(d.data)-d.off)/2 {
				return nil, ErrTruncated
			}
			return nil, fmt.Errorf("%w: map has too many items", ErrUnsupported)
		}
		out := make(map[uint8]any, int(arg))
		lastKey := -1
		for i := uint64(0); i < arg; i++ {
			key, err := d.mapKey()
			if err != nil {
				return nil, err
			}
			if int(key) <= lastKey {
				return nil, fmt.Errorf("%w: map key %d after %d", ErrNonCanonical, key, lastKey)
			}
			lastKey = int(key)
			item, err := d.value(depth + 1)
			if err != nil {
				return nil, err
			}
			out[key] = item
		}
		return out, nil
	case 6:
		return nil, fmt.Errorf("%w: tag", ErrUnsupported)
	case 7:
		switch arg {
		case 20:
			return false, nil
		case 21:
			return true, nil
		case 22:
			return nil, nil
		default:
			return nil, fmt.Errorf("%w: simple/float value %d", ErrUnsupported, arg)
		}
	default:
		// The major type is a 3-bit field, so this is unreachable.
		return nil, fmt.Errorf("%w: major type %d", ErrUnsupported, major)
	}
}

// mapKey reads a map key and enforces the integer-key profile.
func (d *decoder) mapKey() (uint8, error) {
	major, arg, err := d.head()
	if err != nil {
		return 0, err
	}
	if major != 0 || arg == 0 || arg > 255 {
		return 0, fmt.Errorf("%w: need an integer in 1..255", ErrInvalidKey)
	}
	return uint8(arg), nil
}

// head reads a CBOR initial byte and its argument, rejecting indefinite
// lengths and non-minimal encodings.
func (d *decoder) head() (major byte, arg uint64, err error) {
	if d.off >= len(d.data) {
		return 0, 0, ErrTruncated
	}
	b := d.data[d.off]
	d.off++
	major = b >> 5
	ai := b & 0x1f
	switch {
	case ai < 24:
		return major, uint64(ai), nil
	case ai == 24:
		if len(d.data)-d.off < 1 {
			return 0, 0, ErrTruncated
		}
		arg = uint64(d.data[d.off])
		d.off++
		if arg < 24 {
			return 0, 0, fmt.Errorf("%w: integer %d not shortest", ErrNonCanonical, arg)
		}
	case ai == 25:
		if len(d.data)-d.off < 2 {
			return 0, 0, ErrTruncated
		}
		arg = uint64(d.data[d.off])<<8 | uint64(d.data[d.off+1])
		d.off += 2
		if arg <= math.MaxUint8 {
			return 0, 0, fmt.Errorf("%w: integer %d not shortest", ErrNonCanonical, arg)
		}
	case ai == 26:
		if len(d.data)-d.off < 4 {
			return 0, 0, ErrTruncated
		}
		arg = uint64(d.data[d.off])<<24 | uint64(d.data[d.off+1])<<16 |
			uint64(d.data[d.off+2])<<8 | uint64(d.data[d.off+3])
		d.off += 4
		if arg <= math.MaxUint16 {
			return 0, 0, fmt.Errorf("%w: integer %d not shortest", ErrNonCanonical, arg)
		}
	case ai == 27:
		if len(d.data)-d.off < 8 {
			return 0, 0, ErrTruncated
		}
		for i := 0; i < 8; i++ {
			arg = arg<<8 | uint64(d.data[d.off+i])
		}
		d.off += 8
		if arg <= math.MaxUint32 {
			return 0, 0, fmt.Errorf("%w: integer %d not shortest", ErrNonCanonical, arg)
		}
	default:
		// 28..30 are reserved; 31 is an indefinite length. Neither belongs to
		// the fixed-length necto/1 profile.
		return 0, 0, fmt.Errorf("%w: additional info %d", ErrUnsupported, ai)
	}
	return major, arg, nil
}

func (d *decoder) take(n uint64) ([]byte, error) {
	if n > uint64(len(d.data)-d.off) {
		return nil, ErrTruncated
	}
	b := d.data[d.off : d.off+int(n)]
	d.off += int(n)
	return b, nil
}

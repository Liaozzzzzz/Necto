package codec

import (
	"errors"
	"fmt"
	"math"
)

// ErrMissingField means a required integer keyed field was absent.
var ErrMissingField = errors.New("codec: missing field")

// ErrFieldType means a field was present but had the wrong CBOR type or range.
var ErrFieldType = errors.New("codec: wrong field type")

// AsUint accepts only CBOR unsigned integers (major type 0).
func AsUint(v any) (uint64, error) {
	u, ok := v.(uint64)
	if !ok {
		return 0, fmt.Errorf("%w: got %T, want uint64", ErrFieldType, v)
	}
	return u, nil
}

// AsInt accepts a CBOR integer of either sign and requires it to fit int64.
func AsInt(v any) (int64, error) {
	switch x := v.(type) {
	case int64:
		return x, nil
	case uint64:
		if x > math.MaxInt64 {
			return 0, fmt.Errorf("%w: unsigned value %d overflows int64", ErrFieldType, x)
		}
		return int64(x), nil
	default:
		return 0, fmt.Errorf("%w: got %T, want integer", ErrFieldType, v)
	}
}

func asUintRange(v any, max uint64, name string) (uint64, error) {
	u, err := AsUint(v)
	if err != nil {
		return 0, err
	}
	if u > max {
		return 0, fmt.Errorf("%w: %s value %d out of range", ErrFieldType, name, u)
	}
	return u, nil
}

// AsUint8, AsUint16 and AsUint32 enforce the protocol's integer widths.
func AsUint8(v any) (uint8, error) {
	u, err := asUintRange(v, math.MaxUint8, "u8")
	return uint8(u), err
}

func AsUint16(v any) (uint16, error) {
	u, err := asUintRange(v, math.MaxUint16, "u16")
	return uint16(u), err
}

func AsUint32(v any) (uint32, error) {
	u, err := asUintRange(v, math.MaxUint32, "u32")
	return uint32(u), err
}

func AsBool(v any) (bool, error) {
	b, ok := v.(bool)
	if !ok {
		return false, fmt.Errorf("%w: got %T, want bool", ErrFieldType, v)
	}
	return b, nil
}

func AsBytes(v any) ([]byte, error) {
	b, ok := v.([]byte)
	if !ok {
		return nil, fmt.Errorf("%w: got %T, want bstr", ErrFieldType, v)
	}
	return b, nil
}

func AsText(v any) (string, error) {
	s, ok := v.(string)
	if !ok {
		return "", fmt.Errorf("%w: got %T, want tstr", ErrFieldType, v)
	}
	return s, nil
}

func AsArray(v any) ([]any, error) {
	a, ok := v.([]any)
	if !ok {
		return nil, fmt.Errorf("%w: got %T, want array", ErrFieldType, v)
	}
	return a, nil
}

func AsMap(v any) (map[uint8]any, error) {
	m, ok := v.(map[uint8]any)
	if !ok {
		return nil, fmt.Errorf("%w: got %T, want map", ErrFieldType, v)
	}
	return m, nil
}

func get(m map[uint8]any, key uint8) (any, error) {
	v, ok := m[key]
	if !ok {
		return nil, fmt.Errorf("%w: %d", ErrMissingField, key)
	}
	return v, nil
}

// GetUint returns a required u64 field.
func GetUint(m map[uint8]any, key uint8) (uint64, error) {
	v, err := get(m, key)
	if err != nil {
		return 0, err
	}
	return AsUint(v)
}

// GetUint8/16/32 return required bounded unsigned integer fields.
func GetUint8(m map[uint8]any, key uint8) (uint8, error) {
	v, err := get(m, key)
	if err != nil {
		return 0, err
	}
	return AsUint8(v)
}

func GetUint16(m map[uint8]any, key uint8) (uint16, error) {
	v, err := get(m, key)
	if err != nil {
		return 0, err
	}
	return AsUint16(v)
}

func GetUint32(m map[uint8]any, key uint8) (uint32, error) {
	v, err := get(m, key)
	if err != nil {
		return 0, err
	}
	return AsUint32(v)
}

func GetInt(m map[uint8]any, key uint8) (int64, error) {
	v, err := get(m, key)
	if err != nil {
		return 0, err
	}
	return AsInt(v)
}

func GetBool(m map[uint8]any, key uint8) (bool, error) {
	v, err := get(m, key)
	if err != nil {
		return false, err
	}
	return AsBool(v)
}

func GetBytes(m map[uint8]any, key uint8) ([]byte, error) {
	v, err := get(m, key)
	if err != nil {
		return nil, err
	}
	return AsBytes(v)
}

func GetText(m map[uint8]any, key uint8) (string, error) {
	v, err := get(m, key)
	if err != nil {
		return "", err
	}
	return AsText(v)
}

func GetArray(m map[uint8]any, key uint8) ([]any, error) {
	v, err := get(m, key)
	if err != nil {
		return nil, err
	}
	return AsArray(v)
}

func GetMap(m map[uint8]any, key uint8) (map[uint8]any, error) {
	v, err := get(m, key)
	if err != nil {
		return nil, err
	}
	return AsMap(v)
}

// GetOptionalBytes returns a nullable bytes field. present=false means the key
// was absent; nil is returned for both an explicit CBOR null and an absent key
// when the caller wants "not provided" semantics.
func GetOptionalBytes(m map[uint8]any, key uint8) (b []byte, isNull bool, err error) {
	v, ok := m[key]
	if !ok || v == nil {
		return nil, true, nil
	}
	b, err = AsBytes(v)
	if err != nil {
		return nil, false, err
	}
	return b, false, nil
}

// GetOptionalText returns a nullable text field.
func GetOptionalText(m map[uint8]any, key uint8) (s *string, err error) {
	v, ok := m[key]
	if !ok || v == nil {
		return nil, nil
	}
	text, err := AsText(v)
	if err != nil {
		return nil, err
	}
	return &text, nil
}

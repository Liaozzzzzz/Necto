// Package foldersync contains the pure logic shared by the folder-sync
// engine: relative path safety helpers, local tree scanning, vector clocks,
// change detection and conflict naming. It deliberately has no network or
// filesystem mutation code so the rules can be unit-tested in isolation.
package foldersync

import (
	"bytes"
	"errors"
	"fmt"
	"sort"

	"github.com/liaozzzzzz/necto/core/codec"
)

// Vector is a per-path version vector keyed by device id (lowercase hex).
// It is the causal history used to decide whether an update is a descendant,
// a duplicate, or a concurrent edit that must become a conflict copy.
type Vector map[string]uint64

// Relation is the causal comparison between two vectors.
type Relation uint8

const (
	Equal Relation = iota
	Before
	After
	Concurrent
)

func (r Relation) String() string {
	switch r {
	case Equal:
		return "equal"
	case Before:
		return "before"
	case After:
		return "after"
	case Concurrent:
		return "concurrent"
	default:
		return fmt.Sprintf("unknown(%d)", uint8(r))
	}
}

// Clone returns an independent copy.
func (v Vector) Clone() Vector {
	out := make(Vector, len(v))
	for k, n := range v {
		out[k] = n
	}
	return out
}

// Next returns a copy with device's counter incremented.
func (v Vector) Next(device string) Vector {
	out := v.Clone()
	out[device]++
	return out
}

// Merge returns the point-wise maximum of two vectors. It is the correct
// value to store after accepting either a causally newer or a concurrent
// remote update.
func (v Vector) Merge(other Vector) Vector {
	out := v.Clone()
	for k, n := range other {
		if n > out[k] {
			out[k] = n
		}
	}
	return out
}

// Compare compares v with other causally.
func (v Vector) Compare(other Vector) Relation {
	less, greater := false, false
	keys := make(map[string]struct{}, len(v)+len(other))
	for k := range v {
		keys[k] = struct{}{}
	}
	for k := range other {
		keys[k] = struct{}{}
	}
	for k := range keys {
		a, b := v[k], other[k]
		if a < b {
			less = true
		}
		if a > b {
			greater = true
		}
	}
	switch {
	case !less && !greater:
		return Equal
	case less && !greater:
		return Before
	case greater && !less:
		return After
	default:
		return Concurrent
	}
}

// Equal reports whether two vectors are causally identical.
func (v Vector) Equal(other Vector) bool { return v.Compare(other) == Equal }

// Encode returns canonical CBOR: an array of [device-id, counter] pairs
// sorted by device id. The map representation of the public Vector type is
// never encoded directly because the necto/1 canonical codec only allows
// unsigned integer map keys.
func (v Vector) Encode() ([]byte, error) {
	keys := make([]string, 0, len(v))
	for k := range v {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	pairs := make([]any, 0, len(keys))
	for _, k := range keys {
		if k == "" || v[k] == 0 {
			return nil, fmt.Errorf("foldersync: invalid vector entry %q=%d", k, v[k])
		}
		pairs = append(pairs, []any{k, v[k]})
	}
	return codec.Encode(pairs)
}

// DecodeVector parses a canonical vector produced by Encode.
func DecodeVector(data []byte) (Vector, error) {
	out := Vector{}
	if len(data) == 0 || len(data) > 4096 {
		return nil, fmt.Errorf("foldersync: vector length %d out of range", len(data))
	}
	v, err := codec.Decode(data)
	if err != nil {
		return nil, fmt.Errorf("foldersync: vector: %w", err)
	}
	arr, err := codec.AsArray(v)
	if err != nil {
		return nil, fmt.Errorf("foldersync: vector: %w", err)
	}
	var prev string
	for i, raw := range arr {
		pair, err := codec.AsArray(raw)
		if err != nil || len(pair) != 2 {
			return nil, fmt.Errorf("foldersync: vector entry %d is not a pair", i)
		}
		device, err := codec.AsText(pair[0])
		if err != nil {
			return nil, fmt.Errorf("foldersync: vector entry %d device: %w", i, err)
		}
		n, err := codec.AsUint(pair[1])
		if err != nil || n == 0 {
			return nil, fmt.Errorf("foldersync: vector entry %d counter", i)
		}
		if i > 0 && device <= prev {
			return nil, errors.New("foldersync: vector devices are not sorted and unique")
		}
		if len(device) == 0 || len(device) > 128 {
			return nil, fmt.Errorf("foldersync: vector entry %d device length", i)
		}
		out[device] = n
		prev = device
	}
	return out, nil
}

// VectorsEqual reports whether two canonical vector encodings are identical.
func VectorsEqual(a, b []byte) bool { return bytes.Equal(a, b) }

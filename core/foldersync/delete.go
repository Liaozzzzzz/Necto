package foldersync

import (
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/manifest"
)

// Delete is the MsgFolderDelete body: a causal tombstone for one relative
// path. BaseHash is the content hash the sender believed was shared before
// deleting; if the receiver still has a different local edit it turns the
// deletion into a conflict copy instead of destroying that edit.
type Delete struct {
	FolderID []byte
	RelPath  string
	BaseHash []byte
	Vector   []byte
}

// Validate checks field lengths and path safety.
func (d Delete) Validate() error {
	if len(d.FolderID) != FolderIDSize {
		return fmt.Errorf("foldersync: delete folder_id is %d bytes", len(d.FolderID))
	}
	if err := manifest.ValidateRelPath(d.RelPath); err != nil {
		return err
	}
	if len(d.BaseHash) != 32 {
		return fmt.Errorf("foldersync: delete base_hash is %d bytes, want 32", len(d.BaseHash))
	}
	if len(d.Vector) == 0 || len(d.Vector) > 4096 {
		return fmt.Errorf("foldersync: delete vector length %d out of range", len(d.Vector))
	}
	return nil
}

// Encode returns canonical CBOR for the delete body.
func (d Delete) Encode() ([]byte, error) {
	if err := d.Validate(); err != nil {
		return nil, err
	}
	return codec.Encode(map[uint8]any{
		1: d.FolderID, 2: d.RelPath, 3: d.BaseHash, 4: d.Vector,
	})
}

// DecodeDelete parses a canonical MsgFolderDelete body.
func DecodeDelete(data []byte) (Delete, error) {
	var d Delete
	v, err := codec.Decode(data)
	if err != nil {
		return d, err
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return d, err
	}
	if d.FolderID, err = codec.GetBytes(m, 1); err != nil {
		return d, err
	}
	if d.RelPath, err = codec.GetText(m, 2); err != nil {
		return d, err
	}
	if d.BaseHash, err = codec.GetBytes(m, 3); err != nil {
		return d, err
	}
	if d.Vector, err = codec.GetBytes(m, 4); err != nil {
		return d, err
	}
	if err := d.Validate(); err != nil {
		return Delete{}, err
	}
	return d, nil
}

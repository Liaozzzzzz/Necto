package keygrant

import (
	"fmt"
	"io"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
)

// Recipient is one current group member that should receive a new epoch key.
type Recipient struct {
	DeviceID []byte
	XPub     []byte
}

// NewGroupKey reads a fresh 32-byte group_key[epoch] from r. The caller should
// wipe its returned slice after persisting it and finishing grants.
func NewGroupKey(r io.Reader) ([]byte, error) {
	if r == nil {
		return nil, fmt.Errorf("%w: nil random reader", ErrBadGrant)
	}
	key := make([]byte, crypto.KeySize)
	if _, err := io.ReadFull(r, key); err != nil {
		return nil, fmt.Errorf("%w: read group key: %v", ErrBadGrant, err)
	}
	return key, nil
}

// SealForRecipients builds one KeyGrant per recipient for the same epoch key.
// It is the key-distribution helper used for the initial grant and for
// rotation: pass only members that remain after a removal. Nonces and
// ephemeral keys are drawn from r in recipient order.
func SealForRecipients(r io.Reader, groupID []byte, epoch uint32, key []byte, recipients []Recipient, issuedAtMs int64) ([]Grant, error) {
	if r == nil {
		return nil, fmt.Errorf("%w: nil random reader", ErrBadGrant)
	}
	if len(key) != crypto.KeySize {
		return nil, fmt.Errorf("%w: group key is %d bytes, want %d", ErrBadGrant, len(key), crypto.KeySize)
	}
	if len(groupID) != ids.GroupIDSize {
		return nil, fmt.Errorf("%w: group_id is %d bytes", ErrBadGrant, len(groupID))
	}
	entries := []KeyEntry{{Epoch: epoch, Key: key}}
	out := make([]Grant, 0, len(recipients))
	seen := make(map[string]bool, len(recipients))
	for i, recipient := range recipients {
		if len(recipient.DeviceID) != ids.DeviceIDSize || len(recipient.XPub) != 32 {
			return nil, fmt.Errorf("%w: recipient %d has bad id/x_pub lengths", ErrBadGrant, i)
		}
		if seen[string(recipient.DeviceID)] {
			return nil, fmt.Errorf("%w: duplicate recipient %x", ErrBadGrant, recipient.DeviceID)
		}
		seen[string(recipient.DeviceID)] = true
		g, err := Seal(r, groupID, recipient.DeviceID, recipient.XPub, epoch, entries, issuedAtMs)
		if err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, nil
}

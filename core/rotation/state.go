package rotation

import (
	"crypto/subtle"
	"errors"
	"fmt"
	"sort"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keygrant"
)

var (
	// ErrUnknownEpoch means no key for the requested epoch is installed.
	ErrUnknownEpoch = errors.New("rotation: unknown epoch")
	// ErrEpochTooOld means the epoch is below the current retention window
	// (current-1); content using it must be rejected.
	ErrEpochTooOld = errors.New("rotation: epoch is below min_accepted_epoch")
	// ErrKeyConflict means a grant proposes a different key for an epoch that
	// is already installed locally.
	ErrKeyConflict = errors.New("rotation: conflicting key for an existing epoch")
	// ErrGrantForOtherGroup means a KeyGrant names a different group.
	ErrGrantForOtherGroup = errors.New("rotation: KeyGrant names a different group")
	// ErrGrantForOtherDevice means a KeyGrant was addressed to another device.
	ErrGrantForOtherDevice = errors.New("rotation: KeyGrant was addressed to another device")
)

// EpochState is the in-memory keyring for one locally known group. It enforces
// the accepted-epoch window and refuses to replace an epoch key with a
// different value. Persistence is the caller's job (for example via
// core/keystore): callers save the accepted entries or replace their persisted
// keyring from the state's Epochs/KeyForEpoch.
//
// EpochState is intentionally transport-independent. Feed it accepted KeyGrants
// with AcceptGrant, or the initiator's own Plan with InstallPlan.
type EpochState struct {
	groupID           []byte
	deviceID         []byte
	currentEpoch     uint32
	minAcceptedEpoch uint32
	keys             map[uint32][]byte
}

// NewEpochState builds a keyring from currentEpoch and its key entries. The
// current epoch must be present. The accepted window starts at current-1
// (or 0 when current is 0).
func NewEpochState(groupID, deviceID []byte, currentEpoch uint32, entries []keygrant.KeyEntry) (*EpochState, error) {
	if len(groupID) != ids.GroupIDSize {
		return nil, fmt.Errorf("%w: group_id is %d bytes, want %d", ErrBadRotation, len(groupID), ids.GroupIDSize)
	}
	if len(deviceID) != ids.DeviceIDSize {
		return nil, fmt.Errorf("%w: device_id is %d bytes, want %d", ErrBadRotation, len(deviceID), ids.DeviceIDSize)
	}
	if len(entries) == 0 {
		return nil, fmt.Errorf("%w: no epoch keys", ErrBadRotation)
	}
	s := &EpochState{
		groupID:   append([]byte(nil), groupID...),
		deviceID: append([]byte(nil), deviceID...),
		keys:     make(map[uint32][]byte, len(entries)),
	}
	for _, e := range entries {
		if len(e.Key) != crypto.KeySize {
			return nil, fmt.Errorf("%w: epoch %d key is %d bytes", ErrBadRotation, e.Epoch, len(e.Key))
		}
		if _, exists := s.keys[e.Epoch]; exists {
			return nil, fmt.Errorf("%w: duplicate epoch %d", ErrBadRotation, e.Epoch)
		}
		s.keys[e.Epoch] = append([]byte(nil), e.Key...)
	}
	if _, ok := s.keys[currentEpoch]; !ok {
		return nil, fmt.Errorf("%w: current epoch %d has no key", ErrBadRotation, currentEpoch)
	}
	s.currentEpoch = currentEpoch
	if currentEpoch > 0 {
		s.minAcceptedEpoch = currentEpoch - 1
	}
	return s, nil
}

// CurrentEpoch returns the highest installed epoch.
func (s *EpochState) CurrentEpoch() uint32 { return s.currentEpoch }

// MinAcceptedEpoch returns the lower bound for content we will try to decrypt.
func (s *EpochState) MinAcceptedEpoch() uint32 { return s.minAcceptedEpoch }

// Epochs returns the installed epochs in ascending order.
func (s *EpochState) Epochs() []uint32 {
	out := make([]uint32, 0, len(s.keys))
	for e := range s.keys {
		out = append(out, e)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// KeyForEpoch returns a copy of the key when the epoch is inside the accepted
// window and known locally. Call Wipe on the returned slice when done.
func (s *EpochState) KeyForEpoch(epoch uint32) ([]byte, error) {
	if epoch < s.minAcceptedEpoch {
		return nil, fmt.Errorf("%w: epoch %d < %d", ErrEpochTooOld, epoch, s.minAcceptedEpoch)
	}
	key, ok := s.keys[epoch]
	if !ok {
		return nil, fmt.Errorf("%w: %d", ErrUnknownEpoch, epoch)
	}
	return append([]byte(nil), key...), nil
}

// InstallPlan applies the initiator's own rotation plan. It accepts only the
// immediate next epoch (plan.Epoch == current+1) and the plan's group. Recipient
// Grants are not consulted here; they are queued by the caller.
func (s *EpochState) InstallPlan(p *Plan) error {
	if p == nil {
		return fmt.Errorf("%w: nil rotation plan", ErrBadRotation)
	}
	if len(p.Key) != crypto.KeySize {
		return fmt.Errorf("%w: plan key is %d bytes", ErrBadRotation, len(p.Key))
	}
	if !bytesEqual(p.Rotate.GroupID, s.groupID) {
		return fmt.Errorf("%w: plan names another group", ErrBadRotation)
	}
	if err := p.Rotate.Validate(); err != nil {
		return err
	}
	if p.Rotate.Epoch != p.Epoch {
		return fmt.Errorf("%w: plan epoch %d does not match Rotate.epoch %d", ErrBadRotation, p.Epoch, p.Rotate.Epoch)
	}
	if p.Revoke != nil {
		if err := p.Revoke.Validate(); err != nil {
			return err
		}
		if p.Revoke.Epoch != p.Epoch || p.Revoke.PreviousEpoch != p.Rotate.PreviousEpoch {
			return fmt.Errorf("%w: Revoke epoch does not match the plan", ErrBadRotation)
		}
	}
	if p.Rotate.PreviousEpoch != s.currentEpoch || p.Epoch != s.currentEpoch+1 {
		return fmt.Errorf("%w: plan epoch %d does not follow current epoch %d", ErrBadRotation, p.Epoch, s.currentEpoch)
	}
	if err := s.addKey(p.Epoch, p.Key); err != nil {
		return err
	}
	s.advanceEpoch(p.Epoch)
	return nil
}

// AcceptGrant validates a KeyGrant for this device/group, decrypts its key
// material with xPrivate, installs the keys without changing a conflicting
// existing epoch, and returns the KeyAck to send back.
func (s *EpochState) AcceptGrant(g keygrant.Grant, xPrivate []byte) (keygrant.KeyAck, error) {
	var zero keygrant.KeyAck
	if err := g.Validate(); err != nil {
		return zero, err
	}
	if !bytesEqual(g.GroupID, s.groupID) {
		return zero, ErrGrantForOtherGroup
	}
	if !bytesEqual(g.GrantTo, s.deviceID) {
		return zero, ErrGrantForOtherDevice
	}
	entries, err := g.Open(xPrivate)
	if err != nil {
		return zero, err
	}
	// Compute the ack before mutating state, and validate every entry before
	// committing any of them.
	ack, err := g.Ack()
	if err != nil {
		return zero, err
	}
	seen := make(map[uint32]bool, len(entries))
	for i, e := range entries {
		if len(e.Key) != crypto.KeySize {
			return zero, fmt.Errorf("%w: entry %d key is %d bytes", ErrBadRotation, i, len(e.Key))
		}
		if seen[e.Epoch] {
			return zero, fmt.Errorf("%w: duplicate epoch %d", ErrBadRotation, e.Epoch)
		}
		seen[e.Epoch] = true
		if old, ok := s.keys[e.Epoch]; ok && !bytesEqual(old, e.Key) {
			return zero, fmt.Errorf("%w: epoch %d", ErrKeyConflict, e.Epoch)
		}
	}
	for _, e := range entries {
		if _, ok := s.keys[e.Epoch]; !ok {
			s.keys[e.Epoch] = append([]byte(nil), e.Key...)
		}
	}
	if g.Epoch > s.currentEpoch {
		s.advanceEpoch(g.Epoch)
	}
	return ack, nil
}

func (s *EpochState) addKey(epoch uint32, key []byte) error {
	if old, ok := s.keys[epoch]; ok {
		if !bytesEqual(old, key) {
			return fmt.Errorf("%w: epoch %d", ErrKeyConflict, epoch)
		}
		return nil
	}
	s.keys[epoch] = append([]byte(nil), key...)
	return nil
}

func (s *EpochState) advanceEpoch(epoch uint32) {
	if epoch > s.currentEpoch {
		s.currentEpoch = epoch
		if epoch > 0 {
			s.minAcceptedEpoch = epoch - 1
		} else {
			s.minAcceptedEpoch = 0
		}
	}
}

// Wipe zeroes all in-memory epoch keys.
func (s *EpochState) Wipe() {
	if s == nil {
		return
	}
	for _, key := range s.keys {
		crypto.Wipe(key)
	}
}

func bytesEqual(a, b []byte) bool {
	return len(a) == len(b) && subtle.ConstantTimeCompare(a, b) == 1
}

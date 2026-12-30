package rotation

import (
	"fmt"
	"io"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keygrant"
)

// PlanRequest describes one immediate rotation.
type PlanRequest struct {
	GroupID        []byte
	PreviousEpoch uint32
	// Recipients are the members that remain after this rotation, excluding
	// the initiator. The initiator already has Plan.Key and must not receive a
	// KeyGrant for it.
	Recipients []keygrant.Recipient
	Reason     Reason
	IssuedAtMs int64
	// RevokedDeviceID is set only for a removal. It must not also appear in
	// Recipients.
	RevokedDeviceID []byte
}

// Plan is the initiator's complete proposal for epoch PreviousEpoch+1: the
// new group key, one KeyGrant per remaining other member, and the
// KeyRotate/Revoke announcement. The key is secret; call Wipe after persisting
// it (and after all grants have been queued).
type Plan struct {
	Epoch      uint32
	Key        []byte
	Grants     []keygrant.Grant
	Rotate     Rotate
	Revoke     *Revoke
	IssuedAtMs int64
}

// PlanRotation creates a new epoch key and its per-recipient grants. It does
// not mutate any membership table or persist anything: the caller applies the
// revocation, saves Key, queues Grants, and announces Rotate/Revoke.
func PlanRotation(r io.Reader, req PlanRequest) (*Plan, error) {
	if r == nil {
		return nil, fmt.Errorf("%w: nil random reader", ErrBadRotation)
	}
	if len(req.GroupID) != ids.GroupIDSize {
		return nil, fmt.Errorf("%w: group_id is %d bytes, want %d", ErrBadRotation, len(req.GroupID), ids.GroupIDSize)
	}
	if req.PreviousEpoch == ^uint32(0) {
		return nil, fmt.Errorf("%w: epoch overflow", ErrBadRotation)
	}
	if len(req.RevokedDeviceID) != 0 && len(req.RevokedDeviceID) != ids.DeviceIDSize {
		return nil, fmt.Errorf("%w: revoked device_id is %d bytes, want %d", ErrBadRotation, len(req.RevokedDeviceID), ids.DeviceIDSize)
	}
	for i, recipient := range req.Recipients {
		if len(req.RevokedDeviceID) != 0 && string(recipient.DeviceID) == string(req.RevokedDeviceID) {
			return nil, fmt.Errorf("%w: revoked device is still in recipients[%d]", ErrBadRotation, i)
		}
	}
	newEpoch := req.PreviousEpoch + 1
	reason := req.Reason
	if len(req.RevokedDeviceID) != 0 && reason == ReasonUnspecified {
		reason = ReasonDeviceRemoved
	}
	rotate := Rotate{
		GroupID:        append([]byte(nil), req.GroupID...),
		Epoch:         newEpoch,
		PreviousEpoch: req.PreviousEpoch,
		IssuedAtMs:    req.IssuedAtMs,
		Reason:        reason,
	}
	if err := rotate.Validate(); err != nil {
		return nil, err
	}
	var revoke *Revoke
	if len(req.RevokedDeviceID) != 0 {
		revoke = &Revoke{
			GroupID:        append([]byte(nil), req.GroupID...),
			DeviceID:      append([]byte(nil), req.RevokedDeviceID...),
			Epoch:         newEpoch,
			PreviousEpoch: req.PreviousEpoch,
			IssuedAtMs:    req.IssuedAtMs,
			Reason:        reason,
		}
		if err := revoke.Validate(); err != nil {
			return nil, err
		}
	}
	key, err := keygrant.NewGroupKey(r)
	if err != nil {
		return nil, err
	}
	grants, err := keygrant.SealForRecipients(r, req.GroupID, newEpoch, key, req.Recipients, req.IssuedAtMs)
	if err != nil {
		crypto.Wipe(key)
		return nil, fmt.Errorf("%w: %v", ErrBadRotation, err)
	}
	return &Plan{
		Epoch:      newEpoch,
		Key:        key,
		Grants:     grants,
		Rotate:     rotate,
		Revoke:     revoke,
		IssuedAtMs: req.IssuedAtMs,
	}, nil
}

// Wipe zeroes the plan's new epoch key.
func (p *Plan) Wipe() {
	if p == nil {
		return
	}
	crypto.Wipe(p.Key)
}

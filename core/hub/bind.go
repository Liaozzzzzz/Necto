package hub

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strconv"

	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/store"
)

// ErrGroupNotEmpty means an administrator bind token was presented to a
// server that already has members. Local groups are never merged implicitly.
var ErrGroupNotEmpty = errors.New("hub: server already has a device group")

// LocalGroupMember is one public member record exported by a client-created
// server-independent group. It intentionally contains no group key material.
type LocalGroupMember struct {
	DeviceID     []byte
	Name         string
	Platform     uint8
	IDPub        []byte
	XPub         []byte
	Capabilities uint64
	JoinedAtMs   int64
}

// AdoptLocalGroup imports a server-independent group's public membership and
// identity metadata into an empty hub. The hub still never holds group keys or
// plaintext content. If the server already has any member (including revoked
// history), it refuses the import so a caller cannot silently replace a group.
func (r *Runtime) AdoptLocalGroup(ctx context.Context, groupID []byte, epoch uint32, members []LocalGroupMember) error {
	if len(groupID) != ids.GroupIDSize {
		return fmt.Errorf("%w: group_id is %d bytes", ErrInvalidRuntime, len(groupID))
	}
	if epoch == 0 {
		return fmt.Errorf("%w: local group epoch must be positive", ErrInvalidRuntime)
	}
	if len(members) == 0 {
		return fmt.Errorf("%w: local group has no members", ErrInvalidRuntime)
	}
	seen := make(map[string]struct{}, len(members))
	for i, member := range members {
		if len(member.DeviceID) != ids.DeviceIDSize || len(member.IDPub) != 32 || len(member.XPub) != 32 {
			return fmt.Errorf("%w: member %d has invalid key lengths", ErrInvalidRuntime, i)
		}
		derived, err := ids.DeviceID(member.IDPub)
		if err != nil || !bytes.Equal(derived, member.DeviceID) {
			return fmt.Errorf("%w: member %d device_id does not derive from id_pub", ErrInvalidRuntime, i)
		}
		if _, ok := seen[string(member.DeviceID)]; ok {
			return fmt.Errorf("%w: duplicate member %x", ErrInvalidRuntime, member.DeviceID)
		}
		seen[string(member.DeviceID)] = struct{}{}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	existing, err := r.Store.ListMembers(ctx, true)
	if err != nil {
		return fmt.Errorf("hub: check existing members: %w", err)
	}
	if len(existing) != 0 {
		return ErrGroupNotEmpty
	}
	created := make([]store.Member, 0, len(members))
	rollback := func() {
		for _, member := range created {
			_ = r.Store.DeleteMember(context.Background(), member.DeviceID)
		}
	}
	for _, member := range members {
		row := store.Member{
			DeviceID: append([]byte(nil), member.DeviceID...), GroupID: append([]byte(nil), groupID...),
			Name: member.Name, Platform: member.Platform,
			IDPub: append([]byte(nil), member.IDPub...), XPub: append([]byte(nil), member.XPub...),
			Capabilities: member.Capabilities, JoinedAtMs: member.JoinedAtMs,
		}
		if row.JoinedAtMs <= 0 {
			row.JoinedAtMs = 1
		}
		if err := r.Store.CreateMember(ctx, row); err != nil {
			rollback()
			return fmt.Errorf("hub: import member %x: %w", member.DeviceID, err)
		}
		created = append(created, row)
	}
	if err := r.Store.SetKV(ctx, kvGroupID, fmt.Sprintf("%x", groupID)); err != nil {
		rollback()
		return fmt.Errorf("hub: persist adopted group id: %w", err)
	}
	if err := r.Store.SetKV(ctx, kvEpochCurrent, strconv.FormatUint(uint64(epoch), 10)); err != nil {
		rollback()
		return fmt.Errorf("hub: persist adopted epoch: %w", err)
	}
	if err := r.Store.SetKV(ctx, kvEpochMin, strconv.FormatUint(uint64(epoch), 10)); err != nil {
		rollback()
		return fmt.Errorf("hub: persist adopted min epoch: %w", err)
	}
	r.groupID = append([]byte(nil), groupID...)
	r.epoch = epoch
	r.minEpoch = epoch
	return nil
}

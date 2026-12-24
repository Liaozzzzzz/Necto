// Package hub owns the NAS-side runtime state that sits above hub.db:
// the server identity, the single v1 group id and its current epoch metadata.
// It deliberately does not create or hold group_key; the NAS is a relay and
// store-and-forward hub, not a content-layer member.
package hub

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync"

	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/store"
)

const (
	kvGroupID       = "group.id"
	kvEpochCurrent = "epoch.current"
	kvEpochMin     = "epoch.min_accepted"
	initialEpoch   = uint32(1)
)

var (
	// ErrInvalidRuntime means required hub dependencies or stored metadata are
	// malformed.
	ErrInvalidRuntime = errors.New("hub: invalid runtime state")
	// ErrEpochConflict means a peer announced an epoch that does not follow the
	// hub's current epoch.
	ErrEpochConflict = errors.New("hub: epoch does not follow the current epoch")
	// ErrPeerRevoked is returned by PeerLookup for a member that exists but is
	// no longer trusted. Transports must reject this handshake (unlike an
	// unknown peer, which may be allowed to enter the pairing flow).
	ErrPeerRevoked = errors.New("hub: peer is revoked")
)

// Options configures Open. Store and KeyStore must already be open and are
// owned by the caller; Runtime.Close only wipes/closes the key material.
type Options struct {
	Store    *store.Store
	KeyStore *keystore.Store
	// Rand defaults to crypto/rand.Reader. Tests may provide a deterministic
	// reader for first-boot identity and group-id generation.
	Rand io.Reader
}

// Runtime is the persistent NAS identity + group metadata used by transports.
type Runtime struct {
	Store    *store.Store
	KeyStore *keystore.Store

	identity *identity.Identity
	groupID   []byte
	mu       sync.RWMutex
	epoch    uint32
	minEpoch uint32
}

// Open loads or creates the NAS identity and the single-group metadata.
//
// On a fresh database it generates the server identity once, generates a
// random group id and starts at epoch 1. If hub.db already has members (for
// example after restoring a backup or upgrading a pre-runtime database), the
// member group id is adopted and must be consistent across every member row.
// Repeated opens never overwrite an existing identity or group id.
func Open(ctx context.Context, opts Options) (*Runtime, error) {
	if opts.Store == nil || opts.KeyStore == nil {
		return nil, fmt.Errorf("%w: store and keystore are required", ErrInvalidRuntime)
	}
	r := opts.Rand
	if r == nil {
		r = rand.Reader
	}
	id, _, err := opts.KeyStore.LoadOrCreateIdentity(ctx, r)
	if err != nil {
		return nil, fmt.Errorf("hub: load NAS identity: %w", err)
	}
	cleanupIdentity := true
	defer func() {
		if cleanupIdentity {
			id.Wipe()
		}
	}()

	members, err := opts.Store.ListMembers(ctx, true)
	if err != nil {
		return nil, fmt.Errorf("hub: list members for group bootstrap: %w", err)
	}
	groupID, err := loadOrCreateGroupID(ctx, opts.Store, members, r)
	if err != nil {
		return nil, err
	}
	epoch, err := loadOrInitUint32KV(ctx, opts.Store, kvEpochCurrent, initialEpoch)
	if err != nil {
		return nil, fmt.Errorf("hub: load current epoch: %w", err)
	}
	minEpoch, err := loadOrInitUint32KV(ctx, opts.Store, kvEpochMin, initialEpoch)
	if err != nil {
		return nil, fmt.Errorf("hub: load min accepted epoch: %w", err)
	}
	if minEpoch > epoch {
		return nil, fmt.Errorf("%w: min accepted epoch %d is newer than current epoch %d",
			ErrInvalidRuntime, minEpoch, epoch)
	}
	cleanupIdentity = false
	return &Runtime{
		Store: opts.Store, KeyStore: opts.KeyStore,
		identity: id, groupID: groupID, epoch: epoch, minEpoch: minEpoch,
	}, nil
}

func loadOrCreateGroupID(ctx context.Context, st *store.Store, members []store.Member, r io.Reader) ([]byte, error) {
	value, found, err := st.GetKV(ctx, kvGroupID)
	if err != nil {
		return nil, fmt.Errorf("hub: read group id: %w", err)
	}
	var stored []byte
	if found {
		decoded, err := hex.DecodeString(strings.TrimSpace(value))
		if err != nil || len(decoded) != ids.GroupIDSize {
			return nil, fmt.Errorf("%w: stored group.id is malformed", ErrInvalidRuntime)
		}
		stored = decoded
	}

	var memberGroup []byte
	for _, m := range members {
		if len(m.GroupID) != ids.GroupIDSize {
			return nil, fmt.Errorf("%w: member %x has malformed group_id", ErrInvalidRuntime, m.DeviceID)
		}
		if memberGroup == nil {
			memberGroup = append([]byte(nil), m.GroupID...)
		} else if !bytes.Equal(memberGroup, m.GroupID) {
			return nil, fmt.Errorf("%w: members reference multiple groups", ErrInvalidRuntime)
		}
	}
	if found {
		if memberGroup != nil && !bytes.Equal(stored, memberGroup) {
			return nil, fmt.Errorf("%w: stored group.id does not match member rows", ErrInvalidRuntime)
		}
		return stored, nil
	}
	if memberGroup != nil {
		if err := st.SetKV(ctx, kvGroupID, hex.EncodeToString(memberGroup)); err != nil {
			return nil, fmt.Errorf("hub: persist adopted group id: %w", err)
		}
		return memberGroup, nil
	}
	groupID := make([]byte, ids.GroupIDSize)
	if _, err := io.ReadFull(r, groupID); err != nil {
		return nil, fmt.Errorf("hub: generate group id: %w", err)
	}
	if err := st.SetKV(ctx, kvGroupID, hex.EncodeToString(groupID)); err != nil {
		return nil, fmt.Errorf("hub: persist group id: %w", err)
	}
	return groupID, nil
}

func loadOrInitUint32KV(ctx context.Context, st *store.Store, key string, fallback uint32) (uint32, error) {
	value, found, err := st.GetKV(ctx, key)
	if err != nil {
		return 0, err
	}
	if !found {
		if err := st.SetKV(ctx, key, strconv.FormatUint(uint64(fallback), 10)); err != nil {
			return 0, err
		}
		return fallback, nil
	}
	parsed, err := strconv.ParseUint(strings.TrimSpace(value), 10, 32)
	if err != nil {
		return 0, fmt.Errorf("invalid uint32 value %q", value)
	}
	return uint32(parsed), nil
}

// Identity returns the unlocked NAS identity. Transport handshakes use its
// Ed25519 key to authenticate the server; never log the private fields.
func (r *Runtime) Identity() *identity.Identity { return r.identity }

// DeviceID returns a copy of the NAS device id.
func (r *Runtime) DeviceID() []byte {
	return append([]byte(nil), r.identity.DeviceID...)
}

// GroupID returns a copy of the single v1 group id.
func (r *Runtime) GroupID() []byte { return append([]byte(nil), r.groupID...) }

// Epoch returns the current key epoch metadata. The NAS uses it in
// HelloAck/AuthOk but does not receive the corresponding group_key.
func (r *Runtime) Epoch() uint32 {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.epoch
}

// MinAcceptedEpoch returns the lower bound announced to transports.
func (r *Runtime) MinAcceptedEpoch() uint32 {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.minEpoch
}

// AdvanceEpoch applies a KeyRotate/Revoke epoch transition announced by an
// authenticated member. It is idempotent when the hub is already at next and
// refuses skips or stale transitions. The in-memory mirror and hub.db kv are
// updated under one lock.
func (r *Runtime) AdvanceEpoch(ctx context.Context, previous, next uint32) error {
	if previous == ^uint32(0) || next != previous+1 {
		return fmt.Errorf("%w: %d -> %d is not a single step", ErrEpochConflict, previous, next)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.epoch == next {
		return nil
	}
	if r.epoch != previous {
		return fmt.Errorf("%w: current %d, announced %d -> %d", ErrEpochConflict, r.epoch, previous, next)
	}
	if err := r.Store.SetKV(ctx, kvEpochCurrent, strconv.FormatUint(uint64(next), 10)); err != nil {
		return fmt.Errorf("hub: persist epoch: %w", err)
	}
	r.epoch = next
	if next > 0 && next-1 > r.minEpoch {
		r.minEpoch = next - 1
	}
	return nil
}

// PeerLookup adapts the hub member table to handshake.ServerConfig.PeerLookup.
// Unknown device ids map to handshake.ErrUnknownPeer so AllowPairing can admit
// first-time devices; revoked ids return ErrPeerRevoked for authenticated
// reconnects. Pairing candidates carrying Hello.id_pub use PairingPeerLookup.
func (r *Runtime) PeerLookup(ctx context.Context) handshake.PeerLookup {
	return func(deviceID []byte) (ed25519.PublicKey, error) {
		key, err := r.Store.LookupActiveMemberKey(ctx, deviceID)
		if errors.Is(err, store.ErrNotMember) {
			return nil, handshake.ErrUnknownPeer
		}
		if errors.Is(err, store.ErrMemberRevoked) {
			return nil, ErrPeerRevoked
		}
		if err != nil {
			return nil, err
		}
		if len(key) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("%w: member key is %d bytes", ErrInvalidRuntime, len(key))
		}
		return ed25519.PublicKey(append([]byte(nil), key...)), nil
	}
}

// PairingPeerLookup is used only for pairing-candidate Hellos (those carrying
// Hello.id_pub). It treats a revoked device like an unknown one so a fresh,
// invitation-authorized pairing can re-admit it. Normal authenticated
// reconnects still use PeerLookup and keep receiving ERR_REVOKED.
func (r *Runtime) PairingPeerLookup(ctx context.Context) handshake.PeerLookup {
	return func(deviceID []byte) (ed25519.PublicKey, error) {
		key, err := r.Store.LookupActiveMemberKey(ctx, deviceID)
		if errors.Is(err, store.ErrNotMember) || errors.Is(err, store.ErrMemberRevoked) {
			return nil, handshake.ErrUnknownPeer
		}
		if err != nil {
			return nil, err
		}
		if len(key) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("%w: member key is %d bytes", ErrInvalidRuntime, len(key))
		}
		return ed25519.PublicKey(append([]byte(nil), key...)), nil
	}
}

// Close wipes the in-memory identity and closes keys.db. hub.db remains owned
// by the caller and is closed separately.
func (r *Runtime) Close() error {
	if r == nil {
		return nil
	}
	if r.identity != nil {
		r.identity.Wipe()
	}
	if r.KeyStore != nil {
		return r.KeyStore.Close()
	}
	return nil
}

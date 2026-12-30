package rotation

import (
	"bytes"
	"errors"
	"reflect"
	"testing"

	"github.com/liaozzzzzz/necto/core/keygrant"
)

func findGrant(t *testing.T, grants []keygrant.Grant, deviceID []byte) keygrant.Grant {
	t.Helper()
	for _, g := range grants {
		if bytes.Equal(g.GrantTo, deviceID) {
			return g
		}
	}
	t.Fatalf("no grant for device %x", deviceID)
	return keygrant.Grant{}
}

func TestEpochStateAcceptGrantWindow(t *testing.T) {
	group := seq(1, 16)
	b := testIdentity(t, 0x10)
	c := testIdentity(t, 0x50)
	oldKey := seq(0x60, 32)
	olderKey := seq(0x40, 32)
	s, err := NewEpochState(group, c.DeviceID, 6, []keygrant.KeyEntry{
		{Epoch: 5, Key: olderKey}, {Epoch: 6, Key: oldKey},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Wipe()
	if s.CurrentEpoch() != 6 || s.MinAcceptedEpoch() != 5 ||
		!reflect.DeepEqual(s.Epochs(), []uint32{5, 6}) {
		t.Fatalf("initial state = current %d min %d epochs %v", s.CurrentEpoch(), s.MinAcceptedEpoch(), s.Epochs())
	}
	if key, err := s.KeyForEpoch(6); err != nil || !bytes.Equal(key, oldKey) {
		t.Fatalf("KeyForEpoch(6) = %x, %v", key, err)
	}
	if _, err := s.KeyForEpoch(4); !errors.Is(err, ErrEpochTooOld) {
		t.Fatalf("KeyForEpoch(4) error = %v", err)
	}
	if _, err := s.KeyForEpoch(7); !errors.Is(err, ErrUnknownEpoch) {
		t.Fatalf("KeyForEpoch(7) error = %v", err)
	}

	plan, err := PlanRotation(bytes.NewReader(seq(0xa0, 512)), PlanRequest{
		GroupID: group, PreviousEpoch: 6,
		Recipients: []keygrant.Recipient{
			{DeviceID: b.DeviceID, XPub: b.X25519Public},
			{DeviceID: c.DeviceID, XPub: c.X25519Public},
		},
		IssuedAtMs: 1000,
	})
	if err != nil {
		t.Fatal(err)
	}
	grantC := findGrant(t, plan.Grants, c.DeviceID)
	ack, err := s.AcceptGrant(grantC, c.X25519Private)
	if err != nil {
		t.Fatal(err)
	}
	wantAck, _ := grantC.Ack()
	if !reflect.DeepEqual(ack, wantAck) {
		t.Fatalf("AcceptGrant ack = %+v, want %+v", ack, wantAck)
	}
	if s.CurrentEpoch() != 7 || s.MinAcceptedEpoch() != 6 {
		t.Fatalf("after grant: current %d min %d", s.CurrentEpoch(), s.MinAcceptedEpoch())
	}
	if key, err := s.KeyForEpoch(7); err != nil || !bytes.Equal(key, plan.Key) {
		t.Fatalf("KeyForEpoch(7) = %x, %v", key, err)
	}
	if _, err := s.KeyForEpoch(5); !errors.Is(err, ErrEpochTooOld) {
		t.Fatalf("old epoch 5 still accepted: %v", err)
	}
	// Replaying the same grant is idempotent.
	if _, err := s.AcceptGrant(grantC, c.X25519Private); err != nil {
		t.Fatalf("duplicate grant = %v", err)
	}
	// A second plan advances one more epoch and enforces the new window.
	plan2, err := PlanRotation(bytes.NewReader(seq(0xe0, 512)), PlanRequest{
		GroupID: group, PreviousEpoch: 7,
		Recipients: []keygrant.Recipient{{DeviceID: c.DeviceID, XPub: c.X25519Public}},
		IssuedAtMs: 2000,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.AcceptGrant(findGrant(t, plan2.Grants, c.DeviceID), c.X25519Private); err != nil {
		t.Fatal(err)
	}
	if s.CurrentEpoch() != 8 || s.MinAcceptedEpoch() != 7 {
		t.Fatalf("after second grant: current %d min %d", s.CurrentEpoch(), s.MinAcceptedEpoch())
	}
	if _, err := s.KeyForEpoch(6); !errors.Is(err, ErrEpochTooOld) {
		t.Fatalf("epoch 6 accepted after advancing to 8: %v", err)
	}
	if key, _ := s.KeyForEpoch(7); !bytes.Equal(key, plan.Key) {
		t.Fatal("epoch 7 key changed")
	}
}

func TestEpochStateLateGrantDoesNotRollBack(t *testing.T) {
	group := seq(2, 16)
	c := testIdentity(t, 0x70)
	current, err := NewEpochState(group, c.DeviceID, 8, []keygrant.KeyEntry{{Epoch: 8, Key: seq(0x55, 32)}})
	if err != nil {
		t.Fatal(err)
	}
	defer current.Wipe()
	// A valid but late grant for an earlier epoch is decrypted and stored, yet
	// it must not change current or widen the accepted window.
	oldPlan, err := PlanRotation(bytes.NewReader(seq(0x10, 512)), PlanRequest{
		GroupID: group, PreviousEpoch: 4,
		Recipients: []keygrant.Recipient{{DeviceID: c.DeviceID, XPub: c.X25519Public}},
		IssuedAtMs: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := current.AcceptGrant(findGrant(t, oldPlan.Grants, c.DeviceID), c.X25519Private); err != nil {
		t.Fatal(err)
	}
	if current.CurrentEpoch() != 8 || current.MinAcceptedEpoch() != 7 {
		t.Fatalf("late grant changed state: current %d min %d", current.CurrentEpoch(), current.MinAcceptedEpoch())
	}
	if _, err := current.KeyForEpoch(5); !errors.Is(err, ErrEpochTooOld) {
		t.Fatalf("late epoch 5 became acceptable: %v", err)
	}
	if _, ok := current.keys[5]; !ok {
		t.Fatal("late grant key was not stored")
	}
}

func TestEpochStateRejectsWrongTargetAndConflicts(t *testing.T) {
	group := seq(3, 16)
	otherGroup := seq(4, 16)
	b := testIdentity(t, 0x10)
	c := testIdentity(t, 0x50)
	s, err := NewEpochState(group, c.DeviceID, 6, []keygrant.KeyEntry{{Epoch: 6, Key: seq(0x11, 32)}})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Wipe()
	req := PlanRequest{
		GroupID: group, PreviousEpoch: 6,
		Recipients: []keygrant.Recipient{
			{DeviceID: b.DeviceID, XPub: b.X25519Public},
			{DeviceID: c.DeviceID, XPub: c.X25519Public},
		},
		IssuedAtMs: 5,
	}
	plan, err := PlanRotation(bytes.NewReader(seq(0x20, 512)), req)
	if err != nil {
		t.Fatal(err)
	}
	grantC := findGrant(t, plan.Grants, c.DeviceID)
	if _, err := s.AcceptGrant(grantC, c.X25519Private); err != nil {
		t.Fatal(err)
	}
	// A different key for the same epoch is rejected and leaves the old key.
	otherPlan, err := PlanRotation(bytes.NewReader(seq(0x90, 512)), req)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.AcceptGrant(findGrant(t, otherPlan.Grants, c.DeviceID), c.X25519Private); !errors.Is(err, ErrKeyConflict) {
		t.Fatalf("conflicting epoch key error = %v", err)
	}
	if key, _ := s.KeyForEpoch(7); !bytes.Equal(key, plan.Key) {
		t.Fatal("conflicting grant replaced the installed key")
	}
	// A grant addressed to B cannot be applied for C.
	grantB := findGrant(t, plan.Grants, b.DeviceID)
	if _, err := s.AcceptGrant(grantB, c.X25519Private); !errors.Is(err, ErrGrantForOtherDevice) {
		t.Fatalf("grant to another device error = %v", err)
	}
	// A grant for a different group is rejected before decryption.
	req.GroupID = otherGroup
	otherGroupPlan, err := PlanRotation(bytes.NewReader(seq(0x30, 512)), req)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.AcceptGrant(findGrant(t, otherGroupPlan.Grants, c.DeviceID), c.X25519Private); !errors.Is(err, ErrGrantForOtherGroup) {
		t.Fatalf("grant for another group error = %v", err)
	}
	// A tampered grant ciphertext is never installed.
	bad := grantC
	bad.CT = append([]byte(nil), grantC.CT...)
	bad.CT[0] ^= 1
	if _, err := s.AcceptGrant(bad, c.X25519Private); err == nil {
		t.Fatal("tampered grant accepted")
	}
	if s.CurrentEpoch() != 7 {
		t.Fatalf("current epoch after rejected grants = %d", s.CurrentEpoch())
	}
}

func TestEpochStateInstallPlanAndValidation(t *testing.T) {
	group := seq(5, 16)
	a := testIdentity(t, 0x10)
	b := testIdentity(t, 0x50)
	s, err := NewEpochState(group, a.DeviceID, 2, []keygrant.KeyEntry{{Epoch: 2, Key: seq(0x21, 32)}})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Wipe()
	plan, err := PlanRotation(bytes.NewReader(seq(0x40, 512)), PlanRequest{
		GroupID: group, PreviousEpoch: 2,
		Recipients: []keygrant.Recipient{{DeviceID: b.DeviceID, XPub: b.X25519Public}},
		IssuedAtMs: 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.InstallPlan(plan); err != nil {
		t.Fatal(err)
	}
	if s.CurrentEpoch() != 3 || s.MinAcceptedEpoch() != 2 {
		t.Fatalf("state after InstallPlan = current %d min %d", s.CurrentEpoch(), s.MinAcceptedEpoch())
	}
	if key, _ := s.KeyForEpoch(3); !bytes.Equal(key, plan.Key) {
		t.Fatal("installed plan key not available")
	}
	// A stale plan that no longer follows the current epoch is rejected.
	if err := s.InstallPlan(plan); err == nil {
		t.Fatal("same (stale) plan was installed twice")
	}
	// Basic malformed constructors.
	if _, err := NewEpochState(group[:15], a.DeviceID, 2, []keygrant.KeyEntry{{Epoch: 2, Key: seq(1, 32)}}); !errors.Is(err, ErrBadRotation) {
		t.Errorf("short group error = %v", err)
	}
	if _, err := NewEpochState(group, a.DeviceID[:15], 2, []keygrant.KeyEntry{{Epoch: 2, Key: seq(1, 32)}}); !errors.Is(err, ErrBadRotation) {
		t.Errorf("short device id error = %v", err)
	}
	if _, err := NewEpochState(group, a.DeviceID, 3, []keygrant.KeyEntry{{Epoch: 2, Key: seq(1, 32)}}); !errors.Is(err, ErrBadRotation) {
		t.Errorf("missing current epoch error = %v", err)
	}
	if _, err := NewEpochState(group, a.DeviceID, 2, []keygrant.KeyEntry{{Epoch: 2, Key: seq(1, 31)}}); !errors.Is(err, ErrBadRotation) {
		t.Errorf("short key error = %v", err)
	}
	if _, err := NewEpochState(group, a.DeviceID, 2, []keygrant.KeyEntry{{Epoch: 2, Key: seq(1, 32)}, {Epoch: 2, Key: seq(2, 32)}}); !errors.Is(err, ErrBadRotation) {
		t.Errorf("duplicate epoch error = %v", err)
	}
	// Wipe clears all keys in place.
	key, _ := s.KeyForEpoch(3)
	s.Wipe()
	for _, k := range s.keys {
		if !bytes.Equal(k, make([]byte, 32)) {
			t.Fatal("Wipe left a key non-zero")
		}
	}
	if bytes.Equal(key, make([]byte, 32)) {
		t.Fatal("KeyForEpoch returned an alias")
	}
}

package rotation

import (
	"bytes"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keygrant"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func testIdentity(t *testing.T, start byte) *identity.Identity {
	t.Helper()
	id, err := identity.Generate(bytes.NewReader(seq(start, 64)))
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func TestRotateAndRevokeCodecs(t *testing.T) {
	group := seq(1, 16)
	rot := Rotate{GroupID: group, Epoch: 8, PreviousEpoch: 7, IssuedAtMs: 1234, Reason: ReasonScheduled}
	b, err := rot.Encode()
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeRotate(b)
	if err != nil || got.Epoch != 8 || got.PreviousEpoch != 7 || got.Reason != ReasonScheduled ||
		got.IssuedAtMs != 1234 || !bytes.Equal(got.GroupID, group) {
		t.Fatalf("Rotate round trip = %+v, %v", got, err)
	}
	// Unknown reasons are preserved, not fatal (forward compatibility).
	rot.Reason = 0xee
	b, _ = rot.Encode()
	got, err = DecodeRotate(b)
	if err != nil || got.Reason != 0xee {
		t.Fatalf("unknown reason round trip = %+v, %v", got, err)
	}
	positive := Rotate{GroupID: group, Epoch: 1, PreviousEpoch: 0, IssuedAtMs: 1}
	if err := positive.Validate(); err != nil {
		t.Fatalf("zero-previous epoch rotation rejected: %v", err)
	}
	bad := []Rotate{
		{},
		{GroupID: group[:15], Epoch: 1, PreviousEpoch: 0, IssuedAtMs: 1},
		{GroupID: group, Epoch: 3, PreviousEpoch: 1, IssuedAtMs: 1},
		{GroupID: group, Epoch: 0, PreviousEpoch: ^uint32(0), IssuedAtMs: 1},
	}
	for i, r := range bad {
		if err := r.Validate(); !errors.Is(err, ErrBadRotation) {
			t.Errorf("bad Rotate %d error = %v", i, err)
		}
	}

	rev := Revoke{
		GroupID: group, DeviceID: seq(0x30, 16), Epoch: 9, PreviousEpoch: 8,
		IssuedAtMs: 2000, Reason: ReasonSuspectedLeak,
	}
	rb, err := rev.Encode()
	if err != nil {
		t.Fatal(err)
	}
	gotRev, err := DecodeRevoke(rb)
	if err != nil || gotRev.Epoch != 9 || gotRev.PreviousEpoch != 8 ||
		gotRev.Reason != ReasonSuspectedLeak || !bytes.Equal(gotRev.DeviceID, rev.DeviceID) {
		t.Fatalf("Revoke round trip = %+v, %v", gotRev, err)
	}
	rev.DeviceID = make([]byte, 15)
	if err := rev.Validate(); !errors.Is(err, ErrBadRotation) {
		t.Errorf("short revoked device_id error = %v", err)
	}
	if _, err := DecodeRotate([]byte{0xff}); !errors.Is(err, ErrBadRotation) {
		t.Errorf("garbage Rotate error = %v", err)
	}
	if _, err := DecodeRevoke([]byte{0xff}); !errors.Is(err, ErrBadRotation) {
		t.Errorf("garbage Revoke error = %v", err)
	}
}

func TestPlanRotationGrantsAndRevocation(t *testing.T) {
	group := seq(1, 16)
	b := testIdentity(t, 0x10)
	c := testIdentity(t, 0x50)
	d := testIdentity(t, 0x90)
	recipients := []keygrant.Recipient{
		{DeviceID: b.DeviceID, XPub: b.X25519Public},
		{DeviceID: c.DeviceID, XPub: c.X25519Public},
	}
	plan, err := PlanRotation(bytes.NewReader(seq(0xa0, 512)), PlanRequest{
		GroupID: group, PreviousEpoch: 6, Recipients: recipients,
		Reason: ReasonManual, IssuedAtMs: 123456,
	})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Epoch != 7 || len(plan.Key) != 32 || len(plan.Grants) != 2 || plan.Revoke != nil {
		t.Fatalf("plan = epoch %d key %d grants %d revoke %v", plan.Epoch, len(plan.Key), len(plan.Grants), plan.Revoke)
	}
	if plan.Rotate.Epoch != 7 || plan.Rotate.PreviousEpoch != 6 ||
		plan.Rotate.Reason != ReasonManual || plan.Rotate.IssuedAtMs != 123456 {
		t.Fatalf("Rotate event = %+v", plan.Rotate)
	}
	seen := map[string]bool{}
	for i, g := range plan.Grants {
		if !bytes.Equal(g.GroupID, group) || g.Epoch != 7 || !bytes.Equal(g.GroupID, group) {
			t.Fatalf("grant %d metadata = %+v", i, g)
		}
		var recipient *identity.Identity
		switch string(g.GrantTo) {
		case string(b.DeviceID):
			recipient = b
		case string(c.DeviceID):
			recipient = c
		default:
			t.Fatalf("grant %d is addressed to unexpected device %x", i, g.GrantTo)
		}
		seen[string(g.GrantTo)] = true
		entries, err := g.Open(recipient.X25519Private)
		if err != nil {
			t.Fatal(err)
		}
		if len(entries) != 1 || entries[0].Epoch != 7 || !bytes.Equal(entries[0].Key, plan.Key) {
			t.Fatalf("grant %d key material = %x", i, entries)
		}
		if _, err := g.Open(d.X25519Private); err == nil {
			t.Fatalf("grant %d opened with another device's key", i)
		}
		ack, err := g.Ack()
		if err != nil || ack.Epoch != 7 || len(ack.GrantID) != 16 {
			t.Fatalf("grant %d Ack = %+v, %v", i, ack, err)
		}
	}
	if !seen[string(b.DeviceID)] || !seen[string(c.DeviceID)] {
		t.Fatalf("grants did not cover both recipients: %v", seen)
	}

	revoked := []byte(nil)
	revoked = append(revoked, b.DeviceID...)
	revPlan, err := PlanRotation(bytes.NewReader(seq(0xc0, 512)), PlanRequest{
		GroupID: group, PreviousEpoch: 7,
		Recipients:      []keygrant.Recipient{{DeviceID: c.DeviceID, XPub: c.X25519Public}},
		RevokedDeviceID: revoked,
		Reason:          ReasonUnspecified, // defaults to ReasonDeviceRemoved
		IssuedAtMs:      200000,
	})
	if err != nil {
		t.Fatal(err)
	}
	if revPlan.Epoch != 8 || revPlan.Revoke == nil || len(revPlan.Grants) != 1 {
		t.Fatalf("revocation plan = %+v", revPlan)
	}
	if !bytes.Equal(revPlan.Revoke.DeviceID, b.DeviceID) || revPlan.Revoke.Epoch != 8 ||
		revPlan.Revoke.PreviousEpoch != 7 || revPlan.Revoke.Reason != ReasonDeviceRemoved ||
		revPlan.Rotate.Reason != ReasonDeviceRemoved {
		t.Fatalf("Revoke event = %+v, rotate = %+v", revPlan.Revoke, revPlan.Rotate)
	}
	if !bytes.Equal(revPlan.Grants[0].GrantTo, c.DeviceID) {
		t.Fatalf("revocation grant goes to %x, want C", revPlan.Grants[0].GrantTo)
	}
	if _, err := revPlan.Grants[0].Open(b.X25519Private); err == nil {
		t.Fatal("revoked device could open the new epoch grant")
	}
	entries, err := revPlan.Grants[0].Open(c.X25519Private)
	if err != nil || !bytes.Equal(entries[0].Key, revPlan.Key) {
		t.Fatalf("remaining member cannot open new key: %v", err)
	}

	// Wipe zeroes the key but not metadata.
	key := append([]byte(nil), revPlan.Key...)
	revPlan.Wipe()
	if !bytes.Equal(revPlan.Key, make([]byte, 32)) {
		t.Fatal("Wipe did not clear the new epoch key")
	}
	if bytes.Equal(key, revPlan.Key) {
		t.Fatal("test copy was aliased")
	}
}

func TestPlanRotationRejectsInvalidRequests(t *testing.T) {
	group := seq(1, 16)
	member := testIdentity(t, 0x20)
	recipient := keygrant.Recipient{DeviceID: member.DeviceID, XPub: member.X25519Public}
	base := PlanRequest{
		GroupID: group, PreviousEpoch: 1, Recipients: []keygrant.Recipient{recipient},
		IssuedAtMs: 10,
	}
	if _, err := PlanRotation(nil, base); !errors.Is(err, ErrBadRotation) {
		t.Errorf("nil random reader error = %v", err)
	}
	req := base
	req.GroupID = group[:15]
	if _, err := PlanRotation(bytes.NewReader(seq(1, 128)), req); !errors.Is(err, ErrBadRotation) {
		t.Errorf("short group error = %v", err)
	}
	req = base
	req.PreviousEpoch = ^uint32(0)
	if _, err := PlanRotation(bytes.NewReader(seq(1, 128)), req); !errors.Is(err, ErrBadRotation) {
		t.Errorf("epoch overflow error = %v", err)
	}
	req = base
	req.RevokedDeviceID = member.DeviceID
	if _, err := PlanRotation(bytes.NewReader(seq(1, 128)), req); !errors.Is(err, ErrBadRotation) {
		t.Errorf("revoked member still a recipient error = %v", err)
	}
	req = base
	req.RevokedDeviceID = make([]byte, 15)
	if _, err := PlanRotation(bytes.NewReader(seq(1, 128)), req); !errors.Is(err, ErrBadRotation) {
		t.Errorf("short revoked id error = %v", err)
	}
	req = base
	req.Recipients = []keygrant.Recipient{{DeviceID: member.DeviceID, XPub: make([]byte, 31)}}
	if _, err := PlanRotation(bytes.NewReader(seq(1, 128)), req); !errors.Is(err, ErrBadRotation) {
		t.Errorf("bad recipient X25519 key error = %v", err)
	}
}

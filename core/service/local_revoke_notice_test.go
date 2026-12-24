package service

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestLocalOnlySelfRevokeControl(t *testing.T) {
	h := newTestHub(t)
	id := newIdentity(t)
	called := make(chan struct{}, 1)
	d := newDevice(t, h, id, nil, bytes.Repeat([]byte{0x42}, 32), func(opts *Options) {
		opts.LocalOnlyGroup = true
		opts.OnSelfRevoked = func() { called <- struct{}{} }
	})
	current := d.svc.currentEpoch()
	msg := map[uint8]any{1: d.svc.hub.GroupID, 2: id.DeviceID, 3: uint64(current) + 1, 4: uint64(current)}
	if err := d.svc.handleControl(context.Background(), nil, frame.Control{Type: protocol.MsgRevoke, Msg: msg}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-called:
	case <-time.After(2 * time.Second):
		t.Fatal("OnSelfRevoked was not called")
	}
	if !d.svc.Status().Revoked {
		t.Fatal("service was not marked revoked")
	}

	// A Revoke naming a different device must not revoke this member.
	other := newIdentity(t)
	otherDevice := newDevice(t, h, other, nil, bytes.Repeat([]byte{0x42}, 32), func(opts *Options) {
		opts.LocalOnlyGroup = true
		opts.OnSelfRevoked = func() { called <- struct{}{} }
	})
	otherCalled := otherDevice.svc
	// Drain nothing: if this control fired the callback the first select above
	// could already have consumed one; use a fresh device and a different target.
	if err := otherCalled.handleControl(context.Background(), nil, frame.Control{
		Type: protocol.MsgRevoke, Msg: map[uint8]any{
			1: h.rt.GroupID(), 2: id.DeviceID,
			3: uint64(otherCalled.currentEpoch()) + 1, 4: uint64(otherCalled.currentEpoch()),
		},
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-called:
		t.Fatal("revoke for another device was accepted")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestLocalOnlySelfRevokeRequiresNextEpoch(t *testing.T) {
	h := newTestHub(t)
	id := newIdentity(t)
	called := make(chan struct{}, 1)
	d := newDevice(t, h, id, nil, bytes.Repeat([]byte{0x43}, 32), func(opts *Options) {
		opts.LocalOnlyGroup = true
		opts.OnSelfRevoked = func() { called <- struct{}{} }
	})
	current := uint64(d.svc.currentEpoch())
	for _, fields := range []map[uint8]any{
		{1: d.svc.hub.GroupID, 2: id.DeviceID, 3: current + 2, 4: current},
		{1: d.svc.hub.GroupID, 2: id.DeviceID, 3: current + 1, 4: current + 5},
	} {
		if err := d.svc.handleControl(context.Background(), nil, frame.Control{Type: protocol.MsgRevoke, Msg: fields}); err != nil {
			t.Fatal(err)
		}
	}
	select {
	case <-called:
		t.Fatal("a Revoke notice for a non-adjacent epoch was accepted")
	case <-time.After(100 * time.Millisecond):
	}
	if d.svc.Status().Revoked {
		t.Fatal("invalid Revoke notice changed the local service state")
	}
}

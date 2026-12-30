//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/rotation"
	"github.com/liaozzzzzz/necto/core/service"
)

func waitDesktopCondition(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestDesktopRotatesAndRevokesAKeyMember(t *testing.T) {
	f := newDesktopPairFixture(t)
	env := newAppTestEnv(t)
	if _, err := env.app.JoinHub(f.inviteURI); err != nil {
		t.Fatalf("JoinHub: %v", err)
	}
	waitDesktopCondition(t, "desktop to pair and connect", func() bool {
		status, err := env.app.GetStatus()
		return err == nil && status.Paired && status.Online
	})
	status, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if status.Epoch != 1 {
		t.Fatalf("initial desktop epoch = %d, want 1", status.Epoch)
	}
	devices, err := env.app.GetDevices()
	if err != nil {
		t.Fatal(err)
	}
	var remote *desktopDevice
	for i := range devices {
		if !devices[i].Local {
			remote = &devices[i]
			break
		}
	}
	if remote == nil {
		t.Fatalf("desktop device list after pairing = %+v, want inviter", devices)
	}

	epoch, err := env.app.RotateKey()
	if err != nil {
		t.Fatalf("RotateKey: %v", err)
	}
	if epoch != 2 {
		t.Fatalf("RotateKey returned epoch %d, want 2", epoch)
	}
	status, err = env.app.GetStatus()
	if err != nil || status.Epoch != 2 {
		t.Fatalf("status after manual rotation = %+v, %v; want epoch 2", status, err)
	}

	revokedEpoch, err := env.app.RevokeDevice(remote.DeviceID)
	if err != nil {
		t.Fatalf("RevokeDevice: %v", err)
	}
	if revokedEpoch != 3 {
		t.Fatalf("RevokeDevice returned epoch %d, want 3", revokedEpoch)
	}
	rawID, err := hex.DecodeString(remote.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	waitDesktopCondition(t, "revoked member to disappear from local devices", func() bool {
		next, err := env.app.GetDevices()
		if err != nil {
			return false
		}
		for _, d := range next {
			if d.DeviceID == remote.DeviceID {
				return false
			}
		}
		return true
	})
	waitDesktopCondition(t, "hub member row to be revoked", func() bool {
		member, err := f.st.GetMember(context.Background(), rawID)
		return err == nil && !member.Active()
	})
}

func TestDesktopReturnsToUnpairedStateAfterBeingRevoked(t *testing.T) {
	f := newDesktopPairFixture(t)
	env := newAppTestEnv(t)
	if _, err := env.app.JoinHub(f.inviteURI); err != nil {
		t.Fatalf("JoinHub: %v", err)
	}
	waitDesktopCondition(t, "desktop to pair and connect", func() bool {
		status, err := env.app.GetStatus()
		return err == nil && status.Paired && status.Online
	})
	status, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	rawID, err := hex.DecodeString(status.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(8 * time.Second)
	for {
		_, err = f.trusted.Rotate(context.Background(), service.RotateOptions{
			RevokedDeviceID: rawID, Reason: rotation.ReasonDeviceRemoved,
		})
		if err == nil {
			break
		}
		if !errors.Is(err, service.ErrUnknownMember) && !errors.Is(err, service.ErrMembersNotSynced) {
			t.Fatalf("inviter revoke desktop: %v", err)
		}
		if time.Now().After(deadline) {
			t.Fatalf("inviter never learned about the desktop member: %v", err)
		}
		time.Sleep(50 * time.Millisecond)
	}

	waitDesktopCondition(t, "desktop to return to the unpaired state", func() bool {
		next, err := env.app.GetStatus()
		return err == nil && next.LocalReady && !next.Paired && next.Revoked &&
			next.ServerAccessState == "revoked" && !next.Online && !next.SyncAvailable
	})
	after, err := env.app.GetStatus()
	if err != nil {
		t.Fatal(err)
	}
	if !after.ClipboardWatching {
		t.Fatalf("server revocation stopped local clipboard capture: %+v", after)
	}
	if after.LastError != "" {
		t.Fatalf("server revocation was reported as a clipboard error: %+v", after)
	}
	if _, ok, err := env.app.store.SharedGroup(context.Background(), false); err != nil || ok {
		t.Fatalf("revoked desktop kept hub binding = ok:%v err:%v", ok, err)
	}
	if rt := env.app.syncRT.Load(); rt != nil && rt.keyStore != nil {
		keys, err := rt.keyStore.LoadGroupKeys(context.Background(), f.rt.GroupID())
		if err != nil || len(keys) != 0 {
			t.Fatalf("revoked desktop kept group keys = %d, %v", len(keys), err)
		}
	}

	// The revoked device must be able to pair again with a fresh invitation.
	invitation, err := f.trusted.CreateInvitation(context.Background(), service.InvitationOptions{
		TTL: time.Minute,
	})
	if err != nil {
		t.Fatalf("create invitation for revoked desktop: %v", err)
	}
	if _, err := env.app.JoinHub(invitation.URI); err != nil {
		t.Fatalf("revoked desktop re-pair: %v", err)
	}
	waitDesktopCondition(t, "desktop to re-pair and connect", func() bool {
		next, err := env.app.GetStatus()
		return err == nil && next.Paired && next.Online && !next.Revoked
	})
}

func TestLeaveSharedGroupReturnsDesktopToUnpaired(t *testing.T) {
	f := newDesktopPairFixture(t)
	env := newAppTestEnv(t)
	if _, err := env.app.JoinHub(f.inviteURI); err != nil {
		t.Fatalf("JoinHub: %v", err)
	}
	waitDesktopCondition(t, "desktop paired+online", func() bool {
		status, err := env.app.GetStatus()
		return err == nil && status.Paired && status.Online
	})
	rt := env.app.syncRT.Load()
	if rt == nil || rt.service == nil {
		t.Fatal("no sync service after joining hub")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := waitForMembersSynced(ctx, rt.service); err != nil {
		t.Fatalf("members not synced: %v", err)
	}
	epoch, err := env.app.LeaveSharedGroup()
	if err != nil {
		t.Fatalf("LeaveSharedGroup: %v", err)
	}
	if epoch < 2 {
		t.Fatalf("leave epoch = %d, want >= 2", epoch)
	}
	waitDesktopCondition(t, "desktop to become unpaired", func() bool {
		status, err := env.app.GetStatus()
		return err == nil && !status.Paired
	})
	if _, ok, err := env.app.store.SharedGroup(context.Background(), false); err != nil || ok {
		t.Fatalf("shared group survived leave: ok=%v err=%v", ok, err)
	}
	if rt := env.app.syncRT.Load(); rt != nil {
		t.Fatalf("sync runtime survived leave to unpaired: %+v", rt)
	}
}

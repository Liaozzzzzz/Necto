//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"testing"
	"time"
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

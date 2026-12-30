package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/pairing"
)

func TestCanceledPairingRejectsReplayImmediately(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	trustedID := newIdentity(t)
	addHubMember(t, h, trustedID, "Trusted laptop")
	trusted := newDevice(t, h, trustedID, nil, bytes.Repeat([]byte{0x7a}, 32))
	stopTrusted := startService(t, trusted.svc)
	defer stopTrusted()
	waitConnected(t, trusted.svc)

	view, err := trusted.svc.CreateInvitation(ctx, InvitationOptions{TTL: 2 * time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	croot := t.TempDir()
	cks, err := keystore.Open(ctx, filepath.Join(croot, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(croot, "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	defer cks.Close()
	candidateID, created, err := cks.LoadOrCreateIdentity(ctx, rand.Reader)
	if err != nil || !created {
		t.Fatalf("candidate identity: created=%v err=%v", created, err)
	}
	cls, err := localstore.Open(ctx, filepath.Join(croot, "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer cls.Close()

	// Declining the SAS consumes the one-time invitation. It must also clear
	// the inviter's pending prompt right away.
	_, err = Join(ctx, JoinOptions{
		Store: cls, KeyStore: cks, Identity: candidateID, URI: view.URI,
		ConfirmSAS: func(string) (bool, error) { return false, nil },
	})
	if err == nil || !strings.Contains(err.Error(), "aborted by SAS confirmation") {
		t.Fatalf("cancelled Join error = %v", err)
	}
	waitFor(t, func() bool { return len(trusted.svc.PendingPairings()) == 0 },
		"cancelled pairing to clear the inviter's pending SAS")

	// Reusing the same link must fail with "already used" before the old
	// PairAccept timeout. Timeout is deliberately short: a regression would
	// surface as a timeout error instead of ErrInvitationUsed.
	_, err = Join(ctx, JoinOptions{
		Store: cls, KeyStore: cks, Identity: candidateID, URI: view.URI,
		Timeout: 2 * time.Second,
	})
	if !errors.Is(err, pairing.ErrInvitationUsed) {
		t.Fatalf("replayed invitation error = %v, want ErrInvitationUsed", err)
	}
	if got := len(trusted.svc.PendingPairings()); got != 0 {
		t.Fatalf("pending pairing prompts after replay = %d, want 0", got)
	}
}

func TestSASConfirmAfterInvitationExpiryIsRejected(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	trustedID := newIdentity(t)
	addHubMember(t, h, trustedID, "Trusted laptop")
	trusted := newDevice(t, h, trustedID, nil, bytes.Repeat([]byte{0x7b}, 32))
	stopTrusted := startService(t, trusted.svc)
	defer stopTrusted()
	waitConnected(t, trusted.svc)

	view, err := trusted.svc.CreateInvitation(ctx, InvitationOptions{TTL: 2 * time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	croot := t.TempDir()
	cks, err := keystore.Open(ctx, filepath.Join(croot, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(croot, "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	defer cks.Close()
	candidateID, created, err := cks.LoadOrCreateIdentity(ctx, rand.Reader)
	if err != nil || !created {
		t.Fatalf("candidate identity: created=%v err=%v", created, err)
	}
	cls, err := localstore.Open(ctx, filepath.Join(croot, "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer cls.Close()

	now := time.Now()
	_, err = Join(ctx, JoinOptions{
		Store: cls, KeyStore: cks, Identity: candidateID, URI: view.URI,
		Now: func() time.Time { return now },
		ConfirmSAS: func(string) (bool, error) {
			// The user leaves the SAS prompt open until after the QR expires
			// and only then clicks confirm.
			now = now.Add(3 * time.Minute)
			return true, nil
		},
	})
	if !errors.Is(err, pairing.ErrInvitationExpired) {
		t.Fatalf("late SAS confirmation error = %v, want ErrInvitationExpired", err)
	}
}

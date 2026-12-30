package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"io"
	"log/slog"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/pairing"
)

func TestQRInvitationPairingAdmitsCandidateAndSyncsText(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	trustedID := newIdentity(t)
	addHubMember(t, h, trustedID, "Trusted laptop")
	groupKey := bytes.Repeat([]byte{0x5c}, 32)
	trusted := newDevice(t, h, trustedID, nil, groupKey, func(opts *Options) {
		opts.DeviceName = "Trusted laptop"
	})
	stopTrusted := startService(t, trusted.svc)
	defer stopTrusted()
	waitConnected(t, trusted.svc)

	view, err := trusted.svc.CreateInvitation(ctx, InvitationOptions{TTL: 2 * time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	uri, err := pairing.ParseURI(view.URI)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(uri.InviterDeviceID, trustedID.DeviceID) ||
		!bytes.Equal(uri.GroupID, h.rt.GroupID()) {
		t.Fatalf("invitation URI ids = inviter %x group %x", uri.InviterDeviceID, uri.GroupID)
	}
	if uri.QUICPort == 0 {
		t.Fatal("invitation URI did not carry the hub QUIC port")
	}
	if len(uri.Fingerprint) != 8 || uri.WebPort == 0 || uri.Host == "" {
		t.Fatalf("invitation URI missing optional defaults: %+v", uri)
	}

	// Candidate has a fresh localstore/keystore and is not yet a hub member.
	croot := t.TempDir()
	cks, err := keystore.Open(ctx, filepath.Join(croot, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(croot, "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	defer cks.Close()
	cID, created, err := cks.LoadOrCreateIdentity(ctx, rand.Reader)
	if err != nil || !created {
		t.Fatalf("candidate identity: created=%v err=%v", created, err)
	}
	cls, err := localstore.Open(ctx, filepath.Join(croot, "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer cls.Close()
	var candidateSAS, trustedSAS, inviterName string
	sasMatched := false
	joinRes, err := Join(ctx, JoinOptions{
		Store: cls, KeyStore: cks, Identity: cID, URI: view.URI,
		ConfirmSASWithInviter: func(s, name string) (bool, error) {
			candidateSAS = s
			inviterName = name
			if code, ok := trusted.svc.PendingPairingSAS(cID.DeviceID); ok {
				trustedSAS = code
				sasMatched = code == s
			}
			return true, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(candidateSAS) != 6 || candidateSAS != trustedSAS || !sasMatched {
		t.Fatalf("SAS mismatch: candidate=%q trusted=%q matched=%v", candidateSAS, trustedSAS, sasMatched)
	}
	if inviterName != "Trusted laptop" {
		t.Fatalf("inviter name = %q, want Trusted laptop", inviterName)
	}
	if joinRes.SAS != candidateSAS || joinRes.KeyEpoch != h.rt.Epoch() {
		t.Fatalf("JoinResult = %+v, want SAS %q epoch %d", joinRes, candidateSAS, h.rt.Epoch())
	}
	if !bytes.Equal(joinRes.Binding.DeviceID, h.rt.DeviceID()) ||
		!bytes.Equal(joinRes.Binding.GroupID, h.rt.GroupID()) ||
		joinRes.Binding.URL != h.wsURL {
		t.Fatalf("JoinResult binding = %+v, want hub %x group %x url %s",
			joinRes.Binding, h.rt.DeviceID(), h.rt.GroupID(), h.wsURL)
	}
	if joinRes.Binding.QUICURL == "" {
		t.Fatal("joining device did not persist the QUIC endpoint from the invitation")
	}

	waitFor(t, func() bool {
		m, err := h.st.GetMember(ctx, cID.DeviceID)
		return err == nil && m.Active() && bytes.Equal(m.IDPub, cID.Ed25519Public)
	}, "hub to admit the paired candidate")
	waitFor(t, func() bool {
		_, err := trusted.ls.GetPeer(ctx, cID.DeviceID)
		return err == nil
	}, "trusted inviter to persist the candidate peer")
	entries, err := cks.LoadGroupKeys(ctx, h.rt.GroupID())
	if err != nil || len(entries) != 1 || !bytes.Equal(entries[0].Key, groupKey) {
		t.Fatalf("candidate keys after pairing = %d, %v", len(entries), err)
	}
	peer, err := cls.GetPeer(ctx, trustedID.DeviceID)
	if err != nil || peer.State != localstore.PeerActive ||
		!bytes.Equal(peer.IDPub, trustedID.Ed25519Public) {
		t.Fatalf("candidate inviter peer = %+v, %v", peer, err)
	}

	candidateApplied := make(chan string, 16)
	candidate, err := New(ctx, Options{
		Store: cls, Identity: cID, Keys: MapKeyRing{h.rt.Epoch(): groupKey},
		Hub: HubConfig{
			URL: joinRes.Binding.URL, DeviceID: joinRes.Binding.DeviceID,
			Ed25519Public: joinRes.Binding.IDPub, GroupID: joinRes.Binding.GroupID,
			Epoch: h.rt.Epoch(),
		},
		ApplyText: func(ctx context.Context, text string) error {
			candidateApplied <- text
			return nil
		},
		Logger:   discardLoggerForTest(),
		RetryMin: 10 * time.Millisecond, RetryMax: 50 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer candidate.Close()
	stopCandidate := startService(t, candidate)
	defer stopCandidate()
	waitConnected(t, candidate)

	if _, err := trusted.svc.PublishText(ctx, "hello newly paired device"); err != nil {
		t.Fatal(err)
	}
	waitApplied(t, candidateApplied, "hello newly paired device")
	if _, err := candidate.PublishText(ctx, "hello back from the new device"); err != nil {
		t.Fatal(err)
	}
	waitApplied(t, trusted.applied, "hello back from the new device")

	// Invitation replay must fail after consumption.
	if _, err := Join(ctx, JoinOptions{
		Store: cls, KeyStore: cks, Identity: cID, URI: view.URI, Timeout: 300 * time.Millisecond,
	}); err == nil {
		t.Fatal("consumed invitation was accepted again")
	}
}

func discardLoggerForTest() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

package service

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/pairing"
)

func TestPairHelloRetryBySameCandidateReplacesPendingSession(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	trustedID := newIdentity(t)
	addHubMember(t, h, trustedID, "Trusted laptop")
	trusted := newDevice(t, h, trustedID, nil, bytes.Repeat([]byte{0x7b}, 32))

	view, err := trusted.svc.CreateInvitation(ctx, InvitationOptions{TTL: 2 * time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	uri, err := pairing.ParseURI(view.URI)
	if err != nil {
		t.Fatal(err)
	}
	candidateID := newIdentity(t)
	hello := func(seed byte) *pairing.Client {
		t.Helper()
		client, err := pairing.NewClient(pairing.ClientConfig{
			Identity: candidateID, GroupID: h.rt.GroupID(), InviterDeviceID: trustedID.DeviceID,
			JoinToken: uri.Token, Rand: bytes.NewReader(bytes.Repeat([]byte{seed}, 32)),
		})
		if err != nil {
			t.Fatal(err)
		}
		return client
	}
	first, err := hello(0x11).HelloControl()
	if err != nil {
		t.Fatal(err)
	}
	hubClient := &countingHubClient{}
	if err := trusted.svc.handlePairHello(ctx, hubClient, first); err != nil {
		t.Fatal(err)
	}
	pending := trusted.svc.PendingPairings()
	if len(pending) != 1 || !bytes.Equal(pending[0].DeviceID, candidateID.DeviceID) {
		t.Fatalf("pending after first PairHello = %+v", pending)
	}
	firstSAS := pending[0].SAS

	second, err := hello(0x22).HelloControl()
	if err != nil {
		t.Fatal(err)
	}
	if err := trusted.svc.handlePairHello(ctx, hubClient, second); err != nil {
		t.Fatal(err)
	}
	pending = trusted.svc.PendingPairings()
	if len(pending) != 1 || !bytes.Equal(pending[0].DeviceID, candidateID.DeviceID) {
		t.Fatalf("pending after same-candidate retry = %+v", pending)
	}
	if pending[0].SAS == firstSAS {
		t.Fatal("same-candidate retry did not issue a fresh PairAccept transcript")
	}

	// The retry exception must not open the invitation to a different device.
	otherID := newIdentity(t)
	other, err := pairing.NewClient(pairing.ClientConfig{
		Identity: otherID, GroupID: h.rt.GroupID(), InviterDeviceID: trustedID.DeviceID,
		JoinToken: uri.Token, Rand: bytes.NewReader(bytes.Repeat([]byte{0x33}, 32)),
	})
	if err != nil {
		t.Fatal(err)
	}
	otherHello, err := other.HelloControl()
	if err != nil {
		t.Fatal(err)
	}
	if err := trusted.svc.handlePairHello(ctx, hubClient, otherHello); err != nil {
		t.Fatal(err)
	}
	pending = trusted.svc.PendingPairings()
	if len(pending) != 1 || !bytes.Equal(pending[0].DeviceID, candidateID.DeviceID) {
		t.Fatalf("other candidate replaced the pending pairing: %+v", pending)
	}
}

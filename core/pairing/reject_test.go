package pairing

import (
	"bytes"
	"errors"
	"testing"
)

func TestPairRejectRoundTrip(t *testing.T) {
	want := PairReject{
		CandidateDeviceID: bytes.Repeat([]byte{0x11}, 16),
		InviterDeviceID:   bytes.Repeat([]byte{0x22}, 16),
		Reason:            PairRejectInvitationUsed,
	}
	body, err := EncodePairReject(want)
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodePairReject(body)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got.CandidateDeviceID, want.CandidateDeviceID) ||
		!bytes.Equal(got.InviterDeviceID, want.InviterDeviceID) ||
		got.Reason != want.Reason {
		t.Fatalf("decoded PairReject = %+v, want %+v", got, want)
	}

	ctrl, err := PairRejectControl(want)
	if err != nil {
		t.Fatal(err)
	}
	fromControl, err := DecodePairRejectControl(ctrl)
	if err != nil || !bytes.Equal(fromControl.CandidateDeviceID, want.CandidateDeviceID) ||
		fromControl.Reason != want.Reason {
		t.Fatalf("decoded PairReject control = %+v, %v", fromControl, err)
	}

	if _, err := EncodePairReject(PairReject{
		CandidateDeviceID: want.CandidateDeviceID,
		InviterDeviceID:   want.InviterDeviceID,
		Reason:            99,
	}); !errors.Is(err, ErrBadPairing) {
		t.Fatalf("unknown reject reason error = %v, want ErrBadPairing", err)
	}
}

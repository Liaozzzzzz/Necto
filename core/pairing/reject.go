package pairing

import (
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// ErrInvitationCanceled means the candidate abandoned an already-claimed
// invitation. The token itself is still consumed; the inviter must issue a
// fresh invitation before another attempt can succeed.
var ErrInvitationCanceled = errors.New("pairing: invitation canceled")

// PairRejectReason explains why one side ended a pairing attempt. A candidate
// sends PairRejectCanceled after declining the SAS; an inviter answers a
// repeated PairHello with either of the invitation failures below.
type PairRejectReason uint8

const (
	PairRejectCanceled PairRejectReason = iota + 1
	PairRejectInvitationUsed
	PairRejectInvitationExpired
)

// PairReject is the plaintext Control body used by both sides of the pairing
// relay. CandidateDeviceID and InviterDeviceID both come from the invitation
// URI, so the hub can route the notice without broadcasting it to every member.
type PairReject struct {
	CandidateDeviceID []byte
	InviterDeviceID   []byte
	Reason            PairRejectReason
}

// Validate checks the routing identity lengths and the known reason range.
func (p PairReject) Validate() error {
	if len(p.CandidateDeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: candidate device_id is %d bytes", ErrBadPairing, len(p.CandidateDeviceID))
	}
	if len(p.InviterDeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("%w: inviter device_id is %d bytes", ErrBadPairing, len(p.InviterDeviceID))
	}
	switch p.Reason {
	case PairRejectCanceled, PairRejectInvitationUsed, PairRejectInvitationExpired:
		return nil
	default:
		return fmt.Errorf("%w: pair reject reason %d", ErrBadPairing, p.Reason)
	}
}

// EncodePairReject returns canonical CBOR for the PairReject body.
func EncodePairReject(p PairReject) ([]byte, error) {
	if err := p.Validate(); err != nil {
		return nil, err
	}
	b, err := codec.Encode(map[uint8]any{
		1: p.CandidateDeviceID,
		2: p.InviterDeviceID,
		3: uint8(p.Reason),
	})
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	return b, nil
}

// DecodePairReject parses a canonical PairReject body.
func DecodePairReject(data []byte) (PairReject, error) {
	var p PairReject
	m, err := decodeMap(data)
	if err != nil {
		return p, err
	}
	if p.CandidateDeviceID, err = codec.GetBytes(m, 1); err != nil {
		return p, err
	}
	if p.InviterDeviceID, err = codec.GetBytes(m, 2); err != nil {
		return p, err
	}
	reason, err := codec.GetUint8(m, 3)
	if err != nil {
		return p, err
	}
	p.Reason = PairRejectReason(reason)
	if err := p.Validate(); err != nil {
		return p, err
	}
	return p, nil
}

// PairRejectControl wraps a PairReject in the SEALED Control message used by
// the pairing relay.
func PairRejectControl(p PairReject) (frame.Control, error) {
	body, err := EncodePairReject(p)
	if err != nil {
		return frame.Control{}, err
	}
	v, err := codec.Decode(body)
	if err != nil {
		return frame.Control{}, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return frame.Control{}, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	return frame.Control{Type: protocol.MsgPairReject, Msg: m}, nil
}

// DecodePairRejectControl is DecodePairReject for a relayed Control message.
func DecodePairRejectControl(c frame.Control) (PairReject, error) {
	body, err := controlBody(c, protocol.MsgPairReject)
	if err != nil {
		return PairReject{}, err
	}
	return DecodePairReject(body)
}

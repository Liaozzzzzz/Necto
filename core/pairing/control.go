package pairing

import (
	"fmt"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// Pair* messages are Control messages (SEALED kind=2). These helpers convert
// between the body bytes driven by this state machine and the frame.Control
// value passed to session.SealControl / session.OpenControl.

func bodyControl(typ protocol.MessageType, body []byte) (frame.Control, error) {
	v, err := codec.Decode(body)
	if err != nil {
		return frame.Control{}, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	m, err := codec.AsMap(v)
	if err != nil {
		return frame.Control{}, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	return frame.Control{Type: typ, Msg: m}, nil
}

func controlBody(c frame.Control, want protocol.MessageType) ([]byte, error) {
	if c.Type != want {
		return nil, fmt.Errorf("%w: control type is %s, want %s", ErrBadPairing, c.Type, want)
	}
	b, err := codec.Encode(c.Msg)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	return b, nil
}

// HelloControl returns the Control message carrying PairHello.
func (c *Client) HelloControl() (frame.Control, error) {
	return bodyControl(protocol.MsgPairHello, c.Hello())
}

// HandleHelloControl is HandleHello for a frame.Control decoded from a SEALED
// session. It returns the Control carrying PairAccept.
func (s *Server) HandleHelloControl(c frame.Control) (frame.Control, error) {
	body, err := controlBody(c, protocol.MsgPairHello)
	if err != nil {
		return frame.Control{}, err
	}
	accept, err := s.HandleHello(body)
	if err != nil {
		return frame.Control{}, err
	}
	return bodyControl(protocol.MsgPairAccept, accept)
}

// HandleAcceptControl is HandleAccept for a frame.Control. It returns the
// Control carrying PairConfirm.
func (c *Client) HandleAcceptControl(in frame.Control) (frame.Control, *Result, error) {
	body, err := controlBody(in, protocol.MsgPairAccept)
	if err != nil {
		return frame.Control{}, nil, err
	}
	confirm, res, err := c.HandleAccept(body)
	if err != nil {
		return frame.Control{}, nil, err
	}
	ctrl, err := bodyControl(protocol.MsgPairConfirm, confirm)
	if err != nil {
		return frame.Control{}, nil, err
	}
	return ctrl, res, nil
}

// HandleConfirmControl is HandleConfirm for a frame.Control.
func (s *Server) HandleConfirmControl(c frame.Control) (*Result, error) {
	body, err := controlBody(c, protocol.MsgPairConfirm)
	if err != nil {
		return nil, err
	}
	return s.HandleConfirm(body)
}

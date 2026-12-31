package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

// lanFileCancelError carries a peer FileCancel received on a LAN file
// session. It is a deliberate peer decision (decline, cancel or a
// receiver-reported terminal failure), never a recoverable transport timeout:
// the attempt must become terminal and must not fall back to the hub or spend
// another retry unit.
type lanFileCancelError struct {
	Reason transfer.CancelReason
}

func (e *lanFileCancelError) Error() string {
	return fmt.Sprintf("service: LAN file cancelled (reason %d)", e.Reason)
}

// lanFileInbox reads replies from the LAN file connection while the sender is
// still writing chunks. The previous implementation only read from the
// connection after every chunk had been written, so a user declining the file
// on the receiver (FileCancel(Rejected)) was noticed only at the end of the
// stream and then misclassified as a recoverable timeout, making the sender
// fall back to the hub and keep sending.
type lanFileInbox struct {
	client   lanFileClient
	peer     localstore.Peer
	key      []byte
	transfer []byte
	accepts  chan transfer.FileAccept
	dones    chan transfer.FileDone
	cancels  chan *lanFileCancelError
	errors   chan error
}

func newLANFileInbox(client lanFileClient, peer localstore.Peer, key, transferID []byte) *lanFileInbox {
	in := &lanFileInbox{
		client: client, peer: peer, key: key, transfer: transferID,
		accepts: make(chan transfer.FileAccept, 4),
		dones:   make(chan transfer.FileDone, 2),
		cancels: make(chan *lanFileCancelError, 2),
		errors:  make(chan error, 2),
	}
	go in.readLoop()
	return in
}

func (in *lanFileInbox) readLoop() {
	for {
		message, err := in.client.ReadMessage()
		if err != nil {
			in.pushError(err)
			return
		}
		switch message.Kind {
		case frame.SealedControl:
			control, cerr := frame.DecodeControl(message.Payload)
			if cerr == nil && control.Type == protocol.MsgEnvelopeReject {
				reason, _ := codec.GetText(control.Msg, 3)
				in.pushError(fmt.Errorf("service: LAN file envelope rejected: %s", reason))
				return
			}
		case frame.SealedEnvelope:
			env, derr := envelope.Decode(message.Payload)
			if derr != nil || !bytes.Equal(env.Sender, in.peer.DeviceID) {
				continue
			}
			body, oerr := env.Open(in.key, ed25519.PublicKey(in.peer.IDPub))
			if oerr != nil {
				continue
			}
			switch env.BodyType {
			case protocol.MsgFileAccept:
				accept, aerr := transfer.DecodeFileAccept(body.MsgBytes)
				if aerr != nil || !bytes.Equal(accept.TransferID, in.transfer) {
					continue
				}
				select {
				case in.accepts <- accept:
				default:
				}
			case protocol.MsgFileDone:
				done, derr := transfer.DecodeFileDone(body.MsgBytes)
				if derr != nil || !bytes.Equal(done.TransferID, in.transfer) {
					continue
				}
				select {
				case in.dones <- done:
				default:
				}
			case protocol.MsgFileCancel:
				cancel, cerr := transfer.DecodeFileCancel(body.MsgBytes)
				if cerr == nil && bytes.Equal(cancel.TransferID, in.transfer) {
					select {
					case in.cancels <- &lanFileCancelError{Reason: cancel.Reason}:
					default:
					}
				}
			}
		}
	}
}

func (in *lanFileInbox) pushError(err error) {
	select {
	case in.errors <- err:
	default:
	}
}

// poll returns a peer cancel or connection error observed while streaming.
// It never blocks; unexpected protocol noise is ignored by the read loop.
func (in *lanFileInbox) poll() error {
	select {
	case cancel := <-in.cancels:
		return cancel
	case err := <-in.errors:
		return err
	default:
		return nil
	}
}

func (in *lanFileInbox) waitAccept(ctx context.Context, timeout time.Duration) (transfer.FileAccept, error) {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case accept := <-in.accepts:
			return accept, nil
		case cancel := <-in.cancels:
			return transfer.FileAccept{}, cancel
		case err := <-in.errors:
			return transfer.FileAccept{}, err
		case <-ctx.Done():
			return transfer.FileAccept{}, ctx.Err()
		case <-timer.C:
			return transfer.FileAccept{}, errors.New("service: wait for LAN FileAccept timed out")
		}
	}
}

func (in *lanFileInbox) waitDone(ctx context.Context, timeout time.Duration) (transfer.FileDone, error) {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case done := <-in.dones:
			return done, nil
		case cancel := <-in.cancels:
			return transfer.FileDone{}, cancel
		case err := <-in.errors:
			return transfer.FileDone{}, err
		case <-ctx.Done():
			return transfer.FileDone{}, ctx.Err()
		case <-timer.C:
			return transfer.FileDone{}, errors.New("service: wait for LAN FileDone timed out")
		}
	}
}

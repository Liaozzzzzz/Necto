package service

import (
	"errors"

	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// groupSealSpec describes one envelope that must be sealed for a group. The
// group id, sender, msg id and send time are always filled by sealForGroup
// from the supplied GroupContext, this device's identity and the clock, so
// callers cannot accidentally construct a header with another group's key.
// Body must already be the canonical body encoding.
type groupSealSpec struct {
	// Epoch 0 means the group's current send epoch. A caller that already
	// holds the key for an older epoch (for example a ClipAck reply) passes
	// both Epoch and Key explicitly.
	Epoch uint32
	// Key is optional. When nil, sealForGroup loads the current group key and
	// wipes its copy after sealing.
	Key        []byte
	Recipients [][]byte
	BodyType   protocol.MessageType
	TTLMs      uint64
	ThreadID   []byte
	Backlog    bool
	SentAtMs   int64
	Body       []byte
}

// sealForGroup is the only place that builds and seals a group-scoped
// envelope header. Keeping every send path behind this factory is the R1
// mitigation from the implementation plan: no call site can mix a group id
// with another group's epoch/key, or forget the sender/msg_id fields.
func (s *Service) sealForGroup(gc *GroupContext, spec groupSealSpec) (envelope.Envelope, error) {
	if gc == nil {
		return envelope.Envelope{}, errors.New("service: nil group context")
	}
	epoch := spec.Epoch
	key := spec.Key
	if len(key) == 0 {
		var err error
		epoch, key, err = s.keyForGroupSend(gc)
		if err != nil {
			return envelope.Envelope{}, err
		}
		defer corecrypto.Wipe(key)
	} else if epoch == 0 {
		epoch = gc.Epoch
		if gc.Kind == localstore.GroupLocalPair {
			epoch = 1
		}
	}
	nowMs := spec.SentAtMs
	if nowMs == 0 {
		nowMs = s.now().UnixMilli()
	}
	msgID, err := ids.NewMsgID(nowMs)
	if err != nil {
		return envelope.Envelope{}, err
	}
	return envelope.SealCBOR(envelope.Header{
		Version: envelope.Version, GroupID: append([]byte(nil), gc.ID...), Epoch: epoch,
		Sender: append([]byte(nil), s.identity.DeviceID...), MsgID: msgID, SentAtMs: nowMs,
		TTLMs: spec.TTLMs, Recipients: spec.Recipients, BodyType: spec.BodyType,
		ThreadID: append([]byte(nil), spec.ThreadID...), Backlog: spec.Backlog,
	}, key, s.identity.Ed25519Private, spec.Body, s.random)
}

package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
)

type captureHubClient struct {
	envelopes [][]byte
}

func (c *captureHubClient) Result() *handshake.Result { return &handshake.Result{} }
func (c *captureHubClient) Close() error              { return nil }
func (c *captureHubClient) SendMessage(frame.Message) error {
	return nil
}
func (c *captureHubClient) SendEnvelope(payload []byte) error {
	c.envelopes = append(c.envelopes, append([]byte(nil), payload...))
	return nil
}
func (c *captureHubClient) SendControl(protocol.MessageType, map[uint8]any) error {
	return nil
}
func (c *captureHubClient) SendDeliveredAck([][]byte) error    { return nil }
func (c *captureHubClient) SetChunkHandler(func([]byte) error) {}
func (c *captureHubClient) SendChunkFrame([]byte) error {
	return nil
}
func (c *captureHubClient) ReadMessage() (frame.Message, error) {
	return frame.Message{}, nil
}
func (c *captureHubClient) SetReadDeadline(time.Time) error { return nil }

func TestLeaveLocalGroupTellsConnectedPeerToRemoveTheGroup(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "Desktop")
	addHubMember(t, h, bID, "Phone")
	sharedKey := bytes.Repeat([]byte{0x4a}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, sharedKey)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, sharedKey)
	localGroup := bytes.Repeat([]byte{0x72}, 16)
	localKey := bytes.Repeat([]byte{0x6c}, 32)
	addPairGroup(t, a.ls, localGroup, localKey, aID, bID)
	addPairGroup(t, b.ls, localGroup, localKey, aID, bID)
	for _, d := range []*device{a, b} {
		d.svc.keys = GroupKeyRing{
			hex.EncodeToString(h.rt.GroupID()): {h.rt.Epoch(): sharedKey},
			hex.EncodeToString(localGroup):     {1: localKey},
		}
		if err := d.svc.refreshGroups(ctx); err != nil {
			t.Fatal(err)
		}
	}
	client := &captureHubClient{}
	a.svc.addDirectClient(bID.DeviceID, client)

	if err := a.svc.LeaveLocalGroup(ctx, localGroup); err != nil {
		t.Fatalf("LeaveLocalGroup: %v", err)
	}
	if len(client.envelopes) != 1 {
		t.Fatalf("leave notices sent = %d, want 1", len(client.envelopes))
	}
	if err := b.svc.handleEnvelope(ctx, nil, client.envelopes[0]); err != nil {
		t.Fatalf("receiver handleEnvelope: %v", err)
	}
	if _, err := b.ls.GetGroup(ctx, localGroup); err == nil {
		t.Fatal("removed peer still has the local group")
	}
	if _, ok := b.svc.groupContext(localGroup); ok {
		t.Fatal("removed peer still has the local group context")
	}
}

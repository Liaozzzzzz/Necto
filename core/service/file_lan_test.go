package service

import (
	"bytes"
	"context"
	cryptorand "crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

type fakeLANFilePeer struct {
	t          *testing.T
	peer       *identity.Identity
	recipient  *identity.Identity
	groupID    []byte
	epoch      uint32
	key        []byte
	inbox      chan frame.Message
	transfer   []byte
	chunkCount uint32
	chunks     int
	holdDone   bool
	reject     bool
	rejectWhy  string
	// cancelOnOffer makes the fake peer answer a FileOffer with
	// FileCancel(CancelRejected), matching the App user declining the file.
	cancelOnOffer bool
	failAfter     int
	afterChunk    func(index int)
	closed        chan struct{}
	closeOnce     sync.Once
}

func (f *fakeLANFilePeer) SendEnvelope(payload []byte) error {
	env, err := envelope.Decode(payload)
	if err != nil {
		f.t.Fatalf("decode outgoing envelope: %v", err)
	}
	if env.BodyType != protocol.MsgFileOffer {
		f.t.Fatalf("outgoing body type = %s, want FileOffer", env.BodyType)
	}
	body, err := env.Open(f.key, f.recipient.Ed25519Public)
	if err != nil {
		f.t.Fatalf("open outgoing FileOffer: %v", err)
	}
	offer, err := transfer.DecodeFileOffer(body.MsgBytes)
	if err != nil {
		f.t.Fatalf("decode outgoing FileOffer: %v", err)
	}
	if f.transfer == nil {
		f.transfer = append([]byte(nil), offer.TransferID...)
		f.chunkCount = offer.ChunkCount
	}
	if !bytes.Equal(offer.TransferID, f.transfer) {
		f.t.Fatalf("transfer id changed between offers")
	}
	if f.cancelOnOffer {
		f.sendCancel(transfer.CancelRejected)
		return nil
	}
	accept := transfer.FileAccept{
		TransferID: append([]byte(nil), offer.TransferID...), Accept: !f.reject,
		NeedManifest: offer.Manifest == nil, Concurrency: 1,
	}
	if f.reject {
		reason := f.rejectWhy
		if reason == "" {
			reason = "recipient_declined"
		}
		accept.Reason = &reason
	}
	acceptBody, err := accept.Encode()
	if err != nil {
		f.t.Fatal(err)
	}
	f.inbox <- frame.Message{Kind: frame.SealedEnvelope, Payload: f.seal(protocol.MsgFileAccept, acceptBody, f.transfer)}
	return nil
}

func (f *fakeLANFilePeer) SendChunkFrame(payload []byte) error {
	if f.failAfter > 0 && f.chunks >= f.failAfter {
		return errors.New("fake LAN link dropped")
	}
	if _, err := transfer.DecodeChunkFrame(payload); err != nil {
		f.t.Fatalf("decode outgoing ChunkFrame: %v", err)
	}
	f.chunks++
	if f.afterChunk != nil {
		f.afterChunk(f.chunks)
	}
	if f.chunks > int(f.chunkCount) {
		f.t.Fatalf("received %d chunks, want %d", f.chunks, f.chunkCount)
	}
	if f.chunks == int(f.chunkCount) && !f.holdDone {
		done := transfer.FileDone{
			TransferID: append([]byte(nil), f.transfer...), BlobID: bytes.Repeat([]byte{0x5a}, 32),
			Size: uint64(f.chunks), ChunkCount: f.chunkCount, OK: true,
		}
		body, err := done.Encode()
		if err != nil {
			f.t.Fatal(err)
		}
		f.inbox <- frame.Message{Kind: frame.SealedEnvelope, Payload: f.seal(protocol.MsgFileDone, body, f.transfer)}
	}
	return nil
}

func (f *fakeLANFilePeer) sendCancel(reason transfer.CancelReason) {
	cancel := transfer.FileCancel{TransferID: append([]byte(nil), f.transfer...), Reason: reason}
	body, err := cancel.Encode()
	if err != nil {
		f.t.Fatal(err)
	}
	f.inbox <- frame.Message{Kind: frame.SealedEnvelope, Payload: f.seal(protocol.MsgFileCancel, body, f.transfer)}
}

func (f *fakeLANFilePeer) seal(typ protocol.MessageType, body, threadID []byte) []byte {
	now := time.Now().UnixMilli()
	env, err := envelope.SealCBOR(envelope.Header{
		Version: envelope.Version, GroupID: append([]byte(nil), f.groupID...), Epoch: f.epoch,
		Sender: append([]byte(nil), f.peer.DeviceID...), MsgID: bytes.Repeat([]byte{byte(now)}, 16),
		SentAtMs: now, Recipients: [][]byte{append([]byte(nil), f.recipient.DeviceID...)},
		BodyType: typ, ThreadID: threadID,
	}, f.key, f.peer.Ed25519Private, body, cryptorand.Reader)
	if err != nil {
		f.t.Fatal(err)
	}
	payload, err := env.Encode()
	if err != nil {
		f.t.Fatal(err)
	}
	return payload
}

func (f *fakeLANFilePeer) ReadMessage() (frame.Message, error) {
	select {
	case message := <-f.inbox:
		return message, nil
	case <-f.closed:
		return frame.Message{}, errors.New("fake LAN connection closed")
	case <-time.After(3 * time.Second):
		return frame.Message{}, context.DeadlineExceeded
	}
}

func (f *fakeLANFilePeer) SetReadDeadline(time.Time) error { return nil }
func (f *fakeLANFilePeer) Close() error {
	f.closeOnce.Do(func() {
		if f.closed != nil {
			close(f.closed)
		}
	})
	return nil
}

func TestSendFileToLANSendsPreparedChunks(t *testing.T) {
	h := newTestHub(t)
	sender := newIdentity(t)
	peer := newIdentity(t)
	key := bytes.Repeat([]byte{0x41}, 32)
	dev := newDevice(t, h, sender, []*identity.Identity{peer}, key)
	path := filepath.Join(t.TempDir(), "lan-file.bin")
	if err := os.WriteFile(path, []byte("hello from LAN direct"), 0o600); err != nil {
		t.Fatal(err)
	}
	fake := &fakeLANFilePeer{
		t: t, peer: peer, recipient: sender, groupID: h.rt.GroupID(), epoch: h.rt.Epoch(), key: key,
		inbox: make(chan frame.Message, 8),
	}
	oldDial := dialLANFileClient
	defer func() { dialLANFileClient = oldDial }()
	dialLANFileClient = func(context.Context, *identity.Identity, localstore.Peer, string) (lanFileClient, error) {
		return fake, nil
	}
	got, err := dev.svc.SendFileToLAN(context.Background(), path, peer.DeviceID, "192.0.2.9:4433")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, fake.transfer) {
		t.Fatalf("transfer id = %x, want %x", got, fake.transfer)
	}
	if fake.chunks == 0 || fake.chunks != int(fake.chunkCount) {
		t.Fatalf("chunks sent = %d, want %d", fake.chunks, fake.chunkCount)
	}
	record, err := dev.ls.GetTransfer(context.Background(), fake.transfer)
	if err != nil {
		t.Fatal(err)
	}
	if record.State != localstore.TransferDone || record.BytesDone != int64(record.Size) ||
		record.UploadPolicy != "lazy" || record.AcceptedAtMs == 0 {
		t.Fatalf("persisted LAN transfer = %+v", record)
	}
}

func TestCancelTransferCancelsLANFile(t *testing.T) {
	h := newTestHub(t)
	sender := newIdentity(t)
	peer := newIdentity(t)
	key := bytes.Repeat([]byte{0x42}, 32)
	dev := newDevice(t, h, sender, []*identity.Identity{peer}, key)
	path := filepath.Join(t.TempDir(), "cancel-lan.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("cancel me"), 4000), 0o600); err != nil {
		t.Fatal(err)
	}
	fake := &fakeLANFilePeer{
		t: t, peer: peer, recipient: sender, groupID: h.rt.GroupID(), epoch: h.rt.Epoch(), key: key,
		inbox: make(chan frame.Message, 8), holdDone: true, closed: make(chan struct{}),
	}
	oldDial := dialLANFileClient
	defer func() { dialLANFileClient = oldDial }()
	dialLANFileClient = func(context.Context, *identity.Identity, localstore.Peer, string) (lanFileClient, error) {
		return fake, nil
	}
	errCh := make(chan error, 1)
	go func() {
		_, err := dev.svc.SendFileToLAN(context.Background(), path, peer.DeviceID, "192.0.2.9:4433")
		errCh <- err
	}()
	waitFor(t, func() bool { return fake.chunkCount > 0 && fake.chunks == int(fake.chunkCount) }, "all LAN chunks sent")
	if err := dev.svc.CancelTransfer(context.Background(), fake.transfer); err != nil {
		t.Fatalf("CancelTransfer: %v", err)
	}
	select {
	case err := <-errCh:
		if err == nil {
			t.Fatal("LAN send succeeded after cancellation")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("LAN send did not stop after cancellation")
	}
	record, err := dev.ls.GetTransfer(context.Background(), fake.transfer)
	if err != nil {
		t.Fatal(err)
	}
	if record.State != localstore.TransferCancelled {
		t.Fatalf("cancelled LAN transfer state = %d", record.State)
	}
}

package service

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func lanRouteTestDevice(t *testing.T, h *testHub, sender, peer *identity.Identity, key []byte,
	endpoint string, dialErr error, extra ...func(*Options)) (*device, *fakeLANFilePeer) {
	t.Helper()
	addHubMember(t, h, sender, "sender")
	addHubMember(t, h, peer, "peer")
	dev := newDevice(t, h, sender, []*identity.Identity{peer}, key, func(o *Options) {
		o.LANFileEndpoint = func(peerID []byte) string {
			if bytes.Equal(peerID, peer.DeviceID) {
				return endpoint
			}
			return ""
		}
		for _, tweak := range extra {
			tweak(o)
		}
	})
	fake := &fakeLANFilePeer{
		t: t, peer: peer, recipient: sender, groupID: h.rt.GroupID(), epoch: h.rt.Epoch(), key: key,
		inbox: make(chan frame.Message, 8),
	}
	oldDial := dialLANFileClient
	t.Cleanup(func() { dialLANFileClient = oldDial })
	dialLANFileClient = func(context.Context, *identity.Identity, localstore.Peer, string) (lanFileClient, error) {
		if dialErr != nil {
			return nil, dialErr
		}
		return fake, nil
	}
	return dev, fake
}

func TestSharedFileUsesLANFirstAndNeverQueuesHubOffer(t *testing.T) {
	h := newTestHub(t)
	sender, peer := newIdentity(t), newIdentity(t)
	key := bytes.Repeat([]byte{0x51}, 32)
	dev, fake := lanRouteTestDevice(t, h, sender, peer, key, "192.0.2.10:4433", nil)
	stop := startService(t, dev.svc)
	defer stop()
	waitConnected(t, dev.svc)
	path := filepath.Join(t.TempDir(), "lan-first.bin")
	if err := os.WriteFile(path, []byte("lan first shared file"), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := dev.svc.SendFile(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(tid, fake.transfer) {
		t.Fatalf("transfer id = %x, fake saw %x", tid, fake.transfer)
	}
	row, err := dev.ls.GetTransfer(context.Background(), tid)
	if err != nil {
		t.Fatal(err)
	}
	if row.State != localstore.TransferDone || row.BytesDone != int64(row.Size) {
		t.Fatalf("LAN transfer row = %+v", row)
	}
	target, err := dev.ls.GetFileTarget(context.Background(), tid, peer.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if target.State != localstore.FileTargetDelivered || target.Route != "lan" ||
		target.RouteEpoch != 1 || target.RetryCount != 0 {
		t.Fatalf("LAN target = %+v", target)
	}
	out, err := dev.ls.ListOutbox(context.Background(), "file", 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 0 {
		t.Fatalf("LAN success still queued %d hub FileOffers", len(out))
	}
	if usage, err := h.chunks.UsageBytes(); err != nil || usage != 0 {
		t.Fatalf("LAN success uploaded %d bytes to hub CAS, %v", usage, err)
	}
}

func TestSharedLANFailureFallsBackToHubWithSameTransfer(t *testing.T) {
	h := newTestHub(t)
	sender, peer := newIdentity(t), newIdentity(t)
	key := bytes.Repeat([]byte{0x52}, 32)
	dev, _ := lanRouteTestDevice(t, h, sender, peer, key, "192.0.2.10:4433", errors.New("dial failed"))
	stop := startService(t, dev.svc)
	defer stop()
	waitConnected(t, dev.svc)
	path := filepath.Join(t.TempDir(), "fallback.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("fallback"), 2000), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := dev.svc.SendFile(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	target, err := dev.ls.GetFileTarget(context.Background(), tid, peer.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if target.State != localstore.FileTargetSending || target.Route != "hub" ||
		target.RouteEpoch != 2 || target.RetryCount != 1 || target.Reason != "" {
		t.Fatalf("hub fallback target = %+v", target)
	}
	out, err := dev.ls.ListOutbox(context.Background(), "file", 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 1 {
		t.Fatalf("fallback FileOffers = %+v", out)
	}
	env, derr := envelope.Decode(out[0].Payload)
	if derr != nil || !bytes.Equal(env.ThreadID, tid) {
		t.Fatalf("fallback envelope thread = %x, want %x (%v)", env.ThreadID, tid, derr)
	}
	// The offer queued on hub is the same transfer and carries the same file
	// key/content identity as the prepared LAN attempt.
	row, err := dev.ls.GetTransfer(context.Background(), tid)
	if err != nil || row.State != localstore.TransferActive {
		t.Fatalf("fallback transfer row = %+v, %v", row, err)
	}
}

func TestSharedLANExplicitRejectDoesNotFallBackToHub(t *testing.T) {
	h := newTestHub(t)
	sender, peer := newIdentity(t), newIdentity(t)
	key := bytes.Repeat([]byte{0x53}, 32)
	dev, fake := lanRouteTestDevice(t, h, sender, peer, key, "192.0.2.10:4433", nil)
	fake.reject = true
	stop := startService(t, dev.svc)
	defer stop()
	waitConnected(t, dev.svc)
	path := filepath.Join(t.TempDir(), "rejected.bin")
	if err := os.WriteFile(path, []byte("reject me"), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := dev.svc.SendFile(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	target, err := dev.ls.GetFileTarget(context.Background(), tid, peer.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if target.State != localstore.FileTargetRejected || target.RouteEpoch != 1 || target.RetryCount != 0 {
		t.Fatalf("rejected LAN target = %+v", target)
	}
	out, err := dev.ls.ListOutbox(context.Background(), "file", 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 0 {
		t.Fatalf("FileAccept(false) fell back to hub: %+v", out)
	}
}

func TestSharedFileWithoutHubStaysPendingAndResumesOnConnect(t *testing.T) {
	h := newTestHub(t)
	sender, peer := newIdentity(t), newIdentity(t)
	key := bytes.Repeat([]byte{0x54}, 32)
	dev, _ := lanRouteTestDevice(t, h, sender, peer, key, "", nil)
	path := filepath.Join(t.TempDir(), "offline.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("offline"), 1000), 0o600); err != nil {
		t.Fatal(err)
	}
	// The hub client is intentionally not started yet. Offline is a wait
	// state, not a send failure: the item/targets must be durable before any
	// Offer can be emitted on reconnect.
	tid, err := dev.svc.SendFile(context.Background(), path)
	if err != nil {
		t.Fatalf("queue while hub offline: %v", err)
	}
	target, err := dev.ls.GetFileTarget(context.Background(), tid, peer.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if target.State.Terminal() || target.Route != "hub" || target.LastError != "hub_offline" ||
		target.NextTryMs == 0 || target.RetryCount != 0 {
		t.Fatalf("offline target = %+v", target)
	}
	stop := startService(t, dev.svc)
	defer stop()
	waitConnected(t, dev.svc)
	waitFor(t, func() bool {
		out, listErr := dev.ls.ListOutbox(context.Background(), "file", 20)
		return listErr == nil && len(out) == 1
	}, "offline file offer to resume after reconnect")
}

func TestSlidingTTLExpiresNonTerminalTargetAsFailedExpired(t *testing.T) {
	h := newTestHub(t)
	sender, peer := newIdentity(t), newIdentity(t)
	key := bytes.Repeat([]byte{0x55}, 32)
	dev, _ := lanRouteTestDevice(t, h, sender, peer, key, "", nil)
	// Inject short TTL through the shared option used by desktop config.
	dev.svc.fileTargetTTL = 10 * time.Millisecond
	path := filepath.Join(t.TempDir(), "expired.bin")
	if err := os.WriteFile(path, []byte("expire me"), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := dev.svc.SendFile(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(20 * time.Millisecond)
	dev.svc.expireStaleFileTargets(context.Background())
	target, err := dev.ls.GetFileTarget(context.Background(), tid, peer.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if target.State != localstore.FileTargetFailed || target.Reason != "expired" ||
		target.NextTryMs != 0 {
		t.Fatalf("expired target = %+v", target)
	}
	row, err := dev.ls.GetTransfer(context.Background(), tid)
	if err != nil || row.State != localstore.TransferFailed || row.Error != "expired" {
		t.Fatalf("expired transfer = %+v, %v", row, err)
	}
}

func TestReceiverRejectsFileOfferWhenSpoolCannotAdmit(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	sender, receiver := newIdentity(t), newIdentity(t)
	addHubMember(t, h, sender, "sender")
	addHubMember(t, h, receiver, "receiver")
	key := bytes.Repeat([]byte{0x56}, 32)
	a := newDevice(t, h, sender, []*identity.Identity{receiver}, key)
	b := newDevice(t, h, receiver, []*identity.Identity{sender}, key, func(o *Options) {
		o.SpoolCanAdmit = func(int64) bool { return false }
	})
	stopA, stopB := startService(t, a.svc), startService(t, b.svc)
	defer stopA()
	defer stopB()
	waitConnected(t, a.svc)
	waitConnected(t, b.svc)
	waitFor(t, func() bool {
		pa, paErr := a.ls.ListPeers(ctx, false)
		pb, pbErr := b.ls.ListPeers(ctx, false)
		return paErr == nil && pbErr == nil && len(pa) == 1 && len(pb) == 1
	}, "both peers to learn identities")
	path := filepath.Join(t.TempDir(), "quota.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("quota"), 1000), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := a.svc.SendFile(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		target, getErr := a.ls.GetFileTarget(ctx, tid, receiver.DeviceID)
		return getErr == nil && target.State == localstore.FileTargetFailed &&
			target.Reason == "storage_full"
	}, "receiver storage_full rejection to reach sender ledger")
	if entries, readErr := os.ReadDir(b.downloads); readErr != nil || len(entries) != 0 {
		t.Fatalf("receiver downloaded a file after rejecting for storage: %v, %v", entries, readErr)
	}
}

func TestLANDisconnectMidFileFallsBackWithSameTransfer(t *testing.T) {
	h := newTestHub(t)
	sender, peer := newIdentity(t), newIdentity(t)
	key := bytes.Repeat([]byte{0x57}, 32)
	dev, fake := lanRouteTestDevice(t, h, sender, peer, key, "192.0.2.10:4433", nil, func(o *Options) {
		o.UploadPolicy = "lazy"
		o.FileRetryInterval = 20 * time.Millisecond
	})
	fake.failAfter = 1
	stop := startService(t, dev.svc)
	defer stop()
	waitConnected(t, dev.svc)
	path := filepath.Join(t.TempDir(), "midstream.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("midstream"), 100_000), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := dev.svc.SendFile(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	target, err := dev.ls.GetFileTarget(context.Background(), tid, peer.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if target.State.Terminal() || target.Route != "hub" || target.RouteEpoch != 2 ||
		target.RetryCount != 1 || target.LastError != "lan_stream_interrupted" {
		t.Fatalf("midstream fallback target = %+v", target)
	}
	if fake.chunks != 1 {
		t.Fatalf("LAN chunks before disconnect = %d, want 1", fake.chunks)
	}
	out, err := dev.ls.ListOutbox(context.Background(), "file", 20)
	if err != nil || len(out) != 1 {
		t.Fatalf("midstream fallback FileOffers = %d, %v", len(out), err)
	}
	env, err := envelope.Decode(out[0].Payload)
	if err != nil || !bytes.Equal(env.ThreadID, tid) {
		t.Fatalf("midstream fallback envelope thread = %x, want %x (%v)", env.ThreadID, tid, err)
	}
	row, err := dev.ls.GetTransfer(context.Background(), tid)
	if err != nil || row.State != localstore.TransferActive {
		t.Fatalf("midstream fallback transfer = %+v, %v", row, err)
	}
	if row.AcceptedAtMs != 0 {
		t.Fatalf("LAN accepted marker leaked into hub fallback: %+v", row)
	}
	// No hub target has accepted yet, so the lazy ticker must not upload.
	time.Sleep(120 * time.Millisecond)
	if usage, err := h.chunks.UsageBytes(); err != nil || usage != 0 {
		t.Fatalf("midstream hub fallback uploaded before hub FileAccept: %d, %v", usage, err)
	}
}

func TestLANFileCancelRejectedStopsSendingImmediately(t *testing.T) {
	h := newTestHub(t)
	sender, peer := newIdentity(t), newIdentity(t)
	key := bytes.Repeat([]byte{0x58}, 32)
	dev, fake := lanRouteTestDevice(t, h, sender, peer, key, "192.0.2.10:4433", nil)
	fake.holdDone = true
	fake.afterChunk = func(index int) {
		if index != 1 {
			return
		}
		_ = dev.svc.handleFileCancel(context.Background(), envelope.Envelope{
			Header: envelope.Header{Sender: append([]byte(nil), peer.DeviceID...)},
		}, transfer.FileCancel{
			TransferID: append([]byte(nil), fake.transfer...), Reason: transfer.CancelRejected,
		})
	}
	stop := startService(t, dev.svc)
	defer stop()
	waitConnected(t, dev.svc)
	path := filepath.Join(t.TempDir(), "rejected-midstream.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("rejected"), 150_000), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := dev.svc.SendFile(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	target, err := dev.ls.GetFileTarget(context.Background(), tid, peer.DeviceID)
	if err != nil || target.State != localstore.FileTargetRejected || target.Reason != "recipient_declined" {
		t.Fatalf("rejected LAN target = %+v, %v", target, err)
	}
	if fake.chunks != 1 {
		t.Fatalf("LAN chunks sent after FileCancel(Rejected) = %d, want 1", fake.chunks)
	}
	row, err := dev.ls.GetTransfer(context.Background(), tid)
	if err != nil || row.State != localstore.TransferRejected {
		t.Fatalf("rejected LAN transfer = %+v, %v", row, err)
	}
}

func TestLANFileCancelBeforeAcceptIsTerminalNotHubFallback(t *testing.T) {
	h := newTestHub(t)
	sender, peer := newIdentity(t), newIdentity(t)
	key := bytes.Repeat([]byte{0x5b}, 32)
	dev, fake := lanRouteTestDevice(t, h, sender, peer, key, "192.0.2.10:4433", nil)
	fake.cancelOnOffer = true
	stop := startService(t, dev.svc)
	defer stop()
	waitConnected(t, dev.svc)
	path := filepath.Join(t.TempDir(), "declined-lan.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("declined"), 2000), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := dev.svc.SendFile(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	target, err := dev.ls.GetFileTarget(context.Background(), tid, peer.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if target.State != localstore.FileTargetRejected || target.Reason != "recipient_declined" ||
		target.RetryCount != 0 || target.RouteEpoch != 1 {
		t.Fatalf("declined LAN target = %+v", target)
	}
	if fake.chunks != 0 {
		t.Fatalf("chunks sent after FileCancel(Rejected) before accept = %d", fake.chunks)
	}
	out, err := dev.ls.ListOutbox(context.Background(), "file", 20)
	if err != nil || len(out) != 0 {
		t.Fatalf("hub fallback after FileCancel(Rejected) = %d, %v", len(out), err)
	}
	row, err := dev.ls.GetTransfer(context.Background(), tid)
	if err != nil || row.State != localstore.TransferRejected {
		t.Fatalf("declined LAN transfer row = %+v, %v", row, err)
	}
}

func TestLANFileCancelWhileStreamingStopsImmediately(t *testing.T) {
	h := newTestHub(t)
	sender, peer := newIdentity(t), newIdentity(t)
	key := bytes.Repeat([]byte{0x5c}, 32)
	dev, fake := lanRouteTestDevice(t, h, sender, peer, key, "192.0.2.10:4433", nil)
	fake.holdDone = true
	fake.afterChunk = func(index int) {
		if index == 1 {
			fake.sendCancel(transfer.CancelRejected)
		}
	}
	stop := startService(t, dev.svc)
	defer stop()
	waitConnected(t, dev.svc)
	path := filepath.Join(t.TempDir(), "declined-midstream.bin")
	if err := os.WriteFile(path, bytes.Repeat([]byte("declined"), 100_000), 0o600); err != nil {
		t.Fatal(err)
	}
	tid, err := dev.svc.SendFile(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	target, err := dev.ls.GetFileTarget(context.Background(), tid, peer.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if target.State != localstore.FileTargetRejected || target.Reason != "recipient_declined" ||
		target.RetryCount != 0 {
		t.Fatalf("midstream declined LAN target = %+v", target)
	}
	if fake.chunks >= int(fake.chunkCount) {
		t.Fatalf("sender wrote every chunk after FileCancel(Rejected): %d/%d", fake.chunks, fake.chunkCount)
	}
	out, err := dev.ls.ListOutbox(context.Background(), "file", 20)
	if err != nil || len(out) != 0 {
		t.Fatalf("hub fallback after midstream FileCancel(Rejected) = %d, %v", len(out), err)
	}
	row, err := dev.ls.GetTransfer(context.Background(), tid)
	if err != nil || row.State != localstore.TransferRejected {
		t.Fatalf("midstream declined LAN transfer row = %+v, %v", row, err)
	}
}

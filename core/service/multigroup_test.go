package service

import (
	"bytes"
	"context"
	"encoding/hex"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/filelist"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/protocol"
	clipsync "github.com/liaozzzzzz/necto/core/sync"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func addPairGroup(t *testing.T, st *localstore.Store, groupID, key []byte, a, b *identity.Identity) {
	t.Helper()
	ctx := context.Background()
	if err := st.UpsertGroup(ctx, localstore.Group{GroupID: groupID,
		Kind: localstore.GroupLocalPair, State: localstore.GroupActive, CreatedAtMs: 1}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []*identity.Identity{a, b} {
		if err := st.UpsertMember(ctx, localstore.Peer{
			DeviceID: id.DeviceID, GroupID: groupID, Name: "peer", Platform: 2,
			IDPub: id.Ed25519Public, XPub: id.X25519Public, JoinedAtMs: 1,
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFanOutItemStateAcrossFakeGroups(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	sharedKey := bytes.Repeat([]byte{0x4a}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, sharedKey)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, sharedKey)

	localGroup := bytes.Repeat([]byte{0x71}, 16)
	localKey := bytes.Repeat([]byte{0x6b}, 32)
	addPairGroup(t, a.ls, localGroup, localKey, aID, bID)
	addPairGroup(t, b.ls, localGroup, localKey, aID, bID)
	// Replace the single-group ring with per-group keys.
	for _, d := range []*device{a, b} {
		d.svc.keys = GroupKeyRing{
			hex.EncodeToString(h.rt.GroupID()): {h.rt.Epoch(): sharedKey},
			hex.EncodeToString(localGroup):     {1: localKey},
		}
		if err := d.svc.refreshGroups(ctx); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := a.svc.keys.GroupKey(h.rt.GroupID(), h.rt.Epoch()); err != nil {
		t.Fatalf("shared key: %v", err)
	}
	if _, err := a.svc.keys.GroupKey(localGroup, 1); err != nil {
		t.Fatalf("local key: %v", err)
	}
	t.Logf("groups: %d", len(a.svc.activeGroupContexts()))
	for _, gc := range a.svc.activeGroupContexts() {
		t.Logf("group %x kind=%d members=%d epoch=%d", gc.ID, gc.Kind, len(gc.Members), gc.Epoch)
	}
	ev, err := a.svc.PublishText(ctx, "fan out to both groups")
	if err != nil {
		t.Fatal(err)
	}
	if ev.OriginID == "" {
		t.Fatal("local event has no origin_id")
	}
	out, err := a.ls.ListOutbox(ctx, "clip", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 2 {
		all, _ := a.ls.ListOutbox(ctx, "", 10)
		t.Fatalf("outbox copies = %d, want 2 (one per group); all=%+v", len(out), all)
	}
	seenGroups := map[string]bool{}
	for _, row := range out {
		seenGroups[string(row.GroupID)] = true
		env, err := envelope.Decode(row.Payload)
		if err != nil {
			t.Fatal(err)
		}
		key := sharedKey
		otherKey := localKey
		if bytes.Equal(row.GroupID, localGroup) {
			key, otherKey = localKey, sharedKey
		}
		if _, err := env.Open(key, aID.Ed25519Public); err != nil {
			t.Fatalf("copy does not open under its own group key: %v", err)
		}
		if _, err := env.Open(otherKey, aID.Ed25519Public); err == nil {
			t.Fatal("copy opened under another group's key")
		}
	}
	if !seenGroups[string(h.rt.GroupID())] || !seenGroups[string(localGroup)] {
		t.Fatalf("outbox groups = %v", seenGroups)
	}
	item, err := a.ls.GetItem(ctx, aID.DeviceID, eventOriginID(ev))
	if err != nil {
		t.Fatal(err)
	}
	if len(item.Groups) != 2 {
		t.Fatalf("sender item groups = %x, want 2", item.Groups)
	}

	// Deliver both copies to B. Only one item/event/clipboard write may result.
	client := &countingHubClient{}
	for _, row := range out {
		if err := b.svc.handleEnvelope(ctx, client, row.Payload); err != nil {
			t.Fatalf("handle copy: %v", err)
		}
	}
	events, err := b.ls.List(ctx, localstore.HistoryQuery{})
	if err != nil || len(events) != 1 {
		t.Fatalf("receiver history = %+v, %v", events, err)
	}
	if got := <-b.applied; got != "fan out to both groups" {
		t.Fatalf("applied = %q", got)
	}
	select {
	case extra := <-b.applied:
		t.Fatalf("second group copy re-applied clipboard: %q", extra)
	default:
	}
	itemB, err := b.ls.GetItem(ctx, aID.DeviceID, eventOriginID(ev))
	if err != nil {
		t.Fatal(err)
	}
	if len(itemB.Groups) != 2 {
		t.Fatalf("receiver item groups = %x, want 2", itemB.Groups)
	}

	// Pin on B fans the same action_id out to both groups.
	if _, err := b.svc.SetPinned(ctx, ev.ID, true); err != nil {
		t.Fatal(err)
	}
	states, err := b.ls.ListOutbox(ctx, "item_state", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(states) != 2 {
		t.Fatalf("ItemState copies = %d, want 2", len(states))
	}
	// The first arriving state must apply, the second (same action_id via the
	// other group) must be a no-op.
	for _, row := range states {
		if err := a.svc.handleEnvelope(ctx, client, row.Payload); err != nil {
			t.Fatalf("handle state: %v", err)
		}
	}
	got, err := a.ls.GetEvent(ctx, ev.ID)
	if err != nil || !got.Pinned {
		t.Fatalf("sender pin state = %+v, %v", got, err)
	}
}

func TestSharedPlusTwoLocalGroupsThreeDevices(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID, cID := newIdentity(t), newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	addHubMember(t, h, cID, "C")
	sharedKey := bytes.Repeat([]byte{0x4d}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID, cID}, sharedKey)
	b := newDevice(t, h, bID, []*identity.Identity{aID, cID}, sharedKey)
	c := newDevice(t, h, cID, []*identity.Identity{aID, bID}, sharedKey)

	abGroup := bytes.Repeat([]byte{0x61}, 16)
	acGroup := bytes.Repeat([]byte{0x62}, 16)
	abKey := bytes.Repeat([]byte{0x6b}, 32)
	acKey := bytes.Repeat([]byte{0x6c}, 32)
	addPairGroup(t, a.ls, abGroup, abKey, aID, bID)
	addPairGroup(t, b.ls, abGroup, abKey, aID, bID)
	addPairGroup(t, a.ls, acGroup, acKey, aID, cID)
	addPairGroup(t, c.ls, acGroup, acKey, aID, cID)
	for _, d := range []*device{a, b, c} {
		d.svc.keys = GroupKeyRing{
			hex.EncodeToString(h.rt.GroupID()): {h.rt.Epoch(): sharedKey},
			hex.EncodeToString(abGroup):        {1: abKey},
			hex.EncodeToString(acGroup):        {1: acKey},
		}
		if err := d.svc.refreshGroups(ctx); err != nil {
			t.Fatal(err)
		}
	}

	ev, err := a.svc.PublishText(ctx, "one shared and two local groups")
	if err != nil {
		t.Fatal(err)
	}
	out, err := a.ls.ListOutbox(ctx, "clip", 20)
	if err != nil || len(out) != 3 {
		t.Fatalf("clip outbox copies = %d, err=%v; want one per group", len(out), err)
	}
	byGroup := make(map[string][]byte, len(out))
	for _, row := range out {
		byGroup[string(row.GroupID)] = row.Payload
	}
	var wg sync.WaitGroup
	errs := make(chan error, 4)
	deliver := func(d *device, payload []byte) {
		defer wg.Done()
		errs <- d.svc.handleEnvelope(ctx, &countingHubClient{}, payload)
	}
	for _, groupID := range [][]byte{abGroup, acGroup, h.rt.GroupID()} {
		payload := byGroup[string(groupID)]
		if payload == nil {
			t.Fatalf("missing clip copy for group %x", groupID)
		}
		switch {
		case bytes.Equal(groupID, abGroup):
			wg.Add(1)
			go deliver(b, payload)
		case bytes.Equal(groupID, acGroup):
			wg.Add(1)
			go deliver(c, payload)
		default:
			for _, d := range []*device{b, c} {
				wg.Add(1)
				go deliver(d, payload)
			}
		}
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	for name, d := range map[string]*device{"B": b, "C": c} {
		events, err := d.ls.List(ctx, localstore.HistoryQuery{Limit: 10})
		if err != nil || len(events) != 1 {
			t.Fatalf("%s history = %d, %v; want one deduped item", name, len(events), err)
		}
		if got := <-d.applied; got != "one shared and two local groups" {
			t.Fatalf("%s applied = %q", name, got)
		}
		select {
		case extra := <-d.applied:
			t.Fatalf("%s applied the item twice: %q", name, extra)
		default:
		}
		item, err := d.ls.GetItem(ctx, aID.DeviceID, eventOriginID(ev))
		if err != nil {
			t.Fatal(err)
		}
		if len(item.Groups) != 2 {
			t.Fatalf("%s item groups = %x, want shared + its local group", name, item.Groups)
		}
	}
}

func TestContentMismatchRejectedAndTombstoneNoResurrect(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	key := bytes.Repeat([]byte{0x4b}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, key)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, key)

	ev, err := a.svc.PublishText(ctx, "original")
	if err != nil {
		t.Fatal(err)
	}
	out, _ := a.ls.ListOutbox(ctx, "clip", 10)
	client := &countingHubClient{}
	if err := b.svc.handleEnvelope(ctx, client, out[0].Payload); err != nil {
		t.Fatal(err)
	}
	if err := b.svc.DeleteClipboardEvent(ctx, ev.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := b.ls.GetEvent(ctx, ev.ID); err == nil {
		t.Fatal("deleted event still visible")
	}
	// A late copy of the same item must not resurrect the history row.
	if err := b.svc.handleEnvelope(ctx, client, out[0].Payload); err != nil {
		t.Fatal(err)
	}
	if _, err := b.ls.GetEvent(ctx, ev.ID); err == nil {
		t.Fatal("late copy resurrected deleted event")
	}
	// A conflicting content_id for the same origin_id is rejected without
	// overwriting the item.
	originID := eventOriginID(ev)
	before, err := b.ls.GetItem(ctx, aID.DeviceID, originID)
	if err != nil {
		t.Fatalf("item gone after delete: %v", err)
	}
	nowMs := a.svc.now().UnixMilli()
	mismatch, err := clipsync.NewTextClipPut(aID.DeviceID, bytes.Repeat([]byte{0x91}, 16),
		[]byte("different content"), nowMs, clipsync.TextClipOptions{OriginID: originID, Seq: 90})
	if err != nil {
		t.Fatal(err)
	}
	body, err := mismatch.Encode()
	if err != nil {
		t.Fatal(err)
	}
	msgID, err := ids.NewMsgID(nowMs)
	if err != nil {
		t.Fatal(err)
	}
	mismatchEnv, err := envelope.SealCBOR(envelope.Header{
		Version: envelope.Version, GroupID: h.rt.GroupID(), Epoch: h.rt.Epoch(),
		Sender: aID.DeviceID, MsgID: msgID, SentAtMs: nowMs, TTLMs: 0,
		Recipients: [][]byte{bID.DeviceID}, BodyType: protocol.MsgClipPut,
	}, key, aID.Ed25519Private, body, a.svc.random)
	if err != nil {
		t.Fatal(err)
	}
	payload, err := mismatchEnv.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if err := b.svc.handleEnvelope(ctx, client, payload); err != nil {
		t.Fatal(err)
	}
	after, err := b.ls.GetItem(ctx, aID.DeviceID, originID)
	if err != nil || !bytes.Equal(before.ContentID, after.ContentID) {
		t.Fatalf("conflicting copy changed item: before=%x after=%x err=%v",
			before.ContentID, after.ContentID, err)
	}
}

func TestLocalPairCreateFanOutAndLeave(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	st, err := localstore.Open(ctx, root+"/necto.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	aID, bID := newIdentity(t), newIdentity(t)
	keys := GroupKeyRing{}
	svc, err := New(ctx, Options{
		Store: st, Identity: aID, Keys: keys,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()
	g, err := svc.CreateLocalGroup(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if g.Kind != localstore.GroupLocalPair || g.State != localstore.GroupPending {
		t.Fatalf("local group = %+v", g)
	}
	if _, err := keys.GroupKey(g.GroupID, 1); err != nil {
		t.Fatalf("local group key not installed: %v", err)
	}
	if err := st.UpsertMember(ctx, localstore.Peer{
		DeviceID: bID.DeviceID, GroupID: g.GroupID, Name: "B", Platform: 2,
		IDPub: bID.Ed25519Public, XPub: bID.X25519Public, JoinedAtMs: 2,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetGroupState(ctx, g.GroupID, localstore.GroupActive); err != nil {
		t.Fatal(err)
	}
	if err := svc.refreshGroups(ctx); err != nil {
		t.Fatal(err)
	}
	ev, err := svc.PublishText(ctx, "local only publish")
	if err != nil {
		t.Fatal(err)
	}
	out, err := st.ListOutbox(ctx, "clip", 10)
	if err != nil || len(out) != 1 || !bytes.Equal(out[0].GroupID, g.GroupID) {
		t.Fatalf("local outbox = %+v, %v", out, err)
	}
	item, err := st.GetItem(ctx, aID.DeviceID, eventOriginID(ev))
	if err != nil || len(item.Groups) != 1 || !bytes.Equal(item.Groups[0], g.GroupID) {
		t.Fatalf("item groups = %+v, %v", item.Groups, err)
	}
	if err := svc.LeaveLocalGroup(ctx, g.GroupID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetGroup(ctx, g.GroupID); err == nil {
		t.Fatal("group still present after leave")
	}
	if _, err := st.ListOutbox(ctx, "clip", 10); err != nil {
		t.Fatal(err)
	}
	if left, _ := st.ListOutbox(ctx, "clip", 10); len(left) != 0 {
		t.Fatalf("outbox after leave = %+v", left)
	}
	if _, ok := svc.groupContext(g.GroupID); ok {
		t.Fatal("group context still active after leave")
	}
}

func TestFileFanOutAcrossGroups(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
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
	stopA := startService(t, a.svc)
	defer stopA()
	waitConnected(t, a.svc)
	src := filepath.Join(t.TempDir(), "multi-group.bin")
	data := make([]byte, 300<<10)
	for i := range data {
		data[i] = byte(i*7 + i/101)
	}
	if err := os.WriteFile(src, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.svc.SendFile(ctx, src); err != nil {
		t.Fatal(err)
	}
	out, err := a.ls.ListOutbox(ctx, "file", 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 2 {
		t.Fatalf("file outbox copies = %d, want 2", len(out))
	}
	originIDs := map[string]bool{}
	transferIDs := map[string]bool{}
	groupsSeen := map[string]bool{}
	fileKeys := map[string]bool{}
	chunkIDs := map[string]bool{}
	chunkCounts := map[int]bool{}
	for _, row := range out {
		groupsSeen[string(row.GroupID)] = true
		env, err := envelope.Decode(row.Payload)
		if err != nil {
			t.Fatal(err)
		}
		key := sharedKey
		if bytes.Equal(row.GroupID, localGroup) {
			key = localKey
		}
		opened, err := env.Open(key, aID.Ed25519Public)
		if err != nil {
			t.Fatalf("file copy does not open under its group key: %v", err)
		}
		offer, err := transfer.DecodeFileOffer(opened.MsgBytes)
		if err != nil {
			t.Fatal(err)
		}
		if len(offer.OriginID) != 16 {
			t.Fatalf("file offer lacks origin_id: %+v", offer)
		}
		if len(offer.FileKey) != 32 || len(offer.ContentID) != 32 {
			t.Fatalf("v2 file offer lacks file_key/content_id: %+v", offer)
		}
		fileKeys[string(offer.FileKey)] = true
		m, err := manifest.Decode(offer.Manifest)
		if err != nil {
			t.Fatal(err)
		}
		chunkCounts[len(m.Chunks)] = true
		for _, ref := range m.Chunks {
			chunkIDs[string(ref.ChunkID)] = true
		}
		originIDs[string(offer.OriginID)] = true
		transferIDs[string(offer.TransferID)] = true
	}
	if len(originIDs) != 1 {
		t.Fatalf("file copies share origin_id = %v", originIDs)
	}
	if len(transferIDs) != 2 {
		t.Fatalf("file copies have distinct transfer ids = %d, want 2", len(transferIDs))
	}
	if len(fileKeys) != 1 {
		t.Fatalf("file copies share file_key = %d values, want 1", len(fileKeys))
	}
	if len(chunkCounts) != 1 {
		t.Fatalf("group copies have different chunk counts: %v", chunkCounts)
	}
	for count := range chunkCounts {
		if len(chunkIDs) != count {
			t.Fatalf("shared chunk ids = %d, want one set of %d", len(chunkIDs), count)
		}
	}
	if !groupsSeen[string(h.rt.GroupID())] || !groupsSeen[string(localGroup)] {
		t.Fatalf("file outbox groups = %v", groupsSeen)
	}
	var origin []byte
	for id := range originIDs {
		origin = []byte(id)
	}
	item, err := a.ls.GetItem(ctx, aID.DeviceID, origin)
	if err != nil {
		t.Fatal(err)
	}
	if len(item.Groups) != 2 {
		t.Fatalf("file item groups = %d, want 2", len(item.Groups))
	}
	rows, err := a.ls.ListTransfers(ctx, true, 10)
	if err != nil || len(rows) != 2 {
		t.Fatalf("outgoing transfer rows = %d, %v", len(rows), err)
	}
	for _, row := range rows {
		if !bytes.Equal(row.OriginID, origin) || len(row.GroupID) != 16 {
			t.Fatalf("outgoing transfer missing group/origin: %+v", row)
		}
		for key := range fileKeys {
			if bytes.Contains(row.Offer, []byte(key)) {
				t.Fatal("plaintext transfer row contains the file_key")
			}
		}
	}
	// Deliver both offers to B. The first copy creates one transfer and one
	// item; the second copy only adds its group id and must not create a
	// second download/history row.
	client := &countingHubClient{}
	for _, row := range out {
		if err := b.svc.handleEnvelope(ctx, client, row.Payload); err != nil {
			t.Fatalf("deliver file offer: %v", err)
		}
	}
	incoming, err := b.ls.ListTransfers(ctx, true, 10)
	if err != nil {
		t.Fatal(err)
	}
	inCount := 0
	for _, row := range incoming {
		if row.Direction == localstore.TransferIn {
			inCount++
		}
	}
	if inCount != 1 {
		t.Fatalf("receiver incoming transfer rows = %d, want 1", inCount)
	}
	itemB, err := b.ls.GetItem(ctx, aID.DeviceID, origin)
	if err != nil {
		t.Fatal(err)
	}
	if len(itemB.Groups) != 2 {
		t.Fatalf("receiver file item groups = %d, want 2", len(itemB.Groups))
	}
}

func TestLargeClipboardBlobUsesGroupSpecificManifests(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	aID, bID := newIdentity(t), newIdentity(t)
	addHubMember(t, h, aID, "A")
	addHubMember(t, h, bID, "B")
	sharedKey := bytes.Repeat([]byte{0x4a}, 32)
	a := newDevice(t, h, aID, []*identity.Identity{bID}, sharedKey)
	b := newDevice(t, h, bID, []*identity.Identity{aID}, sharedKey)
	localGroup := bytes.Repeat([]byte{0x73}, 16)
	localKey := bytes.Repeat([]byte{0x6d}, 32)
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
	payload := bytes.Repeat([]byte("group-specific large clipboard"), 20_000)
	ev, err := a.ls.InsertContent(ctx, int(protocol.KindText), payload, "large text", 1_700_000_000_000)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.svc.PublishCapturedClip(ctx, ev, CapturedClip{Kind: protocol.KindText, Payload: payload}); err != nil {
		t.Fatal(err)
	}
	out, err := a.ls.ListOutbox(ctx, "clip", 10)
	if err != nil || len(out) != 2 {
		t.Fatalf("large clip outbox copies = %d, %v", len(out), err)
	}
	contentIDs := map[string]bool{}
	transferIDs := map[string]bool{}
	for _, row := range out {
		key := sharedKey
		if bytes.Equal(row.GroupID, localGroup) {
			key = localKey
		}
		env, err := envelope.Decode(row.Payload)
		if err != nil {
			t.Fatal(err)
		}
		clip, err := clipsync.OpenClipPut(env, key, aID.Ed25519Public)
		if err != nil {
			t.Fatalf("large clip does not open under its own group key: %v", err)
		}
		if clip.Blob == nil {
			t.Fatal("large clip has no group manifest")
		}
		list, err := filelist.Decode(clip.Blob.Inline)
		if err != nil || len(list.Entries) != 1 {
			t.Fatalf("group manifest = %+v, %v", list, err)
		}
		contentIDs[string(clip.ContentID)] = true
		transferIDs[string(list.Entries[0].TransferID)] = true
	}
	if len(contentIDs) != 1 {
		t.Fatalf("group copies have different content ids: %v", contentIDs)
	}
	if len(transferIDs) != 2 {
		t.Fatalf("group copies reused chunk/transfer ids: %v", transferIDs)
	}
}

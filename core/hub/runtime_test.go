package hub

import (
	"bytes"
	"context"
	"errors"
	"io"
	"path/filepath"
	"testing"

	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/store"
)

type failingReader struct{ t *testing.T }

func (r failingReader) Read([]byte) (int, error) {
	r.t.Fatal("random reader was used when existing persisted state should have been reused")
	return 0, io.EOF
}

func openHubFixture(t *testing.T) (*store.Store, *keystore.Store, string) {
	t.Helper()
	root := t.TempDir()
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(root, "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	ks, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ks.Close() })
	return st, ks, root
}

func TestOpenFreshAndRestartStable(t *testing.T) {
	st, ks, _ := openHubFixture(t)
	ctx := context.Background()
	random := bytes.NewReader(bytes.Repeat([]byte{7}, 256))
	r, err := Open(ctx, Options{Store: st, KeyStore: ks, Rand: random})
	if err != nil {
		t.Fatal(err)
	}
	deviceID := r.DeviceID()
	groupID := r.GroupID()
	if len(deviceID) != 16 || len(groupID) != 16 || bytes.Equal(groupID, make([]byte, 16)) {
		t.Fatalf("fresh ids: device=%x group=%x", deviceID, groupID)
	}
	if r.Epoch() != 1 || r.MinAcceptedEpoch() != 1 {
		t.Fatalf("fresh epochs = %d/%d, want 1/1", r.Epoch(), r.MinAcceptedEpoch())
	}
	if err := r.Identity().Validate(); err != nil {
		t.Fatalf("generated NAS identity invalid: %v", err)
	}
	// The NAS must not receive or persist a content-layer group_key.
	keys, err := ks.LoadGroupKeys(ctx, groupID)
	if err != nil || len(keys) != 0 {
		t.Fatalf("fresh NAS holds %d group keys, want none (%v)", len(keys), err)
	}
	// PeerLookup must not offer the server's own key as a member.
	if _, err := r.PeerLookup(ctx)(deviceID); !errors.Is(err, handshake.ErrUnknownPeer) {
		t.Fatalf("own id lookup error = %v, want handshake.ErrUnknownPeer", err)
	}

	if err := r.Close(); err != nil {
		t.Fatal(err)
	}

	ks2, err := keystore.Open(ctx, filepath.Join(filepath.Dir(ks.Path()), "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(filepath.Dir(ks.Path()), "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	defer ks2.Close()
	r2, err := Open(ctx, Options{Store: st, KeyStore: ks2, Rand: failingReader{t}})
	if err != nil {
		t.Fatal(err)
	}
	defer r2.Close()
	if !bytes.Equal(r2.DeviceID(), deviceID) || !bytes.Equal(r2.GroupID(), groupID) {
		t.Fatalf("restart changed ids: device=%x/%x group=%x/%x",
			r2.DeviceID(), deviceID, r2.GroupID(), groupID)
	}
	if r2.Epoch() != 1 || r2.MinAcceptedEpoch() != 1 {
		t.Fatalf("restart changed epochs = %d/%d", r2.Epoch(), r2.MinAcceptedEpoch())
	}
}

func TestOpenAdoptsMemberGroupAndRejectsInconsistentState(t *testing.T) {
	ctx := context.Background()
	st, ks, _ := openHubFixture(t)
	group := bytes.Repeat([]byte{0x21}, 16)
	sid := bytes.Repeat([]byte{0x31}, 16)
	err := st.CreateMember(ctx, store.Member{
		DeviceID: sid, GroupID: group, Name: "Laptop", Platform: 0,
		IDPub: bytes.Repeat([]byte{0x41}, 32), XPub: bytes.Repeat([]byte{0x51}, 32),
		JoinedAtMs: 1000,
	})
	if err != nil {
		t.Fatal(err)
	}
	// The keystore still needs 64 random bytes to create a first identity; the
	// reader then fails if group bootstrap tries to generate anything new.
	random := io.MultiReader(bytes.NewReader(bytes.Repeat([]byte{7}, 64)), failingReader{t})
	r, err := Open(ctx, Options{Store: st, KeyStore: ks, Rand: random})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(r.GroupID(), group) {
		t.Fatalf("adopted group = %x, want %x", r.GroupID(), group)
	}
	value, found, err := st.GetKV(ctx, kvGroupID)
	if err != nil || !found || value != "21212121212121212121212121212121" {
		t.Fatalf("persisted group id = %q, found=%v, err=%v", value, found, err)
	}
	r.Identity().Wipe()
}

func TestOpenRejectsForeignGroupMembers(t *testing.T) {
	ctx := context.Background()
	st, ks, _ := openHubFixture(t)
	if err := st.SetKV(ctx, kvGroupID, "01010101010101010101010101010101"); err != nil {
		t.Fatal(err)
	}
	err := st.CreateMember(ctx, store.Member{
		DeviceID: bytes.Repeat([]byte{0x31}, 16),
		GroupID:   bytes.Repeat([]byte{0x22}, 16), Name: "Laptop", Platform: 0,
		IDPub: bytes.Repeat([]byte{0x41}, 32), XPub: bytes.Repeat([]byte{0x51}, 32),
		JoinedAtMs: 1000,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Open(ctx, Options{Store: st, KeyStore: ks}); !errors.Is(err, ErrInvalidRuntime) {
		t.Fatalf("mismatched group error = %v, want ErrInvalidRuntime", err)
	}
}

func TestOpenRejectsInvalidMetadataAndOptions(t *testing.T) {
	ctx := context.Background()
	st, ks, _ := openHubFixture(t)
	if _, err := Open(ctx, Options{Store: nil, KeyStore: ks}); !errors.Is(err, ErrInvalidRuntime) {
		t.Fatalf("nil store error = %v", err)
	}
	if _, err := Open(ctx, Options{Store: st}); !errors.Is(err, ErrInvalidRuntime) {
		t.Fatalf("nil keystore error = %v", err)
	}
	if err := st.SetKV(ctx, kvEpochCurrent, "not-a-number"); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(ctx, Options{Store: st, KeyStore: ks}); err == nil {
		t.Fatal("malformed epoch metadata accepted")
	}
}

func TestPeerLookupMapsUnknownAndRevokedDistinctly(t *testing.T) {
	st, ks, _ := openHubFixture(t)
	ctx := context.Background()
	r, err := Open(ctx, Options{Store: st, KeyStore: ks})
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	id := bytes.Repeat([]byte{0x33}, 16)
	idPub := bytes.Repeat([]byte{0x44}, 32)
	if err := st.CreateMember(ctx, store.Member{
		DeviceID: id, GroupID: r.GroupID(), Name: "Laptop", Platform: 0,
		IDPub: idPub, XPub: bytes.Repeat([]byte{0x55}, 32), JoinedAtMs: 1000,
	}); err != nil {
		t.Fatal(err)
	}
	lookup := r.PeerLookup(ctx)
	got, err := lookup(id)
	if err != nil || !bytes.Equal(got, idPub) {
		t.Fatalf("active lookup = %x, %v", got, err)
	}
	unknown := bytes.Repeat([]byte{0x99}, 16)
	if _, err := lookup(unknown); !errors.Is(err, handshake.ErrUnknownPeer) {
		t.Fatalf("unknown lookup error = %v, want handshake.ErrUnknownPeer", err)
	}
	if err := st.RevokeMember(ctx, id, 2000, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := lookup(id); !errors.Is(err, ErrPeerRevoked) {
		t.Fatalf("revoked lookup error = %v, want ErrPeerRevoked", err)
	} else if errors.Is(err, handshake.ErrUnknownPeer) {
		t.Fatal("revoked device was misreported as unknown (would be allowed into pairing)")
	}
	if _, err := lookup(id); errors.Is(err, ErrPeerRevoked) {
		// intentional second call: lookup must stay deterministic after revoke
	} else {
		t.Fatalf("revoked lookup changed on repeated call: %v", err)
	}
	if got, err := r.PairingPeerLookup(ctx)(id); !errors.Is(err, handshake.ErrUnknownPeer) || got != nil {
		t.Fatalf("pairing lookup for revoked device = %x, %v; want ErrUnknownPeer", got, err)
	}
	if got, err := r.PairingPeerLookup(ctx)(unknown); !errors.Is(err, handshake.ErrUnknownPeer) || got != nil {
		t.Fatalf("pairing lookup for unknown device = %x, %v", got, err)
	}
}

func TestAdvanceEpochIsSingleStepAndIdempotent(t *testing.T) {
	st, ks, _ := openHubFixture(t)
	ctx := context.Background()
	r, err := Open(ctx, Options{Store: st, KeyStore: ks})
	if err != nil {
		t.Fatal(err)
	}
	if err := r.AdvanceEpoch(ctx, 1, 2); err != nil {
		t.Fatal(err)
	}
	if r.Epoch() != 2 || r.MinAcceptedEpoch() != 1 {
		t.Fatalf("epoch after rotate = %d, min=%d", r.Epoch(), r.MinAcceptedEpoch())
	}
	value, found, err := st.GetKV(ctx, kvEpochCurrent)
	if err != nil || !found || value != "2" {
		t.Fatalf("persisted epoch = %q found=%v err=%v", value, found, err)
	}
	if err := r.AdvanceEpoch(ctx, 1, 2); err != nil {
		t.Fatalf("idempotent replay: %v", err)
	}
	if err := r.AdvanceEpoch(ctx, 2, 4); !errors.Is(err, ErrEpochConflict) {
		t.Fatalf("epoch skip error = %v, want ErrEpochConflict", err)
	}
	if err := r.AdvanceEpoch(ctx, 1, 2); err != nil {
		t.Fatalf("idempotent replay after conflict: %v", err)
	}
	if err := r.AdvanceEpoch(ctx, 1, 3); !errors.Is(err, ErrEpochConflict) {
		t.Fatalf("stale transition error = %v, want ErrEpochConflict", err)
	}
	if r.Epoch() != 2 {
		t.Fatalf("epoch changed after conflicts: %d", r.Epoch())
	}
}

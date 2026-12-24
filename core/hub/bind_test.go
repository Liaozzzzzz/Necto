package hub

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"path/filepath"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keystore"
)

func TestAdoptLocalGroupOnlyOnEmptyServerAndRoundTripsOnRestart(t *testing.T) {
	st, ks, root := openHubFixture(t)
	ctx := context.Background()
	r, err := Open(ctx, Options{Store: st, KeyStore: ks, Rand: rand.Reader})
	if err != nil {
		t.Fatal(err)
	}
	group, err := ids.NewGroupID()
	if err != nil {
		t.Fatal(err)
	}
	a, _ := identity.Generate(rand.Reader)
	b, _ := identity.Generate(rand.Reader)
	members := []LocalGroupMember{
		{DeviceID: a.DeviceID, Name: "Laptop", Platform: 1, IDPub: a.Ed25519Public, XPub: a.X25519Public, JoinedAtMs: 1000},
		{DeviceID: b.DeviceID, Name: "Phone", Platform: 3, IDPub: b.Ed25519Public, XPub: b.X25519Public, JoinedAtMs: 1001},
	}
	if err := r.AdoptLocalGroup(ctx, group, 1, members); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(r.GroupID(), group) || r.Epoch() != 1 || r.MinAcceptedEpoch() != 1 {
		t.Fatalf("adopted state group=%x epoch=%d min=%d", r.GroupID(), r.Epoch(), r.MinAcceptedEpoch())
	}
	stored, err := st.ListMembers(ctx, true)
	if err != nil || len(stored) != 2 {
		t.Fatalf("members = %d, %v", len(stored), err)
	}
	if err := r.AdoptLocalGroup(ctx, group, 1, members); !errors.Is(err, ErrGroupNotEmpty) {
		t.Fatalf("second adopt error = %v, want ErrGroupNotEmpty", err)
	}
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}
	ks2, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	defer ks2.Close()
	reopened, err := Open(ctx, Options{Store: st, KeyStore: ks2, Rand: rand.Reader})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(reopened.GroupID(), group) || reopened.Epoch() != 1 {
		t.Fatalf("reopened runtime changed adopted group: %x, %d", reopened.GroupID(), reopened.Epoch())
	}
}

func TestGroupBindTokenIsOneTimeAndExpires(t *testing.T) {
	st, ks, _ := openHubFixture(t)
	_, _ = ks, st
	ctx := context.Background()
	if err := st.CreateGroupBindToken(ctx, "token-one", 2000); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.ConsumeGroupBindToken(ctx, "wrong", 1000); err != nil || ok {
		t.Fatalf("wrong token = %v, %v", ok, err)
	}
	if ok, err := st.ConsumeGroupBindToken(ctx, "token-one", 1000); err != nil || !ok {
		t.Fatalf("valid token = %v, %v", ok, err)
	}
	if ok, err := st.ConsumeGroupBindToken(ctx, "token-one", 1000); err != nil || ok {
		t.Fatalf("reused token = %v, %v", ok, err)
	}
	if err := st.CreateGroupBindToken(ctx, "token-two", 2000); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.ConsumeGroupBindToken(ctx, "token-two", 2001); err != nil || ok {
		t.Fatalf("expired token = %v, %v", ok, err)
	}
}

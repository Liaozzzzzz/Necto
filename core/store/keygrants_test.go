package store

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"testing"

	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keygrant"
)

func testGrant(t *testing.T, recipient *identity.Identity) keygrant.Grant {
	t.Helper()
	group := memberID(0x01)
	key := bytes.Repeat([]byte{0x66}, 32)
	g, err := keygrant.Seal(rand.Reader, group, recipient.DeviceID, recipient.X25519Public, 2,
		[]keygrant.KeyEntry{{Epoch: 2, Key: key}}, 5000)
	if err != nil {
		t.Fatal(err)
	}
	return g
}

func TestEnqueueListAckExpireKeyGrant(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	recipient, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	other, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	g := testGrant(t, recipient)
	rec, duplicate, err := st.EnqueueKeyGrant(ctx, g, memberID(0x99), 1000, 500)
	if err != nil || duplicate || len(rec.GrantID) != 16 || rec.Epoch != 2 ||
		rec.ExpiresAtMs == nil || *rec.ExpiresAtMs != 1500 {
		t.Fatalf("EnqueueKeyGrant = %+v, duplicate=%v, err=%v", rec, duplicate, err)
	}
	dupe, isDupe, err := st.EnqueueKeyGrant(ctx, g, memberID(0x99), 1100, 500)
	if err != nil || !isDupe || len(dupe.Body) != 0 {
		t.Fatalf("duplicate EnqueueKeyGrant = %+v, %v, %v", dupe, isDupe, err)
	}
	pending, err := st.ListPendingKeyGrants(ctx, recipient.DeviceID, 1000, 10)
	if err != nil || len(pending) != 1 || !bytes.Equal(pending[0].GrantID, rec.GrantID) {
		t.Fatalf("pending keygrants = %+v, %v", pending, err)
	}
	if p, err := st.ListPendingKeyGrants(ctx, other.DeviceID, 1000, 10); err != nil || len(p) != 0 {
		t.Fatalf("other recipient saw grants: %+v, %v", p, err)
	}
	if p, err := st.ListPendingKeyGrants(ctx, recipient.DeviceID, 1500, 10); err != nil || len(p) != 0 {
		t.Fatalf("expired grant returned: %+v, %v", p, err)
	}
	if changed, err := st.AckKeyGrant(ctx, other.DeviceID, rec.GrantID, 1500); err != nil || changed {
		t.Fatalf("wrong-recipient ack = %v, %v", changed, err)
	}
	if changed, err := st.AckKeyGrant(ctx, recipient.DeviceID, rec.GrantID, 1500); err != nil || !changed {
		t.Fatalf("AckKeyGrant = %v, %v", changed, err)
	}
	if changed, err := st.AckKeyGrant(ctx, recipient.DeviceID, rec.GrantID, 1500); err != nil || changed {
		t.Fatalf("second AckKeyGrant = %v, %v", changed, err)
	}
	n, err := st.ExpireKeyGrants(ctx, 1500)
	if err != nil || n != 0 {
		t.Fatalf("ExpireKeyGrants = %d, %v", n, err)
	}

	g2 := testGrant(t, recipient)
	if _, _, err := st.EnqueueKeyGrant(ctx, g2, nil, 2000, 100); err != nil {
		t.Fatal(err)
	}
	if n, err := st.ExpireKeyGrants(ctx, 2100); err != nil || n != 1 {
		t.Fatalf("ExpireKeyGrants after deadline = %d, %v", n, err)
	}
	if _, err := st.AckKeyGrant(ctx, recipient.DeviceID, []byte{1}, 1); !errors.Is(err, ErrInvalidEnvelope) {
		t.Fatalf("short grant id error = %v", err)
	}
}

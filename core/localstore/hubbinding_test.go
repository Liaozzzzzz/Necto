package localstore

import (
	"context"
	"testing"

	"github.com/liaozzzzzz/necto/core/ids"
)

func testHubBinding(t *testing.T) HubBinding {
	t.Helper()
	pub := make([]byte, 32)
	for i := range pub {
		pub[i] = byte(i + 1)
	}
	deviceID, err := ids.DeviceID(pub)
	if err != nil {
		t.Fatal(err)
	}
	group := make([]byte, 16)
	for i := range group {
		group[i] = byte(0x80 + i)
	}
	return HubBinding{URL: "ws://127.0.0.1:8080/ws/v1", DeviceID: deviceID, IDPub: pub, GroupID: group}
}

func TestHubBindingRoundTrip(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	if _, ok, err := st.GetHubBinding(ctx); err != nil || ok {
		t.Fatalf("empty binding = ok:%v err:%v", ok, err)
	}
	b := testHubBinding(t)
	if err := st.SaveHubBinding(ctx, b); err != nil {
		t.Fatal(err)
	}
	got, ok, err := st.GetHubBinding(ctx)
	if err != nil || !ok {
		t.Fatalf("GetHubBinding = ok:%v err:%v", ok, err)
	}
	if got.URL != b.URL || string(got.DeviceID) != string(b.DeviceID) ||
		string(got.IDPub) != string(b.IDPub) || string(got.GroupID) != string(b.GroupID) {
		t.Fatalf("binding mismatch: %+v", got)
	}
	if err := st.DeleteHubBinding(ctx); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := st.GetHubBinding(ctx); err != nil || ok {
		t.Fatalf("binding after delete = ok:%v err:%v", ok, err)
	}
}

func TestHubBindingValidation(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	base := testHubBinding(t)
	if err := st.SaveHubBinding(ctx, HubBinding{}); err == nil {
		t.Fatal("empty binding accepted")
	}
	bad := base
	bad.IDPub = append([]byte(nil), base.IDPub...)
	bad.IDPub[0] ^= 1
	if err := st.SaveHubBinding(ctx, bad); err == nil {
		t.Fatal("binding with mismatched device_id accepted")
	}
	bad = base
	bad.GroupID = bad.GroupID[:15]
	if err := st.SaveHubBinding(ctx, bad); err == nil {
		t.Fatal("short group_id accepted")
	}
	if err := st.SetMeta(ctx, metaHubBinding, "{bad-json"); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := st.GetHubBinding(ctx); err != nil || ok {
		t.Fatalf("legacy meta was consulted as a binding: ok=%v err=%v", ok, err)
	}
}

func TestHubBindingReadsGroupsRegistryAsPrimarySource(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	b := testHubBinding(t)
	if err := st.SaveHubBinding(ctx, b); err != nil {
		t.Fatal(err)
	}
	// Simulate an upgrade where the legacy meta row is missing or malformed.
	// The groups table is authoritative and must keep returning the binding.
	if _, err := st.db.ExecContext(ctx, `DELETE FROM meta WHERE key = ?`, metaHubBinding); err != nil {
		t.Fatal(err)
	}
	if err := st.SetMeta(ctx, metaHubBinding, "{bad-json"); err != nil {
		t.Fatal(err)
	}
	got, ok, err := st.GetHubBinding(ctx)
	if err != nil || !ok {
		t.Fatalf("GetHubBinding from groups = ok:%v err:%v", ok, err)
	}
	if string(got.GroupID) != string(b.GroupID) || string(got.DeviceID) != string(b.DeviceID) {
		t.Fatalf("groups binding mismatch: %+v", got)
	}
}

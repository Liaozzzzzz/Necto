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

func TestSharedGroupRoundTrip(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	if _, ok, err := st.SharedGroup(ctx, false); err != nil || ok {
		t.Fatalf("empty shared group = ok:%v err:%v", ok, err)
	}
	b := testHubBinding(t)
	if err := st.SaveSharedGroup(ctx, b.AsGroup()); err != nil {
		t.Fatal(err)
	}
	got, ok, err := st.SharedGroup(ctx, false)
	if err != nil || !ok {
		t.Fatalf("SharedGroup = ok:%v err:%v", ok, err)
	}
	if got.HubURL != b.URL || string(got.HubDeviceID) != string(b.DeviceID) ||
		string(got.HubIDPub) != string(b.IDPub) || string(got.GroupID) != string(b.GroupID) {
		t.Fatalf("group mismatch: %+v", got)
	}
	if err := st.DeleteSharedGroups(ctx); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := st.SharedGroup(ctx, false); err != nil || ok {
		t.Fatalf("shared group after delete = ok:%v err:%v", ok, err)
	}
}

func TestSharedGroupValidation(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	base := testHubBinding(t)
	if err := st.SaveSharedGroup(ctx, HubBinding{}.AsGroup()); err == nil {
		t.Fatal("empty binding accepted")
	}
	bad := base
	bad.IDPub = append([]byte(nil), base.IDPub...)
	bad.IDPub[0] ^= 1
	if err := st.SaveSharedGroup(ctx, bad.AsGroup()); err == nil {
		t.Fatal("binding with mismatched device_id accepted")
	}
	bad = base
	bad.GroupID = bad.GroupID[:15]
	if err := st.SaveSharedGroup(ctx, bad.AsGroup()); err == nil {
		t.Fatal("short group_id accepted")
	}
	if err := st.SetMeta(ctx, metaHubBinding, "{bad-json"); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := st.SharedGroup(ctx, false); err != nil || ok {
		t.Fatalf("legacy meta was consulted as a binding: ok=%v err=%v", ok, err)
	}
}

func TestSharedGroupRegistryIgnoresLegacyMeta(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	b := testHubBinding(t)
	if err := st.SaveSharedGroup(ctx, b.AsGroup()); err != nil {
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
	got, ok, err := st.SharedGroup(ctx, false)
	if err != nil || !ok {
		t.Fatalf("SharedGroup from groups = ok:%v err:%v", ok, err)
	}
	if string(got.GroupID) != string(b.GroupID) || string(got.HubDeviceID) != string(b.DeviceID) {
		t.Fatalf("groups binding mismatch: %+v", got)
	}
}

func TestSaveSharedGroupReplacesOnlyTheOldSharedGroup(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	first := testHubBinding(t)
	if err := st.SaveSharedGroup(ctx, first.AsGroup()); err != nil {
		t.Fatal(err)
	}
	second := testHubBinding(t)
	second.GroupID = append([]byte(nil), second.GroupID...)
	second.GroupID[0] ^= 0xff
	if err := st.SaveSharedGroup(ctx, second.AsGroup()); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetGroup(ctx, first.GroupID); err == nil {
		t.Fatal("old shared group survived replacement")
	}
	got, ok, err := st.SharedGroup(ctx, false)
	if err != nil || !ok || string(got.GroupID) != string(second.GroupID) {
		t.Fatalf("new shared group = %+v, ok=%v err=%v", got, ok, err)
	}
}

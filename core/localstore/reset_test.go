package localstore

import (
	"context"
	"testing"
)

func TestResetGroupDataClearsGroupRowsAndKeepsDeviceID(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	beforeID, err := st.EnsureDeviceID(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertText(ctx, "old group clipboard", 1000); err != nil {
		t.Fatal(err)
	}
	peer := testPeer(t, 0x10, seqBytes(0x44, 16), "Old phone", 1000)
	if err := st.UpsertPeer(ctx, peer); err != nil {
		t.Fatal(err)
	}
	if err := st.ResetGroupData(ctx); err != nil {
		t.Fatal(err)
	}
	events, err := st.List(ctx, HistoryQuery{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 0 {
		t.Fatalf("history remained after reset: %+v", events)
	}
	peers, err := st.ListPeers(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(peers) != 0 {
		t.Fatalf("peers remained after reset: %+v", peers)
	}
	afterID, err := st.EnsureDeviceID(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if afterID != beforeID {
		t.Fatalf("device id changed across reset: %s -> %s", beforeID, afterID)
	}
}

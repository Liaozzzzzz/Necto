package localstore

import (
	"bytes"
	"context"
	"testing"
)

func TestSeenMessagesPersistence(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	group := bytes.Repeat([]byte{0x40}, 16)
	msgID := make([]byte, 16)
	msgID[0] = 7
	ok, err := st.HasGroupSeen(ctx, group, msgID, 100)
	if err != nil || ok {
		t.Fatalf("HasSeen before insert = %v, %v", ok, err)
	}
	if err := st.RecordGroupSeen(ctx, group, msgID, 100, 1000); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.HasGroupSeen(ctx, group, msgID, 999); err != nil || !ok {
		t.Fatalf("HasSeen before expiry = %v, %v", ok, err)
	}
	// Expiry is exclusive: at expires_at exactly the row no longer matches.
	if ok, err := st.HasGroupSeen(ctx, group, msgID, 1000); err != nil || ok {
		t.Fatalf("HasSeen at expiry = %v, %v", ok, err)
	}
	if err := st.RecordGroupSeen(ctx, group, msgID, 500, 5000); err != nil {
		t.Fatal(err)
	}
	if ok, _ := st.HasGroupSeen(ctx, group, msgID, 4000); !ok {
		t.Fatal("upsert did not extend expiry")
	}
	if n, err := st.PruneSeen(ctx, 6000); err != nil || n != 1 {
		t.Fatalf("PruneSeen = %d, %v", n, err)
	}
	if ok, _ := st.HasGroupSeen(ctx, group, msgID, 4000); ok {
		t.Fatal("pruned seen message still visible")
	}
	if err := st.RecordGroupSeen(ctx, group, make([]byte, 15), 1, 2); err == nil {
		t.Error("short msg_id accepted")
	}
	// Seen rows survive reopening the database.
	msg2 := make([]byte, 16)
	msg2[0] = 9
	if err := st.RecordGroupSeen(ctx, group, msg2, 1, 1_000_000); err != nil {
		t.Fatal(err)
	}
	path := st.Path()
	_ = st.Close()
	st2, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	if ok, err := st2.HasGroupSeen(ctx, group, msg2, 2); err != nil || !ok {
		t.Fatalf("seen row lost after reopen: %v, %v", ok, err)
	}
}

func TestAppliedFingerprintPersistence(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	fp := make([]byte, 32)
	fp[0] = 0xaa
	cid := make([]byte, 32)
	cid[0] = 0xbb
	if ok, err := st.HasAppliedFingerprint(ctx, fp, 100); err != nil || ok {
		t.Fatalf("HasAppliedFingerprint before insert = %v, %v", ok, err)
	}
	if err := st.RecordAppliedFingerprint(ctx, fp, cid, 1000); err != nil {
		t.Fatal(err)
	}
	if ok, _ := st.HasAppliedFingerprint(ctx, fp, 999); !ok {
		t.Fatal("fingerprint not visible before expiry")
	}
	if ok, _ := st.HasAppliedFingerprint(ctx, fp, 1000); ok {
		t.Fatal("fingerprint visible at expiry")
	}
	if n, err := st.PruneAppliedFingerprints(ctx, 1000); err != nil || n != 1 {
		t.Fatalf("PruneAppliedFingerprints = %d, %v", n, err)
	}
	if err := st.RecordAppliedFingerprint(ctx, fp[:31], cid, 1); err == nil {
		t.Error("short fingerprint accepted")
	}
	if err := st.RecordAppliedFingerprint(ctx, fp, cid[:31], 1); err == nil {
		t.Error("short content_id accepted")
	}
}

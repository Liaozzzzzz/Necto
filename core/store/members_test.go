package store

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"
)

func profileTestMember(byteVal byte, name string) Member {
	id := bytes.Repeat([]byte{byteVal}, 16)
	return Member{
		DeviceID: id, GroupID: bytes.Repeat([]byte{0x44}, 16), Name: name, Platform: 2,
		IDPub: bytes.Repeat([]byte{byteVal}, 32), XPub: bytes.Repeat([]byte{byteVal + 1}, 32),
		Capabilities: 0x1b, JoinedAtMs: 1000,
	}
}

func TestUpdateMemberProfileOnlyChangesDisplayMetadata(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	m := profileTestMember(0x11, "旧名字")
	lastSeen := int64(2000)
	m.LastSeenMs = &lastSeen
	if err := st.CreateMember(ctx, m); err != nil {
		t.Fatal(err)
	}

	if err := st.UpdateMemberProfile(ctx, m.DeviceID, "  书房电脑  ", 1, 0x3f); err != nil {
		t.Fatalf("UpdateMemberProfile: %v", err)
	}
	got, err := st.GetMember(ctx, m.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Name != "书房电脑" || got.Platform != 1 || got.Capabilities != 0x3f {
		t.Fatalf("profile not applied: %+v", got)
	}
	if !bytes.Equal(got.DeviceID, m.DeviceID) || !bytes.Equal(got.IDPub, m.IDPub) ||
		!bytes.Equal(got.XPub, m.XPub) || got.JoinedAtMs != m.JoinedAtMs ||
		got.LastSeenMs == nil || *got.LastSeenMs != lastSeen || got.State != 0 {
		t.Fatalf("profile update changed immutable fields: %+v", got)
	}

	for _, name := range []string{"", "   ", strings.Repeat("a", 121), "bad\nname"} {
		if err := st.UpdateMemberProfile(ctx, m.DeviceID, name, 2, 1); !errors.Is(err, ErrInvalidMember) {
			t.Fatalf("name %q error = %v, want ErrInvalidMember", name, err)
		}
	}

	if err := st.RevokeMember(ctx, m.DeviceID, 5000, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateMemberProfile(ctx, m.DeviceID, "改名", 1, 1); !errors.Is(err, ErrMemberRevoked) {
		t.Fatalf("revoked member update error = %v, want ErrMemberRevoked", err)
	}
	got, _ = st.GetMember(ctx, m.DeviceID)
	if got.Name != "书房电脑" {
		t.Fatalf("revoked member name changed to %q", got.Name)
	}

	unknown := bytes.Repeat([]byte{0x99}, 16)
	if err := st.UpdateMemberProfile(ctx, unknown, "名字", 1, 1); !errors.Is(err, ErrNotMember) {
		t.Fatalf("unknown member update error = %v, want ErrNotMember", err)
	}
}

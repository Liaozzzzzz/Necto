package localstore

import (
	"bytes"
	"context"
	"testing"

	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestPermissionDefaultsAndDirectionSwitches(t *testing.T) {
	store := openTestStore(t)
	defer store.Close()
	ctx := context.Background()
	peerID := bytes.Repeat([]byte{0x77}, 16)
	now := int64(1_700_000_000_000)

	p, err := store.GetPeerPermissions(ctx, peerID)
	if err != nil {
		t.Fatal(err)
	}
	if p.SendMask != protocol.ContentMaskAll || p.RecvMask != protocol.ContentMaskAll ||
		!p.SendEnabled || !p.RecvEnabled {
		t.Fatalf("untouched peer should follow all-allowed defaults: %+v", p)
	}

	if err := store.SetPermissionDefaults(ctx,
		protocol.ContentMaskAll.Without(protocol.ContentTypeFile),
		protocol.ContentMaskAll.Without(protocol.ContentTypeImage), now); err != nil {
		t.Fatal(err)
	}
	p, _ = store.GetPeerPermissions(ctx, peerID)
	if p.SendMask.Allows(protocol.ContentTypeFile) || p.RecvMask.Allows(protocol.ContentTypeImage) {
		t.Fatalf("untouched peer did not inherit global defaults: %+v", p)
	}

	// A per-device category override replaces the global mask for that peer.
	override := protocol.ContentMaskAll.Without(protocol.ContentTypeColor)
	if _, err := store.SetLocalPeerPermissions(ctx, peerID, override, override, now+1); err != nil {
		t.Fatal(err)
	}
	p, _ = store.GetPeerPermissions(ctx, peerID)
	if !p.SendMask.Allows(protocol.ContentTypeFile) || p.SendMask.Allows(protocol.ContentTypeColor) {
		t.Fatalf("per-device override was not applied: %+v", p)
	}

	// Turning a direction off clears every category; turning it on selects all
	// categories, so a master toggle is a real all-or-nothing operation.
	if _, err := store.SetPeerEnabled(ctx, peerID, false, true, now+2); err != nil {
		t.Fatal(err)
	}
	p, _ = store.GetPeerPermissions(ctx, peerID)
	if p.SendEnabled || p.SendMask != 0 || !p.RecvEnabled || p.RecvMask != override {
		t.Fatalf("disabled direction should report zero only: %+v", p)
	}
	if _, err := store.SetPeerEnabled(ctx, peerID, true, true, now+3); err != nil {
		t.Fatal(err)
	}
	p, _ = store.GetPeerPermissions(ctx, peerID)
	if !p.SendEnabled || p.SendMask != protocol.ContentMaskAll {
		t.Fatalf("re-enabling a master switch should select every category: %+v", p)
	}

	// Any enabled category keeps the derived master state on; clearing the
	// last bit turns it off without touching the other direction.
	oneCategory := protocol.ContentMask(1 << protocol.ContentTypeText)
	if _, err := store.SetLocalPeerPermissions(ctx, peerID, 0, override, now+4); err != nil {
		t.Fatal(err)
	}
	p, _ = store.GetPeerPermissions(ctx, peerID)
	if p.SendEnabled || p.SendMask != 0 || !p.RecvEnabled {
		t.Fatalf("all-off send mask should derive master off: %+v", p)
	}
	if _, err := store.SetLocalPeerPermissions(ctx, peerID, oneCategory, override, now+5); err != nil {
		t.Fatal(err)
	}
	p, _ = store.GetPeerPermissions(ctx, peerID)
	if !p.SendEnabled || p.SendMask != oneCategory {
		t.Fatalf("one enabled category should derive master on: %+v", p)
	}

	// A global change resets category overrides to the new defaults.
	if err := store.SetPermissionDefaults(ctx,
		protocol.ContentMaskAll.Without(protocol.ContentTypeFile),
		protocol.ContentMaskAll.Without(protocol.ContentTypeImage), now+6); err != nil {
		t.Fatal(err)
	}
	p, _ = store.GetPeerPermissions(ctx, peerID)
	if p.SendMask.Allows(protocol.ContentTypeFile) || p.RecvMask.Allows(protocol.ContentTypeImage) {
		t.Fatalf("global change did not reset the per-device override: %+v", p)
	}
}

func TestFileTargetsTrackPerRecipientState(t *testing.T) {
	store := openTestStore(t)
	defer store.Close()
	ctx := context.Background()
	transferID := bytes.Repeat([]byte{0x11}, 16)
	peerA := bytes.Repeat([]byte{0x22}, 16)
	peerB := bytes.Repeat([]byte{0x33}, 16)
	now := int64(1_700_000_000_000)
	if err := store.AddFileTargets(ctx, transferID, [][]byte{peerA, peerB}, now); err != nil {
		t.Fatal(err)
	}
	targets, err := store.ListFileTargets(ctx, transferID)
	if err != nil || len(targets) != 2 || targets[0].State != FileTargetPending {
		t.Fatalf("initial targets = %+v, err=%v", targets, err)
	}
	if _, err := store.SetFileTargetState(ctx, transferID, peerA, FileTargetDelivered, "", now+1); err != nil {
		t.Fatal(err)
	}
	if _, err := store.SetFileTargetState(ctx, transferID, peerB, FileTargetFailed, "network", now+1); err != nil {
		t.Fatal(err)
	}
	// Terminal rows are not revived by a late event.
	if changed, err := store.SetFileTargetState(ctx, transferID, peerA, FileTargetFailed, "late", now+2); err != nil || changed {
		t.Fatalf("late update changed terminal target: changed=%v err=%v", changed, err)
	}
	targets, _ = store.ListFileTargets(ctx, transferID)
	if targets[0].State != FileTargetDelivered || targets[1].State != FileTargetFailed ||
		targets[1].Reason != "network" {
		t.Fatalf("targets after updates = %+v", targets)
	}
}

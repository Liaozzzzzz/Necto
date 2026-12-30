package localstore

import (
	"bytes"
	"context"
	"testing"
)

func TestApplyItemStateActionCommitsActionAndStateTogether(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	originDevice := bytes.Repeat([]byte{0x41}, 16)
	originID := bytes.Repeat([]byte{0x42}, 16)
	actionID := bytes.Repeat([]byte{0x43}, 16)
	merged, applied, err := st.ApplyItemStateAction(ctx, originDevice, originID, actionID, 100,
		func(st ItemState) ItemState {
			st.Pinned = true
			st.PinLamport = 1
			st.MaxLamport = 1
			st.PinAction = append([]byte(nil), actionID...)
			st.UpdatedAtMs = 100
			return st
		})
	if err != nil || !applied {
		t.Fatalf("first action = applied:%v err:%v", applied, err)
	}
	if !merged.Pinned || !bytes.Equal(merged.OriginDevice, originDevice) ||
		!bytes.Equal(merged.OriginID, originID) {
		t.Fatalf("merged state = %+v", merged)
	}
	stored, err := st.GetItemState(ctx, originDevice, originID)
	if err != nil || !stored.Pinned || stored.MaxLamport != 1 {
		t.Fatalf("stored state = %+v, %v", stored, err)
	}

	// Replaying the same action must neither call merge nor change state.
	_, applied, err = st.ApplyItemStateAction(ctx, originDevice, originID, actionID, 200,
		func(st ItemState) ItemState {
			st.Deleted = true
			return st
		})
	if err != nil || applied {
		t.Fatalf("replayed action = applied:%v err:%v", applied, err)
	}
	again, err := st.GetItemState(ctx, originDevice, originID)
	if err != nil || again.Deleted || !again.Pinned {
		t.Fatalf("state after replayed action = %+v, %v", again, err)
	}
}

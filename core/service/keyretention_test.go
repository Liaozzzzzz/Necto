package service

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"testing"
	"time"
)

func TestPruneExpiredEpochKeysKeepsAcceptedWindow(t *testing.T) {
	ring := MapKeyRing{
		1: bytes.Repeat([]byte{0x11}, 32),
		2: bytes.Repeat([]byte{0x22}, 32),
		3: bytes.Repeat([]byte{0x33}, 32),
		4: bytes.Repeat([]byte{0x44}, 32),
	}
	svc := &Service{
		keys: ring, epoch: 4, keyRetentionDays: 30,
		now:    func() time.Time { return time.Unix(1_800_000_000, 0) },
		hub:    HubConfig{GroupID: bytes.Repeat([]byte{0x99}, 16)},
		logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	svc.pruneExpiredEpochKeys(context.Background())
	for _, epoch := range []uint32{1, 2} {
		if _, err := ring.GroupKey(nil, epoch); err == nil {
			t.Fatalf("epoch %d key survived pruning below the accepted window", epoch)
		}
	}
	for _, epoch := range []uint32{3, 4} {
		if _, err := ring.GroupKey(nil, epoch); err != nil {
			t.Fatalf("epoch %d key was pruned: %v", epoch, err)
		}
	}
}

func TestPruneExpiredEpochKeysDisabledByNegativeRetention(t *testing.T) {
	ring := MapKeyRing{1: bytes.Repeat([]byte{0x11}, 32), 4: bytes.Repeat([]byte{0x44}, 32)}
	svc := &Service{
		keys: ring, epoch: 4, keyRetentionDays: -1,
		now: func() time.Time { return time.Unix(1_800_000_000, 0) },
	}
	svc.pruneExpiredEpochKeys(context.Background())
	if _, err := ring.GroupKey(nil, 1); err != nil {
		t.Fatalf("negative retention pruned an epoch key: %v", err)
	}
}

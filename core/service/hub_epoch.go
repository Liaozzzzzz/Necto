package service

import (
	"context"
	"time"
)

// noteHubEpoch records the epoch the hub reported in a DevList. It wakes any
// caller waiting for the server to confirm a membership change.
func (s *Service) noteHubEpoch(epoch uint32) {
	if epoch == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if epoch <= s.hubEpoch {
		return
	}
	s.hubEpoch = epoch
	if s.hubEpochCh != nil {
		close(s.hubEpochCh)
	}
	s.hubEpochCh = make(chan struct{})
}

// waitForHubEpoch waits (bounded) for a DevList that confirms the new epoch.
// A removal is only reported as complete after this confirmation.
func (s *Service) waitForHubEpoch(ctx context.Context, epoch uint32) bool {
	waitCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for {
		s.mu.Lock()
		current := s.hubEpoch
		changed := s.hubEpochCh
		s.mu.Unlock()
		if current >= epoch {
			return true
		}
		select {
		case <-changed:
		case <-waitCtx.Done():
			return false
		}
	}
}

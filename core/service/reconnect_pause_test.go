package service

import (
	"context"
	"testing"
	"time"
)

func TestWaitReconnectHonorsPauseAndResume(t *testing.T) {
	s := &Service{now: time.Now, reconnectWake: make(chan struct{})}
	s.PauseReconnectUntil(time.Now().Add(150 * time.Millisecond).UnixMilli())
	start := time.Now()
	if !s.waitReconnect(context.Background(), 5*time.Millisecond) {
		t.Fatal("waitReconnect was cancelled")
	}
	if elapsed := time.Since(start); elapsed < 100*time.Millisecond {
		t.Fatalf("waitReconnect returned after %v, want to wait for the pause", elapsed)
	}
	if got := s.Status().ReconnectPausedUntilMs; got == 0 {
		t.Fatal("Status did not expose the reconnect pause deadline")
	}

	// Resuming wakes the wait early instead of requiring the full duration.
	s.PauseReconnectUntil(time.Now().Add(time.Hour).UnixMilli())
	start = time.Now()
	go func() {
		time.Sleep(40 * time.Millisecond)
		s.ResumeReconnect()
	}()
	if !s.waitReconnect(context.Background(), 5*time.Millisecond) {
		t.Fatal("waitReconnect was cancelled during resume")
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("resume took %v to wake waitReconnect", elapsed)
	}
}

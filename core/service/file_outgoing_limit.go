package service

import (
	"context"
	"sync"
)

// outgoingFileLimiter bounds how many outgoing group-copy dispatch attempts
// may run at once. A zero limit means unlimited, matching the incoming-file
// concurrency setting.
type outgoingFileLimiter struct {
	mu     sync.Mutex
	cond   *sync.Cond
	limit  int
	active int
}

func newOutgoingFileLimiter(limit int) *outgoingFileLimiter {
	if limit < 0 {
		limit = 0
	}
	l := &outgoingFileLimiter{limit: limit}
	l.cond = sync.NewCond(&l.mu)
	return l
}

func (l *outgoingFileLimiter) setLimit(limit int) {
	if limit < 0 {
		limit = 0
	}
	l.mu.Lock()
	l.limit = limit
	l.cond.Broadcast()
	l.mu.Unlock()
}

func (l *outgoingFileLimiter) acquire(ctx context.Context) error {
	stopWake := context.AfterFunc(ctx, func() {
		l.mu.Lock()
		l.cond.Broadcast()
		l.mu.Unlock()
	})
	defer stopWake()
	l.mu.Lock()
	defer l.mu.Unlock()
	for l.limit > 0 && l.active >= l.limit {
		if err := ctx.Err(); err != nil {
			return err
		}
		l.cond.Wait()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	l.active++
	return nil
}

// tryAcquire is used by maintenance ticks: if every outgoing slot is already
// busy, those targets stay due and are picked up on a later tick instead of
// blocking unrelated incoming-file maintenance.
func (l *outgoingFileLimiter) tryAcquire() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.limit > 0 && l.active >= l.limit {
		return false
	}
	l.active++
	return true
}

func (l *outgoingFileLimiter) release() {
	l.mu.Lock()
	if l.active > 0 {
		l.active--
	}
	l.cond.Broadcast()
	l.mu.Unlock()
}

func (s *Service) acquireOutgoingFileSlot(ctx context.Context) error {
	if s.outgoingLimiter == nil {
		return nil
	}
	return s.outgoingLimiter.acquire(ctx)
}

func (s *Service) tryAcquireOutgoingFileSlot() bool {
	if s.outgoingLimiter == nil {
		return true
	}
	return s.outgoingLimiter.tryAcquire()
}

func (s *Service) releaseOutgoingFileSlot() {
	if s.outgoingLimiter != nil {
		s.outgoingLimiter.release()
	}
}

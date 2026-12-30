package service

import (
	"context"
	"time"

	"github.com/liaozzzzzz/necto/core/ids"
)

const (
	// lanPairRequestTimeout is how long a click-pairing request can wait for
	// a local user decision before the waiting QUIC session is dropped.
	lanPairRequestTimeout = 90 * time.Second
	// lanPairRequestCooldown spaces repeated requests from one device. A
	// pending request already acts as the single-request lock.
	lanPairRequestCooldown = 5 * time.Second
)

// PairRequest is a LAN click-pairing request waiting for local approval.
type PairRequest struct {
	DeviceID      []byte
	Name          string
	RequestedAtMs int64
}

type pendingPairRequest struct {
	request PairRequest
	answer  chan bool
}

// PendingPairRequests returns the LAN click-pairing requests that currently
// need a local allow/deny decision. The caller must compare DeviceID, not the
// self-declared Name, with the device the user expects.
func (s *Service) PendingPairRequests() []PairRequest {
	s.pair.mu.Lock()
	defer s.pair.mu.Unlock()
	out := make([]PairRequest, 0, len(s.pair.requests))
	for _, item := range s.pair.requests {
		req := item.request
		req.DeviceID = append([]byte(nil), req.DeviceID...)
		out = append(out, req)
	}
	return out
}

// AnswerPairRequest resolves one pending LAN click-pairing request. Accepting
// only allows this connection to receive a fresh one-time invitation; the
// candidate still has to complete the normal PairHello/SAS/PairConfirm flow.
func (s *Service) AnswerPairRequest(deviceID []byte, accept bool) bool {
	if len(deviceID) != ids.DeviceIDSize {
		return false
	}
	s.pair.mu.Lock()
	item := s.pair.requests[string(deviceID)]
	if item == nil {
		s.pair.mu.Unlock()
		return false
	}
	delete(s.pair.requests, string(deviceID))
	s.pair.mu.Unlock()
	// The buffered channel keeps this non-blocking even if the waiting
	// handler is just timing out.
	select {
	case item.answer <- accept:
	default:
	}
	return true
}

// approveLANPairRequest registers a remote request and waits for the local
// user. It fails closed when a request is already pending, the device is
// asking again inside the cooldown, or nobody answers before the deadline.
func (s *Service) approveLANPairRequest(ctx context.Context, deviceID []byte, name string) bool {
	if len(deviceID) != ids.DeviceIDSize {
		return false
	}
	nowMs := s.now().UnixMilli()
	key := string(deviceID)
	s.pair.mu.Lock()
	if len(s.pair.requests) != 0 {
		s.pair.mu.Unlock()
		return false
	}
	if last, ok := s.pair.requestSeen[key]; ok && nowMs-last < lanPairRequestCooldown.Milliseconds() {
		s.pair.mu.Unlock()
		return false
	}
	for k, seen := range s.pair.requestSeen {
		if nowMs-seen > lanPairRequestCooldown.Milliseconds() {
			delete(s.pair.requestSeen, k)
		}
	}
	item := &pendingPairRequest{
		request: PairRequest{
			DeviceID:      append([]byte(nil), deviceID...),
			Name:          sanitizePairName(name),
			RequestedAtMs: nowMs,
		},
		answer: make(chan bool, 1),
	}
	s.pair.requests[key] = item
	s.pair.requestSeen[key] = nowMs
	s.pair.mu.Unlock()
	defer func() {
		s.pair.mu.Lock()
		if s.pair.requests[key] == item {
			delete(s.pair.requests, key)
		}
		s.pair.mu.Unlock()
	}()

	timer := time.NewTimer(lanPairRequestTimeout)
	defer timer.Stop()
	select {
	case accepted := <-item.answer:
		return accepted
	case <-ctx.Done():
		return false
	case <-timer.C:
		return false
	}
}

// sanitizePairName bounds an untrusted display name before it is surfaced to
// the local approval UI. It is never used for identity matching.
func sanitizePairName(name string) string {
	runes := make([]rune, 0, len(name))
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			continue
		}
		runes = append(runes, r)
	}
	if len(runes) > 60 {
		runes = runes[:60]
	}
	return string(runes)
}

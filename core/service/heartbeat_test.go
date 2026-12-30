package service

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

type testTransportPinger struct {
	sent   chan []byte
	closed chan struct{}
	fail   atomic.Bool
}

func newTestTransportPinger() *testTransportPinger {
	return &testTransportPinger{sent: make(chan []byte, 8), closed: make(chan struct{}, 1)}
}

func (p *testTransportPinger) SendTransportPing(payload []byte) error {
	select {
	case p.sent <- append([]byte(nil), payload...):
	default:
	}
	if p.fail.Load() {
		return errors.New("connection closed")
	}
	return nil
}

func (p *testTransportPinger) Close() error {
	select {
	case p.closed <- struct{}{}:
	default:
	}
	return nil
}

func TestTransportHeartbeatSendsPingsUntilStopped(t *testing.T) {
	ctx := context.Background()
	pinger := newTestTransportPinger()
	stop := startTransportHeartbeat(ctx, pinger, 5*time.Millisecond, time.Now)

	select {
	case payload := <-pinger.sent:
		if len(payload) != 8 {
			t.Fatalf("heartbeat payload length = %d, want 8", len(payload))
		}
	case <-time.After(time.Second):
		t.Fatal("heartbeat did not send a transport ping")
	}
	stop()
}

func TestTransportHeartbeatClosesTheConnectionOnSendError(t *testing.T) {
	ctx := context.Background()
	pinger := newTestTransportPinger()
	pinger.fail.Store(true)
	stop := startTransportHeartbeat(ctx, pinger, 5*time.Millisecond, time.Now)
	defer stop()

	select {
	case <-pinger.closed:
	case <-time.After(time.Second):
		t.Fatal("heartbeat send error did not close the connection")
	}
}

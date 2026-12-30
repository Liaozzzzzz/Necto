package service

import (
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/envelope"
)

func TestEnvelopeExpiryHonoursTenMinuteClockSkew(t *testing.T) {
	env := envelope.Envelope{Header: envelope.Header{SentAtMs: 1000, TTLMs: 1000}}
	boundary := int64(1000) + 1000 + clockSkewAllowanceMs
	if envelopeExpired(env, boundary) {
		t.Fatalf("envelope expired inside the ±10min skew margin")
	}
	if !envelopeExpired(env, boundary+1) {
		t.Fatalf("envelope accepted after TTL plus the skew margin")
	}
	if clockSkewAllowanceMs != int64(10*time.Minute/time.Millisecond) {
		t.Fatalf("clock skew allowance = %d, want 10 minutes", clockSkewAllowanceMs)
	}
	zeroTTL := envelope.Envelope{Header: envelope.Header{SentAtMs: 1000, TTLMs: 0}}
	if envelopeExpired(zeroTTL, 1<<62) {
		t.Fatal("TTL 0 must not expire")
	}
}

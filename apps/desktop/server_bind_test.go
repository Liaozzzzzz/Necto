//go:build windows || darwin

package main

import (
	"context"
	"testing"
	"time"
)

func TestIsLoopbackHost(t *testing.T) {
	for _, host := range []string{"127.0.0.1", "127.8.8.8:8080", "[::1]:9000", "::1", "localhost", "LOCALHOST:3000"} {
		if !isLoopbackHost(host) {
			t.Errorf("isLoopbackHost(%q) = false, want true", host)
		}
	}
	for _, host := range []string{"192.168.1.2", "10.0.0.5:8080", "example.com", "[fd00::1]:443", ""} {
		if isLoopbackHost(host) {
			t.Errorf("isLoopbackHost(%q) = true, want false", host)
		}
	}
}

func TestServerEndpointsFromInputFlagsPlainNonLoopback(t *testing.T) {
	for _, raw := range []string{"http://127.0.0.1:8080", "ws://localhost:8080/ws/v1", "127.0.0.1:8080"} {
		endpoints, err := serverEndpointsFromInput(raw)
		if err != nil {
			t.Fatal(err)
		}
		if !endpoints.plain || !isLoopbackHost(endpoints.host) {
			t.Errorf("%q: plain=%v host=%q, want plain loopback", raw, endpoints.plain, endpoints.host)
		}
	}
	for _, raw := range []string{"https://necto.example.com", "wss://necto.example.com/ws/v1"} {
		endpoints, err := serverEndpointsFromInput(raw)
		if err != nil {
			t.Fatal(err)
		}
		if endpoints.plain || isLoopbackHost(endpoints.host) {
			t.Errorf("%q: plain=%v host=%q, want TLS remote", raw, endpoints.plain, endpoints.host)
		}
	}
	endpoints, err := serverEndpointsFromInput("http://necto.example.com:8080")
	if err != nil {
		t.Fatal(err)
	}
	if !endpoints.plain || isLoopbackHost(endpoints.host) {
		t.Errorf("plain remote endpoint: plain=%v host=%q", endpoints.plain, endpoints.host)
	}
}

func TestSasWaitWithin(t *testing.T) {
	if got := sasWaitWithin(context.Background(), 40*time.Second); got != 40*time.Second {
		t.Fatalf("sasWaitWithin without deadline = %v, want 40s", got)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	got := sasWaitWithin(ctx, 40*time.Second)
	if got > 9*time.Second || got < 8*time.Second {
		t.Fatalf("sasWaitWithin with 10s left = %v, want about 9s", got)
	}
	ctx2, cancel2 := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel2()
	if got := sasWaitWithin(ctx2, 40*time.Second); got != 29*time.Second && got > 29*time.Second {
		t.Fatalf("sasWaitWithin with 30s left = %v, want <= 29s", got)
	}
}

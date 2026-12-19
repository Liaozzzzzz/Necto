package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCheck(t *testing.T) {
	tests := []struct {
		name string
		code int
		want bool
	}{
		{name: "ok", code: http.StatusOK, want: true},
		{name: "unavailable", code: http.StatusServiceUnavailable, want: false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tt.code)
			}))
			defer server.Close()
			err := check(server.URL)
			if tt.want && err != nil {
				t.Fatalf("check() error = %v, want nil", err)
			}
			if !tt.want && err == nil {
				t.Fatal("check() error = nil, want failure")
			}
		})
	}
}

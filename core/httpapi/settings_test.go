package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/liaozzzzzz/necto/core/auth"
	"github.com/liaozzzzzz/necto/core/store"
)

func TestSettingsEndpointReadsAndUpdates(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	now := int64(1_700_000_000_000)
	authSvc, err := auth.New(st,
		auth.WithArgon2Params(testArgon),
		auth.WithClock(func() int64 { return now }))
	if err != nil {
		t.Fatal(err)
	}
	if err := authSvc.AddAdmin(ctx, "admin", "testing password 123"); err != nil {
		t.Fatal(err)
	}
	current := Settings{Queue: QueueSettings{EnvelopeTTLHours: 168, MaxEnvelopesPerDevice: 2000, EnvelopeBatch: 64}}
	updates := 0

	h, err := NewHandler(Options{
		Store: st, Auth: authSvc, AdminMode: "off", Version: "test",
		Settings: &SettingsHooks{
			Get: func() Settings { return current },
			Update: func(next Settings) (Settings, error) {
				if next.Queue.EnvelopeTTLHours < 1 {
					return Settings{}, fmt.Errorf("%w: envelope_ttl_hours must be positive", ErrInvalidSettings)
				}
				current = next
				updates++
				return current, nil
			},
		},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	login, err := authSvc.Login(ctx, "admin", "testing password 123", "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}

	do := func(method string, body any) *httptest.ResponseRecorder {
		t.Helper()
		var reader *bytes.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			reader = bytes.NewReader(raw)
		} else {
			reader = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, "/api/settings", reader)
		req.Header.Set("Authorization", "Bearer "+login.Token)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	rec := do(http.MethodGet, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/settings = %d: %s", rec.Code, rec.Body.String())
	}
	var got Settings
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Queue != current.Queue {
		t.Fatalf("GET settings = %+v, want %+v", got.Queue, current.Queue)
	}

	bad := Settings{Queue: QueueSettings{EnvelopeTTLHours: 0, MaxEnvelopesPerDevice: 2, EnvelopeBatch: 8}}
	rec = do(http.MethodPost, bad)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid settings status = %d: %s", rec.Code, rec.Body.String())
	}
	if updates != 0 {
		t.Fatal("invalid settings reached the update hook")
	}

	next := Settings{Queue: QueueSettings{EnvelopeTTLHours: 24, MaxEnvelopesPerDevice: 500, EnvelopeBatch: 32}}
	rec = do(http.MethodPost, next)
	if rec.Code != http.StatusOK || updates != 1 {
		t.Fatalf("valid settings status = %d updates=%d: %s", rec.Code, updates, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Queue != next.Queue {
		t.Fatalf("POST settings response = %+v", got.Queue)
	}
}

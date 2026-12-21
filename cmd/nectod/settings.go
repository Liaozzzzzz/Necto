package main

import (
	"context"
	"fmt"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/httpapi"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/liaozzzzzz/necto/core/wss"
)

// queueSettings owns the live, admin-editable [queue] limits. Updates are
// persisted to necto.toml (preserving comments and unrelated keys) and applied
// to the running transport immediately.
type queueSettings struct {
	mu     sync.Mutex
	path   string
	server *wss.Server
	store  *store.Store
	logger *slog.Logger
	value  httpapi.QueueSettings
}

func newQueueSettings(path string, cfg config.Config, server *wss.Server, st *store.Store, logger *slog.Logger) *queueSettings {
	return &queueSettings{
		path: path, server: server, store: st, logger: logger,
		value: httpapi.QueueSettings{
			EnvelopeTTLHours:      cfg.Queue.EnvelopeTTLHours,
			MaxEnvelopesPerDevice: cfg.Queue.MaxEnvelopesPerDevice,
			EnvelopeBatch:         cfg.Queue.EnvelopeBatch,
		},
	}
}

func (q *queueSettings) hooks() *httpapi.SettingsHooks {
	return &httpapi.SettingsHooks{Get: q.get, Update: q.update}
}

func (q *queueSettings) get() httpapi.Settings {
	q.mu.Lock()
	defer q.mu.Unlock()
	return httpapi.Settings{Queue: q.value}
}

func (q *queueSettings) update(input httpapi.Settings) (httpapi.Settings, error) {
	next := input.Queue
	if next.EnvelopeTTLHours < 1 || next.EnvelopeTTLHours > 24*365 {
		return httpapi.Settings{}, fmt.Errorf("%w: envelope_ttl_hours must be between 1 and %d", httpapi.ErrInvalidSettings, 24*365)
	}
	if next.MaxEnvelopesPerDevice < 0 {
		return httpapi.Settings{}, fmt.Errorf("%w: max_envelopes_per_device must not be negative", httpapi.ErrInvalidSettings)
	}
	if next.EnvelopeBatch < 1 || next.EnvelopeBatch > store.MaxQueueBatch {
		return httpapi.Settings{}, fmt.Errorf("%w: envelope_batch must be between 1 and %d", httpapi.ErrInvalidSettings, store.MaxQueueBatch)
	}

	q.mu.Lock()
	defer q.mu.Unlock()
	if err := config.UpdateFile(q.path,
		config.Value{Section: "queue", Key: "envelope_ttl_hours", Value: strconv.Itoa(next.EnvelopeTTLHours)},
		config.Value{Section: "queue", Key: "max_envelopes_per_device", Value: strconv.Itoa(next.MaxEnvelopesPerDevice)},
		config.Value{Section: "queue", Key: "envelope_batch", Value: strconv.Itoa(next.EnvelopeBatch)},
	); err != nil {
		return httpapi.Settings{}, err
	}
	q.server.SetQueueSettings(next.EnvelopeBatch,
		uint64(next.EnvelopeTTLHours)*uint64(time.Hour/time.Millisecond), next.MaxEnvelopesPerDevice)
	if next.MaxEnvelopesPerDevice > 0 {
		if n, err := q.store.TrimAllQueuedEnvelopes(context.Background(), next.MaxEnvelopesPerDevice, time.Now().UnixMilli()); err != nil {
			q.logger.Warn("trim queued envelopes after settings update failed", "error", err)
		} else if n > 0 {
			q.logger.Info("trimmed queued envelopes after settings update", "count", n)
		}
	}
	q.value = next
	q.logger.Info("queue settings updated",
		"envelope_ttl_hours", next.EnvelopeTTLHours,
		"max_envelopes_per_device", next.MaxEnvelopesPerDevice,
		"envelope_batch", next.EnvelopeBatch)
	return httpapi.Settings{Queue: q.value}, nil
}

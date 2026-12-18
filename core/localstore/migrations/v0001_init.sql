-- Device-local schema (necto.db), docs/storage.md §3.
-- This milestone persists locally captured text clipboard history. Tables for
-- pairing, outbox/deliveries and file transfers arrive with the sync engine.

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE clip_contents (
  content_id    BLOB PRIMARY KEY,
  kind          INTEGER NOT NULL,
  size_bytes    INTEGER NOT NULL,
  inline        BLOB,
  preview       TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL,
  last_used_ms  INTEGER NOT NULL
);

CREATE TABLE clip_events (
  event_id       BLOB PRIMARY KEY,
  origin         BLOB NOT NULL,
  seq            INTEGER NOT NULL,
  content_id     BLOB NOT NULL REFERENCES clip_contents(content_id) ON DELETE CASCADE,
  kind           INTEGER NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  received_at_ms INTEGER NOT NULL,
  pinned         INTEGER NOT NULL DEFAULT 0,
  apply_state    INTEGER NOT NULL DEFAULT 0,
  applied_at_ms  INTEGER,
  preview        TEXT NOT NULL DEFAULT '',
  UNIQUE(origin, seq)
);
CREATE INDEX idx_clip_events_time ON clip_events(received_at_ms DESC, event_id DESC);
CREATE INDEX idx_clip_events_pinned ON clip_events(pinned, received_at_ms DESC);
CREATE INDEX idx_clip_events_content ON clip_events(content_id);

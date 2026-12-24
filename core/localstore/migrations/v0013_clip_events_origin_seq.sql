-- A sender's local sequence counter can restart (reinstall, cleared history
-- database) while its identity and the receiver's history survive. UNIQUE
-- (origin, seq) then rejected every new event up to the highest seq the
-- receiver had already seen, and the service answered those as successful
-- duplicates — silent data loss. Dedupe now compares (origin, seq, content_id)
-- in InsertRemoteContent, so the constraint becomes a plain lookup index.
CREATE TABLE clip_events_new (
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
  preview        TEXT NOT NULL DEFAULT ''
);
INSERT INTO clip_events_new(event_id, origin, seq, content_id, kind, created_at_ms,
                            received_at_ms, pinned, apply_state, applied_at_ms, preview)
SELECT event_id, origin, seq, content_id, kind, created_at_ms,
       received_at_ms, pinned, apply_state, applied_at_ms, preview FROM clip_events;
DROP TABLE clip_events;
ALTER TABLE clip_events_new RENAME TO clip_events;
CREATE INDEX idx_clip_events_time ON clip_events(received_at_ms DESC, event_id DESC);
CREATE INDEX idx_clip_events_pinned ON clip_events(pinned, received_at_ms DESC);
CREATE INDEX idx_clip_events_content ON clip_events(content_id);
CREATE INDEX idx_clip_events_origin_seq ON clip_events(origin, seq);

-- Sync dedupe and loop-protection tables (docs/storage.md §3.1).
-- content_id is a protocol content id (32 bytes); fingerprint is the
-- BLAKE3("necto/1/applied" ‖ content_id) value from protocol.md §7.1.

CREATE TABLE applied_fingerprints (
  fingerprint    BLOB PRIMARY KEY,
  content_id     BLOB NOT NULL,
  expires_at_ms  INTEGER NOT NULL
);
CREATE INDEX idx_applied_fingerprints_expiry ON applied_fingerprints(expires_at_ms);

CREATE TABLE seen_messages (
  msg_id         BLOB PRIMARY KEY,
  seen_at_ms     INTEGER NOT NULL,
  expires_at_ms  INTEGER NOT NULL
);
CREATE INDEX idx_seen_messages_expiry ON seen_messages(expires_at_ms);

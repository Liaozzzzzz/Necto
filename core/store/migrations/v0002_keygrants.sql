-- Queued KeyGrant delivery for offline members (protocol.md §7.9 / §8.1).
-- Each row is one sealed grant addressed to exactly one recipient; the hub
-- stores the opaque Grant CBOR and never sees group_key material.
CREATE TABLE key_grants (
  grant_id       BLOB PRIMARY KEY,
  group_id        BLOB NOT NULL,
  epoch          INTEGER NOT NULL,
  grant_to       BLOB NOT NULL,
  actor          BLOB,
  body           BLOB NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  expires_at_ms  INTEGER,
  state          INTEGER NOT NULL DEFAULT 0, -- 0=queued 2=acked
  acked_at_ms    INTEGER
);
CREATE INDEX idx_key_grants_pending ON key_grants(grant_to, state, created_at_ms);
CREATE INDEX idx_key_grants_expiry ON key_grants(state, expires_at_ms);

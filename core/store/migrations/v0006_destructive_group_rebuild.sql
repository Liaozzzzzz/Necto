-- v0006: destructive rebuild for the knot→group schema rename (decision #10).
-- Old hub.db data is not migrated: members, envelopes, chunks, grants and
-- receipts are all discarded; devices must pair again.
DROP TABLE IF EXISTS envelope_recipients;
DROP TABLE IF EXISTS key_ack_receipts;
DROP TABLE IF EXISTS key_grants;
DROP TABLE IF EXISTS envelopes;
DROP TABLE IF EXISTS chunk_refs;
DROP TABLE IF EXISTS manifests;
DROP TABLE IF EXISTS drops;
DROP TABLE IF EXISTS chunks;
DROP TABLE IF EXISTS acks;
DROP TABLE IF EXISTS audit_log;
DROP TABLE IF EXISTS kv;
DROP TABLE IF EXISTS admin_sessions;
DROP TABLE IF EXISTS admins;
DROP TABLE IF EXISTS members;

-- NAS hub schema, docs/storage.md §4.1 (v0001).
-- Time values are Unix milliseconds; IDs and public keys are BLOBs.

CREATE TABLE members (
  device_id     BLOB PRIMARY KEY,
  group_id       BLOB NOT NULL,
  name          TEXT NOT NULL,
  platform      INTEGER NOT NULL,
  id_pub        BLOB NOT NULL,
  x_pub         BLOB NOT NULL,
  capabilities  INTEGER NOT NULL DEFAULT 0,
  joined_at_ms  INTEGER NOT NULL,
  last_seen_ms  INTEGER,
  state         INTEGER NOT NULL DEFAULT 0,
  revoked_at_ms INTEGER,
  revoked_by    BLOB
);
CREATE INDEX idx_members_state_last_seen ON members(state, last_seen_ms);

CREATE TABLE envelopes (
  envelope_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  msg_id         BLOB NOT NULL,
  sender         BLOB NOT NULL,
  group_id        BLOB NOT NULL,
  epoch          INTEGER NOT NULL,
  body_type      INTEGER NOT NULL,
  sent_at_ms     INTEGER NOT NULL,
  ttl_ms         INTEGER NOT NULL,
  expires_at_ms  INTEGER,
  received_at_ms INTEGER NOT NULL,
  body           BLOB NOT NULL,
  body_len       INTEGER NOT NULL,
  state          INTEGER NOT NULL DEFAULT 0,
  thread_id      BLOB,
  UNIQUE(sender, msg_id)
);
CREATE INDEX idx_envelopes_expiry ON envelopes(state, expires_at_ms);
CREATE INDEX idx_envelopes_received ON envelopes(received_at_ms DESC, envelope_id DESC);

CREATE TABLE envelope_recipients (
  envelope_id     INTEGER NOT NULL REFERENCES envelopes(envelope_id) ON DELETE CASCADE,
  device_id       BLOB NOT NULL,
  state           INTEGER NOT NULL DEFAULT 0,
  delivered_at_ms INTEGER,
  acked_at_ms     INTEGER,
  PRIMARY KEY (envelope_id, device_id)
);
CREATE INDEX idx_recipients_queue ON envelope_recipients(device_id, state, envelope_id);

CREATE TABLE chunks (
  chunk_id       BLOB PRIMARY KEY,
  epoch          INTEGER NOT NULL,
  cipher_len     INTEGER NOT NULL,
  plain_len      INTEGER NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  last_used_ms   INTEGER NOT NULL,
  gc_after_ms    INTEGER
);
CREATE INDEX idx_chunks_gc ON chunks(gc_after_ms);

CREATE TABLE chunk_refs (
  chunk_id   BLOB NOT NULL,
  ref_kind   INTEGER NOT NULL,
  ref_id     BLOB NOT NULL,
  PRIMARY KEY (chunk_id, ref_kind, ref_id)
);
CREATE INDEX idx_chunk_refs_ref ON chunk_refs(ref_kind, ref_id);

CREATE TABLE manifests (
  manifest_id    BLOB PRIMARY KEY,
  group_id        BLOB NOT NULL,
  epoch          INTEGER NOT NULL,
  body           BLOB NOT NULL,
  name           TEXT,
  created_at_ms  INTEGER NOT NULL
);

CREATE TABLE drops (
  drop_id         BLOB PRIMARY KEY,
  manifest_digest BLOB NOT NULL,
  submitter       BLOB NOT NULL,
  name            BLOB NOT NULL,
  size            INTEGER NOT NULL,
  state           INTEGER NOT NULL DEFAULT 0,
  created_at_ms   INTEGER NOT NULL,
  expires_at_ms   INTEGER,
  keep_seed       INTEGER NOT NULL DEFAULT 1,
  recycle_after_ms INTEGER
);
CREATE INDEX idx_drops_expiry ON drops(state, expires_at_ms);

CREATE TABLE acks (
  msg_id     BLOB NOT NULL,
  device_id  BLOB NOT NULL,
  result     INTEGER NOT NULL,
  acked_at_ms INTEGER NOT NULL,
  PRIMARY KEY (msg_id, device_id)
);

CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_ms      INTEGER NOT NULL,
  actor      BLOB,
  action     TEXT NOT NULL,
  target     TEXT,
  result     TEXT,
  detail     TEXT
);
CREATE INDEX idx_audit_ts ON audit_log(ts_ms DESC, id DESC);
CREATE INDEX idx_audit_action ON audit_log(action, id DESC);

CREATE TABLE kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Admin console accounts (ADR-0023). There is deliberately no seed row.
CREATE TABLE admins (
  username       TEXT PRIMARY KEY,
  password_hash  TEXT NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  last_login_ms  INTEGER,
  disabled       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE admin_sessions (
  token_hash     BLOB PRIMARY KEY,
  username       TEXT NOT NULL REFERENCES admins(username) ON DELETE CASCADE,
  created_at_ms  INTEGER NOT NULL,
  last_seen_ms   INTEGER NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  revoked_at_ms  INTEGER
);
CREATE INDEX idx_admin_sessions_user ON admin_sessions(username);
CREATE INDEX idx_admin_sessions_expiry ON admin_sessions(expires_at_ms);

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

-- Durable KeyAck receipts relayed to the device that issued a KeyGrant.
-- The recipient's KeyAck marks the queued grant acked; this table lets the
-- hub tell the issuing actor (immediately, or after the actor reconnects)
-- which grants the recipient confirmed. It holds no key material.
CREATE TABLE key_ack_receipts (
  grant_id       BLOB PRIMARY KEY REFERENCES key_grants(grant_id) ON DELETE CASCADE,
  actor          BLOB NOT NULL,
  recipient      BLOB NOT NULL,
  epoch          INTEGER NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  delivered_at_ms INTEGER
);
CREATE INDEX idx_key_ack_receipts_pending
  ON key_ack_receipts(actor, delivered_at_ms, created_at_ms);

-- DeliveredAck settles recipient rows by msg_id alone (the protocol body
-- carries no sender). The only index on msg_id is the (sender, msg_id)
-- unique constraint, whose leading column is the sender, so every ack batch
-- scanned the whole envelopes table. This table only ever grows, which made
-- each reconnect catch-up progressively slower.
CREATE INDEX idx_envelopes_msg ON envelopes(msg_id);

CREATE INDEX idx_envelopes_thread ON envelopes(thread_id, envelope_id);

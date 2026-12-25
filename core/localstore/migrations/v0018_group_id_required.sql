-- v0018: group_id is mandatory on the group-scoped ledgers.
-- v0014 gave outbox/deliveries/seen_messages a literal all-zero DEFAULT, which
-- made a malformed INSERT look like a real group id. Rebuild the tables with
-- the same columns/indexes but without that default. Rows already written are
-- retained; application code still rejects empty/all-zero ids on write.

CREATE TABLE outbox_v0018 (
  msg_id          BLOB PRIMARY KEY,
  group_id        BLOB NOT NULL,
  kind            TEXT NOT NULL,
  recipients      TINYINT NOT NULL DEFAULT 0,
  payload         BLOB NOT NULL,
  created_at_ms   INTEGER NOT NULL,
  state           INTEGER NOT NULL DEFAULT 0, -- 0=pending 1=sent 2=acked 3=failed 4=expired
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_try_ms     INTEGER,
  last_error      TEXT,
  expires_at_ms   INTEGER NOT NULL DEFAULT 0
);
INSERT INTO outbox_v0018(msg_id, group_id, kind, recipients, payload, created_at_ms,
                          state, attempts, next_try_ms, last_error, expires_at_ms)
SELECT msg_id, group_id, kind, recipients, payload, created_at_ms,
       state, attempts, next_try_ms, last_error, expires_at_ms FROM outbox;
DROP TABLE outbox;
ALTER TABLE outbox_v0018 RENAME TO outbox;
CREATE INDEX idx_outbox_pending ON outbox(state, group_id, next_try_ms, created_at_ms);
CREATE INDEX idx_outbox_group ON outbox(group_id, state);

CREATE TABLE deliveries_v0018 (
  msg_id         BLOB NOT NULL,
  peer_id        BLOB NOT NULL,
  event_id       BLOB NOT NULL,
  group_id       BLOB NOT NULL,
  state          INTEGER NOT NULL DEFAULT 0,
  attempts       INTEGER NOT NULL DEFAULT 0,
  next_try_ms    INTEGER NOT NULL DEFAULT 0,
  created_at_ms  INTEGER NOT NULL,
  updated_at_ms  INTEGER NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  acked_at_ms    INTEGER,
  reason         TEXT,
  last_error     TEXT,
  PRIMARY KEY (msg_id, peer_id)
);
INSERT INTO deliveries_v0018(msg_id, peer_id, event_id, group_id, state, attempts,
                             next_try_ms, created_at_ms, updated_at_ms, expires_at_ms,
                             acked_at_ms, reason, last_error)
SELECT msg_id, peer_id, event_id, group_id, state, attempts,
       next_try_ms, created_at_ms, updated_at_ms, expires_at_ms,
       acked_at_ms, reason, last_error FROM deliveries;
DROP TABLE deliveries;
ALTER TABLE deliveries_v0018 RENAME TO deliveries;
CREATE INDEX idx_deliveries_due ON deliveries(state, next_try_ms);
CREATE INDEX idx_deliveries_event ON deliveries(event_id, peer_id);
CREATE INDEX idx_deliveries_peer ON deliveries(peer_id, state, updated_at_ms);
CREATE INDEX idx_deliveries_group ON deliveries(group_id, state);

CREATE TABLE seen_messages_v0018 (
  group_id       BLOB NOT NULL,
  msg_id         BLOB NOT NULL,
  seen_at_ms     INTEGER NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (group_id, msg_id)
);
INSERT INTO seen_messages_v0018(group_id, msg_id, seen_at_ms, expires_at_ms)
SELECT group_id, msg_id, seen_at_ms, expires_at_ms FROM seen_messages;
DROP TABLE seen_messages;
ALTER TABLE seen_messages_v0018 RENAME TO seen_messages;
CREATE INDEX idx_seen_messages_expiry ON seen_messages(expires_at_ms);

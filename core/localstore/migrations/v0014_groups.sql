-- v0014: group registry and group-scoped sync ledgers.
-- Decision #10: destructive rebuild, no historical data migration.
-- Historical migrations keep their original knot-named schema (A.14): this
-- destructive rebuild is the upgrade boundary, so old peers/columns are not
-- expected to carry their historical names into a fresh database.

CREATE TABLE groups (
  group_id        BLOB PRIMARY KEY,
  kind            INTEGER NOT NULL,          -- 0 shared, 1 local_pair
  state           INTEGER NOT NULL,          -- 0 active, 1 left, 2 revoked
  created_at_ms   INTEGER NOT NULL,
  hub_url         TEXT NOT NULL DEFAULT '',
  hub_quic_url    TEXT NOT NULL DEFAULT '',
  hub_device_id   BLOB,
  hub_id_pub      BLOB
);
CREATE INDEX idx_groups_state ON groups(state, kind);

CREATE TABLE group_members (
  group_id       BLOB NOT NULL,
  device_id      BLOB NOT NULL,
  id_pub         BLOB NOT NULL,
  x_pub          BLOB NOT NULL,
  name           TEXT NOT NULL DEFAULT '',
  platform       INTEGER NOT NULL DEFAULT 0,
  capabilities   INTEGER NOT NULL DEFAULT 0,
  state          INTEGER NOT NULL DEFAULT 0, -- 0 active, 1 revoked/removed
  joined_at_ms   INTEGER NOT NULL,
  last_seen_ms   INTEGER,
  revoked_at_ms  INTEGER,
  PRIMARY KEY (group_id, device_id)
);
CREATE INDEX idx_group_members_state ON group_members(group_id, state);

-- Device display metadata is shared by all groups a device belongs to.
CREATE TABLE devices (
  device_id      BLOB PRIMARY KEY,
  name           TEXT NOT NULL DEFAULT '',
  platform       INTEGER NOT NULL DEFAULT 0,
  capabilities   INTEGER NOT NULL DEFAULT 0,
  last_seen_ms   INTEGER
);

DROP TABLE outbox;
CREATE TABLE outbox (
  msg_id          BLOB PRIMARY KEY,
  group_id        BLOB NOT NULL DEFAULT X'00000000000000000000000000000000',
  kind            TEXT NOT NULL,
  recipients      TINYINT NOT NULL DEFAULT 0,
  payload         BLOB NOT NULL,
  created_at_ms   INTEGER NOT NULL,
  state           INTEGER NOT NULL DEFAULT 0, -- 0=pending 1=sent 2=acked 3=failed
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_try_ms     INTEGER,
  last_error      TEXT,
  expires_at_ms   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_outbox_pending ON outbox(state, group_id, next_try_ms, created_at_ms);
CREATE INDEX idx_outbox_group ON outbox(group_id, state);

DROP TABLE deliveries;
CREATE TABLE deliveries (
  msg_id         BLOB NOT NULL,
  peer_id        BLOB NOT NULL,
  event_id       BLOB NOT NULL,
  group_id       BLOB NOT NULL DEFAULT X'00000000000000000000000000000000',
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
CREATE INDEX idx_deliveries_due ON deliveries(state, next_try_ms);
CREATE INDEX idx_deliveries_event ON deliveries(event_id, peer_id);
CREATE INDEX idx_deliveries_peer ON deliveries(peer_id, state, updated_at_ms);
CREATE INDEX idx_deliveries_group ON deliveries(group_id, state);

DROP TABLE seen_messages;
CREATE TABLE seen_messages (
  group_id       BLOB NOT NULL DEFAULT X'00000000000000000000000000000000',
  msg_id         BLOB NOT NULL,
  seen_at_ms     INTEGER NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (group_id, msg_id)
);
CREATE INDEX idx_seen_messages_expiry ON seen_messages(expires_at_ms);

-- Drop the old single-binding blob; pairing writes the groups table again.
DELETE FROM meta WHERE key = 'hub.binding';

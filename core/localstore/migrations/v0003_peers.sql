-- Device-local member table for pairing/revocation. The hub has its own
-- members table in hub.db; this one is the device's local view only.

CREATE TABLE peers (
  device_id      BLOB PRIMARY KEY,
  group_id        BLOB NOT NULL,
  name           TEXT NOT NULL DEFAULT '',
  platform       INTEGER NOT NULL DEFAULT 0,
  id_pub         BLOB NOT NULL,
  x_pub          BLOB NOT NULL,
  capabilities   INTEGER NOT NULL DEFAULT 0,
  joined_at_ms   INTEGER NOT NULL,
  last_seen_ms   INTEGER,
  state          INTEGER NOT NULL DEFAULT 0, -- 0 active, 1 revoked
  revoked_at_ms  INTEGER
);
CREATE INDEX idx_peers_state ON peers(state);

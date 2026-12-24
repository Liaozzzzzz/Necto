-- Per-device, per-peer content permissions. Local masks are what this device
-- allows; remote masks are the latest signed snapshot received from the peer.
-- A missing row means all content categories are allowed, preserving the
-- behaviour of existing paired devices after upgrade.
CREATE TABLE peer_permissions (
  peer_id         BLOB PRIMARY KEY,
  send_mask       INTEGER NOT NULL DEFAULT 127,
  recv_mask       INTEGER NOT NULL DEFAULT 127,
  remote_send_mask INTEGER NOT NULL DEFAULT 127,
  remote_recv_mask INTEGER NOT NULL DEFAULT 127,
  revision        INTEGER NOT NULL DEFAULT 0,
  remote_revision INTEGER NOT NULL DEFAULT 0,
  updated_at_ms   INTEGER NOT NULL
);

CREATE INDEX idx_peer_permissions_updated ON peer_permissions(updated_at_ms);

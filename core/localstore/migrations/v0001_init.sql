-- Necto local database schema (necto.db).

CREATE TABLE applied_fingerprints (
  fingerprint    BLOB PRIMARY KEY,
  content_id     BLOB NOT NULL,
  expires_at_ms  INTEGER NOT NULL
);

CREATE TABLE clip_contents (
  content_id    BLOB PRIMARY KEY,
  kind          INTEGER NOT NULL,
  size_bytes    INTEGER NOT NULL,
  inline        BLOB,
  preview       TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL,
  last_used_ms  INTEGER NOT NULL
, sensitive INTEGER NOT NULL DEFAULT 0, sensitive_rule TEXT NOT NULL DEFAULT '', degraded_from INTEGER NOT NULL DEFAULT 0);

CREATE TABLE clip_events (
  event_id       BLOB PRIMARY KEY,
  origin         BLOB NOT NULL,
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  seq            INTEGER NOT NULL,
  content_id     BLOB NOT NULL REFERENCES clip_contents(content_id) ON DELETE CASCADE,
  kind           INTEGER NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  received_at_ms INTEGER NOT NULL,
  pinned         INTEGER NOT NULL DEFAULT 0,
  apply_state    INTEGER NOT NULL DEFAULT 0,
  applied_at_ms  INTEGER,
  preview        TEXT NOT NULL DEFAULT ''
, sent_by_user INTEGER NOT NULL DEFAULT 0);

CREATE VIRTUAL TABLE clip_fts USING fts5(
  content_id UNINDEXED,
  body,
  tokenize='trigram'
);

CREATE TABLE "deliveries" (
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

CREATE TABLE devices (
  device_id      BLOB PRIMARY KEY,
  name           TEXT NOT NULL DEFAULT '',
  platform       INTEGER NOT NULL DEFAULT 0,
  capabilities   INTEGER NOT NULL DEFAULT 0,
  last_seen_ms   INTEGER
);

CREATE TABLE file_targets (
  transfer_id   BLOB NOT NULL,
  peer_id       BLOB NOT NULL,
  state         INTEGER NOT NULL DEFAULT 0,
  retry_count   INTEGER NOT NULL DEFAULT 0,
  reason        TEXT NOT NULL DEFAULT '',
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (transfer_id, peer_id)
);

CREATE TABLE file_versions (
  id            TEXT PRIMARY KEY,
  folder_id     BLOB NOT NULL,
  path          TEXT NOT NULL,
  hash          BLOB NOT NULL,
  size          INTEGER NOT NULL,
  mtime_ms      INTEGER NOT NULL,
  archived_path TEXT NOT NULL,
  reason        TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  trashed       INTEGER NOT NULL DEFAULT 0,
  expires_at_ms INTEGER NOT NULL DEFAULT 0,
  restored_at_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE folder_files (
  folder_id     BLOB NOT NULL,
  path          TEXT NOT NULL,
  size          INTEGER NOT NULL,
  mtime_ms      INTEGER NOT NULL,
  hash          BLOB NOT NULL,
  vector        BLOB NOT NULL,
  deleted       INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (folder_id, path)
);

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

CREATE TABLE groups (
  group_id        BLOB PRIMARY KEY,
  kind            INTEGER NOT NULL,          -- 0 shared, 1 local_pair
  state           INTEGER NOT NULL,          -- 0 active, 1 left, 2 revoked
  created_at_ms   INTEGER NOT NULL,
  hub_url         TEXT NOT NULL DEFAULT '',
  hub_quic_url    TEXT NOT NULL DEFAULT '',
  hub_device_id   BLOB,
  hub_id_pub      BLOB
, pending_expires_at_ms INTEGER NOT NULL DEFAULT 0);

CREATE TABLE item_groups (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  group_id       BLOB NOT NULL,
  first_seen_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id, group_id)
);

CREATE TABLE item_state (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  pinned         INTEGER NOT NULL DEFAULT 0,
  read           INTEGER NOT NULL DEFAULT 0,
  deleted        INTEGER NOT NULL DEFAULT 0,
  pin_lamport    INTEGER NOT NULL DEFAULT 0,
  pin_actor      BLOB,
  pin_action     BLOB,
  delete_lamport INTEGER NOT NULL DEFAULT 0,
  delete_actor   BLOB,
  delete_action  BLOB,
  max_lamport    INTEGER NOT NULL DEFAULT 0,
  updated_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id)
);

CREATE TABLE item_state_actions (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  action_id      BLOB NOT NULL,
  applied_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id, action_id)
);

CREATE TABLE items (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  event_id       BLOB NOT NULL UNIQUE,
  content_id     BLOB NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id)
);

CREATE TABLE key_grants_out (
  grant_id       BLOB PRIMARY KEY,
  group_id        BLOB NOT NULL,
  epoch          INTEGER NOT NULL,
  grant_to       BLOB NOT NULL,
  body           BLOB NOT NULL,
  state          INTEGER NOT NULL DEFAULT 0, -- 0=pending 1=acked 2=expired
  attempts       INTEGER NOT NULL DEFAULT 0,
  next_try_ms    INTEGER NOT NULL DEFAULT 0,
  created_at_ms  INTEGER NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  acked_at_ms    INTEGER,
  last_error     TEXT
);

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE "outbox" (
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

CREATE TABLE peer_permissions (
  peer_id         BLOB PRIMARY KEY,
  send_mask       INTEGER NOT NULL DEFAULT 127,
  recv_mask       INTEGER NOT NULL DEFAULT 127,
  remote_send_mask INTEGER NOT NULL DEFAULT 127,
  remote_recv_mask INTEGER NOT NULL DEFAULT 127,
  revision        INTEGER NOT NULL DEFAULT 0,
  remote_revision INTEGER NOT NULL DEFAULT 0,
  updated_at_ms   INTEGER NOT NULL
, send_enabled INTEGER NOT NULL DEFAULT 1, recv_enabled INTEGER NOT NULL DEFAULT 1);

CREATE TABLE pending_item_states (
  group_id       BLOB NOT NULL,
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  action_id      BLOB NOT NULL,
  body           BLOB NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (group_id, origin_device, origin_id, action_id)
);

CREATE TABLE permission_defaults (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  send_mask     INTEGER NOT NULL DEFAULT 127,
  recv_mask     INTEGER NOT NULL DEFAULT 127,
  updated_at_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE "seen_messages" (
  group_id       BLOB NOT NULL,
  msg_id         BLOB NOT NULL,
  seen_at_ms     INTEGER NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (group_id, msg_id)
);

CREATE TABLE tombstones (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id)
);

CREATE TABLE transfers (
  transfer_id     BLOB PRIMARY KEY,
  direction       INTEGER NOT NULL,          -- 0=in 1=out
  state           INTEGER NOT NULL DEFAULT 0,-- 0=offer 1=active 2=done 3=failed 4=cancelled
  name            TEXT NOT NULL,
  size            INTEGER NOT NULL,
  mime            TEXT,
  blob_id         BLOB,
  manifest_digest BLOB,
  manifest        BLOB,
  offer           BLOB NOT NULL,
  sender          BLOB,
  local_path      TEXT,
  created_at_ms   INTEGER NOT NULL,
  updated_at_ms   INTEGER NOT NULL,
  bytes_done      INTEGER NOT NULL DEFAULT 0,
  error           TEXT
, accepted_at_ms INTEGER NOT NULL DEFAULT 0, upload_policy TEXT NOT NULL DEFAULT 'eager', group_id BLOB NOT NULL DEFAULT X'00000000000000000000000000000000', origin_device BLOB, origin_id BLOB);

CREATE INDEX idx_applied_fingerprints_expiry ON applied_fingerprints(expires_at_ms);

CREATE INDEX idx_clip_events_content ON clip_events(content_id);

CREATE UNIQUE INDEX idx_clip_events_origin_id ON clip_events(origin_device, origin_id);

CREATE INDEX idx_clip_events_origin_seq ON clip_events(origin, seq);

CREATE INDEX idx_clip_events_pinned ON clip_events(pinned, received_at_ms DESC);

CREATE INDEX idx_clip_events_time ON clip_events(received_at_ms DESC, event_id DESC);

CREATE INDEX idx_deliveries_due ON deliveries(state, next_try_ms);

CREATE INDEX idx_deliveries_event ON deliveries(event_id, peer_id);

CREATE INDEX idx_deliveries_group ON deliveries(group_id, state);

CREATE INDEX idx_deliveries_peer ON deliveries(peer_id, state, updated_at_ms);

CREATE INDEX idx_file_targets_transfer ON file_targets(transfer_id);

CREATE INDEX idx_file_versions_path ON file_versions(folder_id, path, created_at_ms DESC);

CREATE INDEX idx_file_versions_trash ON file_versions(trashed, expires_at_ms);

CREATE INDEX idx_group_members_state ON group_members(group_id, state);

CREATE INDEX idx_groups_state ON groups(state, kind);

CREATE INDEX idx_item_groups_group ON item_groups(group_id);

CREATE INDEX idx_items_event ON items(event_id);

CREATE INDEX idx_key_grants_out_epoch ON key_grants_out(epoch, state);

CREATE INDEX idx_key_grants_out_pending ON key_grants_out(state, next_try_ms);

CREATE INDEX idx_outbox_group ON outbox(group_id, state);

CREATE INDEX idx_outbox_pending ON outbox(state, group_id, next_try_ms, created_at_ms);

CREATE INDEX idx_peer_permissions_updated ON peer_permissions(updated_at_ms);

CREATE INDEX idx_pending_item_states_expiry ON pending_item_states(expires_at_ms);

CREATE INDEX idx_seen_messages_expiry ON seen_messages(expires_at_ms);

CREATE INDEX idx_tombstones_expiry ON tombstones(expires_at_ms);

CREATE INDEX idx_transfers_group ON transfers(group_id, state);

CREATE INDEX idx_transfers_state ON transfers(state, updated_at_ms);

CREATE TRIGGER clip_fts_delete AFTER DELETE ON clip_contents BEGIN
  DELETE FROM clip_fts WHERE content_id = old.content_id;
END;

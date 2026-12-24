-- v0015: item model (origin_id identity) and per-item group/state tables.
-- Decision #10: destructive rebuild. The historical clip_events rows are not
-- migrated; an upgraded device starts with an empty history and re-pairs.

DROP TABLE clip_events;
-- Old clipboard history is not retained (decision #10); the FTS delete
-- trigger cleans clip_fts as the content rows are removed.
DELETE FROM clip_contents;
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
);
CREATE INDEX idx_clip_events_time ON clip_events(received_at_ms DESC, event_id DESC);
CREATE INDEX idx_clip_events_pinned ON clip_events(pinned, received_at_ms DESC);
CREATE INDEX idx_clip_events_content ON clip_events(content_id);
CREATE INDEX idx_clip_events_origin_seq ON clip_events(origin, seq);
CREATE UNIQUE INDEX idx_clip_events_origin_id ON clip_events(origin_device, origin_id);

CREATE TABLE items (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  event_id       BLOB NOT NULL UNIQUE,
  content_id     BLOB NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id)
);
CREATE INDEX idx_items_event ON items(event_id);

CREATE TABLE item_groups (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  group_id       BLOB NOT NULL,
  first_seen_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id, group_id)
);
CREATE INDEX idx_item_groups_group ON item_groups(group_id);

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

CREATE TABLE tombstones (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id)
);
CREATE INDEX idx_tombstones_expiry ON tombstones(expires_at_ms);

CREATE TABLE pending_item_states (
  group_id       BLOB NOT NULL,
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  action_id      BLOB NOT NULL,
  body           BLOB NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (group_id, origin_device, origin_id, action_id)
);
CREATE INDEX idx_pending_item_states_expiry ON pending_item_states(expires_at_ms);

CREATE TABLE item_state_actions (
  origin_device  BLOB NOT NULL,
  origin_id      BLOB NOT NULL,
  action_id      BLOB NOT NULL,
  applied_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (origin_device, origin_id, action_id)
);

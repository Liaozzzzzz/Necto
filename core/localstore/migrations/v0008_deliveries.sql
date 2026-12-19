-- Per-recipient delivery ledger for local clipboard events. The outbox keeps
-- one envelope per event; deliveries records which peers still need that
-- envelope and whether they acknowledged actually applying it (ClipAck).
CREATE TABLE deliveries (
  event_id       BLOB NOT NULL,
  peer_id        BLOB NOT NULL,
  msg_id         BLOB NOT NULL,
  state          INTEGER NOT NULL DEFAULT 0, -- 0=queued 1=sent 2=acked 3=skipped 4=failed
  attempts       INTEGER NOT NULL DEFAULT 0,
  next_try_ms    INTEGER NOT NULL DEFAULT 0,
  created_at_ms  INTEGER NOT NULL,
  updated_at_ms  INTEGER NOT NULL,
  expires_at_ms  INTEGER NOT NULL,
  acked_at_ms    INTEGER,
  reason         TEXT,
  last_error     TEXT,
  PRIMARY KEY (event_id, peer_id)
);
CREATE INDEX idx_deliveries_due ON deliveries(state, next_try_ms);
CREATE INDEX idx_deliveries_msg ON deliveries(msg_id, state);
CREATE INDEX idx_deliveries_peer ON deliveries(peer_id, state, updated_at_ms);

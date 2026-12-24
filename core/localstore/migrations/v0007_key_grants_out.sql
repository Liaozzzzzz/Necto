-- Outgoing KeyGrants retained until the recipient's KeyAck is observed.
-- KeyAck is delivered by the hub (or replayed after a sender retry), so the
-- sender must keep the original sealed body to retry the exact same grant.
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
CREATE INDEX idx_key_grants_out_pending ON key_grants_out(state, next_try_ms);
CREATE INDEX idx_key_grants_out_epoch ON key_grants_out(epoch, state);

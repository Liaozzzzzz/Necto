-- Durable per-device outbox (docs/storage.md §3.1).
-- payload is the already-serialized Envelope CBOR (content layer ciphertext).
CREATE TABLE outbox (
  msg_id         BLOB PRIMARY KEY,
  kind           TEXT NOT NULL,
  recipients     TINYINT NOT NULL DEFAULT 0,
  payload        BLOB NOT NULL,
  created_at_ms  INTEGER NOT NULL,
  state          INTEGER NOT NULL DEFAULT 0, -- 0=pending 1=sent 2=acked 3=failed
  attempts       INTEGER NOT NULL DEFAULT 0,
  next_try_ms    INTEGER,
  last_error     TEXT
);
CREATE INDEX idx_outbox_pending ON outbox(state, next_try_ms, created_at_ms);

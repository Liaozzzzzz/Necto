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

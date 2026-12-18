-- Durable file-transfer state (docs/storage.md §3.1 transfers).
-- offer is the canonical FileOffer CBOR needed to reconstruct a receiver or
-- sender seed after restart; chunks themselves remain in the local CAS.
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
);
CREATE INDEX idx_transfers_state ON transfers(state, updated_at_ms);

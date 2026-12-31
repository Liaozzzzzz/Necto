-- Unified file transfer ledger: per-target route/retry state and a durable
-- transfer -> chunk reference ledger. The reference rows are what makes local
-- spool cleanup safe when several group copies share one ciphertext chunk.

ALTER TABLE file_targets ADD COLUMN route TEXT NOT NULL DEFAULT '';
ALTER TABLE file_targets ADD COLUMN route_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE file_targets ADD COLUMN next_try_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE file_targets ADD COLUMN last_error TEXT NOT NULL DEFAULT '';
ALTER TABLE file_targets ADD COLUMN last_progress_at_ms INTEGER NOT NULL DEFAULT 0;

CREATE TABLE chunk_refs (
  transfer_id          BLOB NOT NULL,
  chunk_id             BLOB NOT NULL,
  size_bytes           INTEGER NOT NULL CHECK (size_bytes > 0),
  created_at_ms        INTEGER NOT NULL,
  last_progress_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (transfer_id, chunk_id)
);

CREATE INDEX idx_chunk_refs_chunk ON chunk_refs(chunk_id);
CREATE INDEX idx_chunk_refs_progress ON chunk_refs(last_progress_at_ms);
CREATE INDEX idx_file_targets_due ON file_targets(state, next_try_ms);

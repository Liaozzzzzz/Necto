-- v0002: destructive rebuild of group_keys for the knot→group rename
-- (decision #10). Device identity is kept; old group keys are discarded.
DROP TABLE IF EXISTS group_keys;
DROP TABLE IF EXISTS knot_keys;
CREATE TABLE group_keys (
  group_id      BLOB NOT NULL,
  epoch        INTEGER NOT NULL,
  nonce        BLOB NOT NULL CHECK (length(nonce) = 24),
  ciphertext   BLOB NOT NULL,
  stored_at_ms INTEGER NOT NULL,
  PRIMARY KEY (group_id, epoch)
);

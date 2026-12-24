-- Device-local keys.db (docs/security.md §5.4, docs/storage.md §1).
-- The database contains only ciphertext wrapped by the device's master key
-- (KEK). The KEK itself must live in the OS keystore / explicit keyfile.

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE device_identity (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  device_id     BLOB NOT NULL,
  nonce         BLOB NOT NULL CHECK (length(nonce) = 24),
  ciphertext    BLOB NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE group_keys (
  group_id      BLOB NOT NULL,
  epoch        INTEGER NOT NULL,
  nonce        BLOB NOT NULL CHECK (length(nonce) = 24),
  ciphertext   BLOB NOT NULL,
  stored_at_ms INTEGER NOT NULL,
  PRIMARY KEY (group_id, epoch)
);

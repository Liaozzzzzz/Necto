-- File-item content keys for the unified v2 file-transfer format. A key is
-- wrapped under the device KEK and has the same protection boundary as group
-- keys; the plaintext key never appears in necto.db, history, manifests or logs.

CREATE TABLE file_keys (
  scope        TEXT NOT NULL CHECK (scope IN ('transfer', 'item')),
  scope_id     BLOB NOT NULL,
  nonce        BLOB NOT NULL CHECK (length(nonce) = 24),
  ciphertext   BLOB NOT NULL,
  stored_at_ms INTEGER NOT NULL,
  PRIMARY KEY (scope, scope_id)
);

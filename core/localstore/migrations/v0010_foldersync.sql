-- Folder synchronization state, file versions and the recycle bin.
-- folder_files is the per-folder causal state for a relative path. A row is
-- updated after a local change is queued for delivery or a remote change is
-- applied, so a restart never mistakes a synchronized file for a new edit.
CREATE TABLE folder_files (
  folder_id     BLOB NOT NULL,
  path          TEXT NOT NULL,
  size          INTEGER NOT NULL,
  mtime_ms      INTEGER NOT NULL,
  hash          BLOB NOT NULL,
  vector        BLOB NOT NULL,
  deleted       INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (folder_id, path)
);

-- Every overwritten or remote-deleted file is copied into an archive before
-- the live path changes. trashed=0 rows are path versions; trashed=1 rows are
-- recycle-bin entries with an expires_at_ms after which they may be purged.
CREATE TABLE file_versions (
  id            TEXT PRIMARY KEY,
  folder_id     BLOB NOT NULL,
  path          TEXT NOT NULL,
  hash          BLOB NOT NULL,
  size          INTEGER NOT NULL,
  mtime_ms      INTEGER NOT NULL,
  archived_path TEXT NOT NULL,
  reason        TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  trashed       INTEGER NOT NULL DEFAULT 0,
  expires_at_ms INTEGER NOT NULL DEFAULT 0,
  restored_at_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_file_versions_path ON file_versions(folder_id, path, created_at_ms DESC);
CREATE INDEX idx_file_versions_trash ON file_versions(trashed, expires_at_ms);

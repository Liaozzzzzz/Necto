-- v0004: legacy SHA-256 local content ids are rewritten to necto/1 BLAKE3
-- ContentIds by the Go migration hook in the same transaction. This SQL is an
-- intentional no-op statement so the migration has a normal versioned file.
UPDATE meta SET value = value WHERE 0;

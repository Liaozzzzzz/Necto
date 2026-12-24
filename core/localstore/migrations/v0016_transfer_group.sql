-- v0016: transfers are group-scoped copies of one logical file item.
ALTER TABLE transfers ADD COLUMN group_id BLOB NOT NULL DEFAULT X'00000000000000000000000000000000';
ALTER TABLE transfers ADD COLUMN origin_device BLOB;
ALTER TABLE transfers ADD COLUMN origin_id BLOB;
CREATE INDEX idx_transfers_group ON transfers(group_id, state);

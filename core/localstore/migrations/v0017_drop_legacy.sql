-- v0017: remove the dead pre-multi-group schema left behind by v0014.
-- v14+ reads membership and device metadata from group_members/devices.
DROP TABLE IF EXISTS peers;
DROP INDEX IF EXISTS idx_peers_state;
DELETE FROM meta WHERE key = 'hub.binding';

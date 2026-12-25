-- v0019: local-pair groups created for an invitation start in a pending state.
-- They are not active until the second device is admitted, and are removed
-- when their invitation expires.
ALTER TABLE groups ADD COLUMN pending_expires_at_ms INTEGER NOT NULL DEFAULT 0;

-- Old active local groups are unchanged (state 0, no pending expiry).

-- One logical message/file thread per admin queue row. New senders set
-- envelopes.thread_id to the transfer id for FileOffer/FileAccept/FileDone/
-- FileCancel; everything else falls back to its own msg_id (one row each).
ALTER TABLE envelopes ADD COLUMN thread_id BLOB;
UPDATE envelopes SET thread_id = msg_id WHERE thread_id IS NULL;
CREATE INDEX idx_envelopes_thread ON envelopes(thread_id, envelope_id);

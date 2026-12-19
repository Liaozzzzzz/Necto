-- Sender-side lazy upload state. Older transfers default to eager and are not
-- considered accepted; a FileAccept records accepted_at_ms for lazy resumes.
ALTER TABLE transfers ADD COLUMN accepted_at_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transfers ADD COLUMN upload_policy TEXT NOT NULL DEFAULT 'eager';

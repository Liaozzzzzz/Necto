-- Persist each target's automatic retry budget. Existing rows adopt the
-- default of five automatic retries (the initial attempt is not counted).
ALTER TABLE file_targets ADD COLUMN retry_budget INTEGER NOT NULL DEFAULT 5;

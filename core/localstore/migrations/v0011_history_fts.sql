-- Clipboard content metadata and full-text search.
--
-- Content rows carry the sensitivity flag/rule and optional degraded_from
-- marker so history can show them and the FTS index can exclude sensitive
-- content. clip_fts indexes only text and HTML content, with the trigram
-- tokenizer so Chinese and arbitrary substring searches work for queries of
-- three or more characters. Shorter queries use the inline substring path.
ALTER TABLE clip_contents ADD COLUMN sensitive INTEGER NOT NULL DEFAULT 0;
ALTER TABLE clip_contents ADD COLUMN sensitive_rule TEXT NOT NULL DEFAULT '';
ALTER TABLE clip_contents ADD COLUMN degraded_from INTEGER NOT NULL DEFAULT 0;

CREATE VIRTUAL TABLE clip_fts USING fts5(
  content_id UNINDEXED,
  body,
  tokenize='trigram'
);

INSERT INTO clip_fts(content_id, body)
SELECT content_id, CAST(inline AS TEXT)
FROM clip_contents
WHERE sensitive = 0 AND kind IN (0, 1) AND inline IS NOT NULL AND length(inline) > 0;

CREATE TRIGGER clip_fts_delete AFTER DELETE ON clip_contents BEGIN
  DELETE FROM clip_fts WHERE content_id = old.content_id;
END;

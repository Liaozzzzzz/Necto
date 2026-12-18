package localstore

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"

	"github.com/liaozzzzzz/necto/core/ids"
)

// migrateProtocolContentIDs rewrites local clipboard content addresses from
// the temporary SHA-256(kind||0||inline) scheme used by the local-only desktop
// milestone to the necto/1 ContentId derivation. It runs inside the v4
// migration transaction, so either every event and content row is converted or
// the schema remains at v3.
//
// Only inline rows can be rewritten: the v1 schema never stored blob-only
// content, so there is no local payload to hash in that case.
func migrateProtocolContentIDs(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, `
		SELECT content_id, kind, size_bytes, inline, preview, created_at_ms, last_used_ms
		  FROM clip_contents ORDER BY content_id`)
	if err != nil {
		return fmt.Errorf("read clip contents: %w", err)
	}
	type contentRow struct {
		oldID       []byte
		kind        int
		sizeBytes   int64
		inline      []byte
		preview     string
		createdAtMs int64
		lastUsedMs  int64
	}
	var contents []contentRow
	for rows.Next() {
		var r contentRow
		if err := rows.Scan(&r.oldID, &r.kind, &r.sizeBytes, &r.inline, &r.preview,
			&r.createdAtMs, &r.lastUsedMs); err != nil {
			_ = rows.Close()
			return fmt.Errorf("scan clip content: %w", err)
		}
		if r.inline != nil {
			r.inline = append([]byte(nil), r.inline...)
		}
		contents = append(contents, r)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fmt.Errorf("iterate clip contents: %w", err)
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("close clip contents cursor: %w", err)
	}

	for _, r := range contents {
		if r.inline == nil {
			continue
		}
		newID := ids.ContentID(uint8(r.kind), r.inline)
		if len(r.oldID) == ids.ContentIDSize && bytes.Equal(r.oldID, newID) {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO clip_contents(content_id, kind, size_bytes, inline, preview, created_at_ms, last_used_ms)
			VALUES (?,?,?,?,?,?,?)
			ON CONFLICT(content_id) DO UPDATE SET
			  kind=excluded.kind, size_bytes=excluded.size_bytes, inline=excluded.inline,
			  preview=excluded.preview, last_used_ms=MAX(last_used_ms, excluded.last_used_ms)`,
			newID, r.kind, r.sizeBytes, r.inline, r.preview, r.createdAtMs, r.lastUsedMs); err != nil {
			return fmt.Errorf("insert rewritten content: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE clip_events SET content_id = ? WHERE content_id = ?`, newID, r.oldID); err != nil {
			return fmt.Errorf("rewrite event content ids: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM clip_contents WHERE content_id = ?`, r.oldID); err != nil {
			return fmt.Errorf("delete legacy content row: %w", err)
		}
	}
	// Applied fingerprints were derived from the old content ids. They are
	// short-lived loop-prevention rows, so clearing them is safer than leaving
	// entries that can never match again. Seen message ids do not depend on
	// the content address.
	if _, err := tx.ExecContext(ctx, `DELETE FROM applied_fingerprints`); err != nil {
		return fmt.Errorf("clear old applied fingerprints: %w", err)
	}
	return nil
}

package localstore

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
)

// syncContentFTS keeps the standalone trigram FTS table in step with one
// content row. Only non-sensitive text and HTML are indexed; the table has no
// external-content binding, so a delete/reinsert pair is deterministic.
func syncContentFTS(ctx context.Context, tx *sql.Tx, contentID []byte, kind int, inline []byte, sensitive bool) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM clip_fts WHERE content_id = ?`, contentID); err != nil {
		return fmt.Errorf("localstore: clear content fts: %w", err)
	}
	if sensitive || len(inline) == 0 || (kind != 0 && kind != 1) {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO clip_fts(content_id, body) VALUES (?,?)`,
		contentID, string(inline)); err != nil {
		return fmt.Errorf("localstore: index content fts: %w", err)
	}
	return nil
}

// ftsPhraseQuery wraps user input as one FTS5 phrase. Trigram matching is a
// substring search, and quoting prevents FTS operators (AND, OR, NEAR, *,
// parentheses) from being interpreted as query syntax.
func ftsPhraseQuery(q string) string {
	return `"` + strings.ReplaceAll(q, `"`, `""`) + `"`
}

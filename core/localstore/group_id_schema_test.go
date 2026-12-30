package localstore

import (
	"context"
	"database/sql"
	"testing"
)

func TestGroupScopedLedgersRequireAnExplicitGroupID(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	for _, table := range []string{"outbox", "deliveries", "seen_messages"} {
		var dflt sql.NullString
		err := st.db.QueryRowContext(ctx,
			`SELECT dflt_value FROM pragma_table_info(?) WHERE name = 'group_id'`, table).Scan(&dflt)
		if err != nil {
			t.Fatalf("read %s.group_id definition: %v", table, err)
		}
		if dflt.Valid && dflt.String != "" {
			t.Fatalf("%s.group_id still has DEFAULT %q", table, dflt.String)
		}
	}
}

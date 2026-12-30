// Package sqlmigrate applies ordered SQL schema migrations to a SQLite database.
package sqlmigrate

import (
	"context"
	"database/sql"
	"fmt"
	"io/fs"
	"regexp"
	"sort"
	"strconv"
)

var migrationName = regexp.MustCompile(`^v([0-9]{4})_.*\.sql$`)

type migration struct {
	version int
	name    string
	sql     string
}

// Apply applies every migrations/vNNNN_*.sql file newer than the database's
// PRAGMA user_version. Each version runs in its own transaction.
func Apply(ctx context.Context, db *sql.DB, fsys fs.FS, label string) error {
	entries, err := fs.ReadDir(fsys, "migrations")
	if err != nil {
		return fmt.Errorf("%s: read migrations: %w", label, err)
	}
	list := make([]migration, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !migrationName.MatchString(name) {
			if entry.IsDir() || len(name) < 4 || name[len(name)-4:] != ".sql" {
				continue
			}
			return fmt.Errorf("%s: invalid migration filename %q", label, name)
		}
		matches := migrationName.FindStringSubmatch(name)
		v, err := strconv.Atoi(matches[1])
		if err != nil || v <= 0 {
			return fmt.Errorf("%s: invalid migration version in %q", label, name)
		}
		body, err := fs.ReadFile(fsys, "migrations/"+name)
		if err != nil {
			return fmt.Errorf("%s: read migration %q: %w", label, name, err)
		}
		list = append(list, migration{version: v, name: name, sql: string(body)})
	}
	if len(list) == 0 {
		return fmt.Errorf("%s: no migrations embedded", label)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].version < list[j].version })
	for i := 1; i < len(list); i++ {
		if list[i].version <= list[i-1].version {
			return fmt.Errorf("%s: duplicate migration version %d", label, list[i].version)
		}
	}

	var current int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&current); err != nil {
		return fmt.Errorf("%s: read schema version: %w", label, err)
	}
	latest := list[len(list)-1].version
	if current > latest {
		return fmt.Errorf("%s: database schema v%d is incompatible with this binary (latest supported v%d); refusing to start", label, current, latest)
	}
	for _, m := range list {
		if m.version <= current {
			continue
		}
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("%s: begin migration v%d: %w", label, m.version, err)
		}
		if _, err := tx.ExecContext(ctx, m.sql); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("%s: migration %s: %w", label, m.name, err)
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", m.version)); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("%s: set schema version %d: %w", label, m.version, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("%s: commit migration %s: %w", label, m.name, err)
		}
	}
	return nil
}

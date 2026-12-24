package db_test

import (
	"context"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// What is in a database from before notes could be pinned, put away and listed other than by
// hand stays as it was, there and back: by hand, in its order, with the usual icons.
func TestNotesFromBeforeTheirOrder(t *testing.T) {
	dbtest.EachURL(t, func(t *testing.T, rawURL string) {
		ctx := context.Background()
		d, err := db.Open(ctx, rawURL)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = d.Close() }()
		if n, err := d.MigrateTo(ctx, 4); err != nil || n != 4 {
			t.Fatalf("to the fourth: %d, %v", n, err)
		}
		exec := func(query string) {
			t.Helper()
			if _, err := d.ExecContext(ctx, query); err != nil {
				t.Fatalf("%s: %v", query, err)
			}
		}
		const now = "'2026-01-02 03:04:05'"
		exec("INSERT INTO users (id, email, name, created_at, updated_at) VALUES ('ann', 'ann@example.com', 'Ann', " + now + ", " + now + ")")
		exec("INSERT INTO notebooks (id, name, slug, is_personal, created_at, updated_at) VALUES ('l', 'L', 'l', FALSE, " + now + ", " + now + ")")
		exec("INSERT INTO subnotebooks (id, notebook_id, name, description, color, sort_key, clocks, created_at, updated_at) VALUES ('p', 'l', 'P', 'About', 'teal', 'a0', '{\"name\":\"c\"}', " + now + ", " + now + ")")
		exec("INSERT INTO notes (id, notebook_id, subnotebook_id, created_by, changed_by, title, body, aliases, tags, day, sort_key, clocks, created_at, updated_at) VALUES ('n', 'l', 'p', 'ann', 'ann', 'T', 'Text', '[\"x\"]', '[\"house\"]', '2026-01-02', 'a1', '{\"title\":\"c\"}', " + now + ", " + now + ")")
		read := func(query string) (out string) {
			t.Helper()
			if err := d.QueryRowContext(ctx, query).Scan(&out); err != nil {
				t.Fatal(err)
			}
			return out
		}
		all := func() string {
			return read("SELECT name || '|' || description || '|' || color || '|' || sort_key || '|' || clocks || '|' || CAST(updated_at AS TEXT) FROM subnotebooks") + "\n" +
				read("SELECT created_by || '|' || changed_by || '|' || title || '|' || body || '|' || aliases || '|' || tags || '|' || day || '|' || sort_key || '|' || clocks || '|' || CAST(updated_at AS TEXT) FROM notes")
		}
		was := all()
		if _, err := d.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		if is := all(); is != was {
			t.Errorf("it is %q, want %q", is, was)
		}
		if got := read("SELECT sort_by || '|' || icon || '|' FROM subnotebooks") + read("SELECT icon || '|' || COALESCE(CAST(pinned_at AS TEXT), 'no') || '|' || COALESCE(CAST(archived_at AS TEXT), 'no') FROM notes"); got != "hand|||no|no" {
			t.Errorf("they begin as %q", got)
		}
		exec("UPDATE notes SET pinned_at = " + now + ", archived_at = " + now + ", icon = 'house'")
		exec("UPDATE subnotebooks SET sort_by = 'name', icon = 'house'")
		exec("INSERT INTO favorites (id, notebook_id, user_id, note_id, sort_key, clocks, created_at, updated_at) VALUES ('f', 'l', 'ann', 'n', 'a0', '{}', " + now + ", " + now + ")")
		if err := d.MigrateDownTo(ctx, 4); err != nil {
			t.Fatal(err)
		}
		if is := all(); is != was {
			t.Errorf("back again, it is %q, want %q", is, was)
		}
		if _, err := d.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	})
}

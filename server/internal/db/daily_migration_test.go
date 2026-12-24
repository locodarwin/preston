package db_test

import (
	"context"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// The notes of a database from before daily notes are of no day, and all else of them
// stays, there and back.
func TestNotesFromBeforeDailyNotes(t *testing.T) {
	dbtest.EachURL(t, func(t *testing.T, rawURL string) {
		ctx := context.Background()
		d, err := db.Open(ctx, rawURL)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = d.Close() }()
		if n, err := d.MigrateTo(ctx, 3); err != nil || n != 3 {
			t.Fatalf("to the third: %d, %v", n, err)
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
		exec("INSERT INTO subnotebooks (id, notebook_id, name, sort_key, clocks, created_at, updated_at) VALUES ('p', 'l', 'P', 'a0', '{}', " + now + ", " + now + ")")
		exec("INSERT INTO notes (id, notebook_id, subnotebook_id, created_by, changed_by, title, body, aliases, tags, sort_key, clocks, created_at, updated_at) VALUES ('n', 'l', 'p', 'ann', 'ann', 'T', 'Text', '[\"x\"]', '[\"house\"]', 'a0', '{\"title\":\"c\"}', " + now + ", " + now + ")")
		const all = "id || '|' || created_by || '|' || changed_by || '|' || title || '|' || body || '|' || aliases || '|' || tags || '|' || sort_key || '|' || clocks || '|' || CAST(updated_at AS TEXT)"
		read := func(what string) (out string) {
			t.Helper()
			if err := d.QueryRowContext(ctx, "SELECT "+what+" FROM notes WHERE id = 'n'").Scan(&out); err != nil {
				t.Fatal(err)
			}
			return out
		}
		was := read(all)
		if _, err := d.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		if day := read("COALESCE(day, 'none')"); day != "none" {
			t.Errorf("a note from before is of %q", day)
		}
		if is := read(all); is != was {
			t.Errorf("the note is %q, want %q", is, was)
		}
		exec("UPDATE notes SET day = '2026-12-22'")
		if err := d.MigrateDownTo(ctx, 3); err != nil {
			t.Fatal(err)
		}
		if is := read(all); is != was {
			t.Errorf("back again, the note is %q, want %q", is, was)
		}
		if _, err := d.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	})
}

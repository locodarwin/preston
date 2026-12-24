package db_test

import (
	"context"
	"database/sql"
	"slices"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A database from before search, with notes in it, learns who last changed each: the last
// one who wrote in it, or whoever made it. All else stays, there and back.
func TestNotesFromBeforeSearch(t *testing.T) {
	dbtest.EachURL(t, func(t *testing.T, rawURL string) {
		ctx := context.Background()
		d, err := db.Open(ctx, rawURL)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = d.Close() }()
		if n, err := d.MigrateTo(ctx, 2); err != nil || n != 2 {
			t.Fatalf("to the second: %d, %v", n, err)
		}
		exec := func(query string) {
			t.Helper()
			if _, err := d.ExecContext(ctx, query); err != nil {
				t.Fatalf("%s: %v", query, err)
			}
		}
		const now = "'2026-01-02 03:04:05'"
		for _, u := range []string{"ann", "ben"} {
			exec("INSERT INTO users (id, email, name, created_at, updated_at) VALUES ('" + u + "', '" + u + "@example.com', 'U', " + now + ", " + now + ")")
		}
		exec("INSERT INTO notebooks (id, name, slug, is_personal, created_at, updated_at) VALUES ('l', 'L', 'l', FALSE, " + now + ", " + now + ")")
		exec("INSERT INTO subnotebooks (id, notebook_id, name, sort_key, clocks, created_at, updated_at) VALUES ('p', 'l', 'P', 'a0', '{}', " + now + ", " + now + ")")
		for _, n := range []string{"written", "made", "nobody"} {
			exec("INSERT INTO notes (id, notebook_id, subnotebook_id, created_by, title, body, aliases, tags, sort_key, clocks, created_at, updated_at) VALUES ('" +
				n + "', 'l', 'p', 'ann', 'T', 'Text', '[\"x\"]', '[\"house\"]', 'a0', '{\"title\":\"c\"}', " + now + ", " + now + ")")
		}
		version := func(id, note, actor, at string) {
			exec("INSERT INTO note_versions (id, notebook_id, note_id, actor_id, body, created_at, updated_at) VALUES ('" + id + "', 'l', '" + note + "', " + actor + ", 'Text', '" + at + "', '" + at + "')")
		}
		version("v1", "written", "'ann'", "2026-01-03 00:00:00")
		version("v2", "written", "'ben'", "2026-01-04 00:00:00")
		// Someone whose account is gone wrote last.
		version("v3", "written", "NULL", "2026-01-05 00:00:00")
		version("v4", "nobody", "NULL", "2026-01-05 00:00:00")

		read := func(what string) []string {
			t.Helper()
			rows, err := d.QueryContext(ctx, "SELECT "+what+" FROM notes ORDER BY id")
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = rows.Close() }()
			var out []string
			for rows.Next() {
				var s sql.NullString
				if err := rows.Scan(&s); err != nil {
					t.Fatal(err)
				}
				out = append(out, s.String)
			}
			return out
		}
		const all = "id || '|' || created_by || '|' || title || '|' || body || '|' || aliases || '|' || tags || '|' || clocks || '|' || CAST(updated_at AS TEXT)"
		was := read(all)
		if _, err := d.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		if got := read("changed_by"); !slices.Equal(got, []string{"ann", "ann", "ben"}) {
			t.Errorf("made, nobody and written were last changed by %v", got)
		}
		if is := read(all); len(is) != 3 || !slices.Equal(is, was) {
			t.Errorf("the notes are %v, want %v", is, was)
		}
		exec("INSERT INTO saved_searches (id, notebook_id, user_id, name, query, sort_key, clocks, created_at, updated_at) VALUES ('s', 'l', 'ann', 'Frames', 'frame', 'a0', '{}', " + now + ", " + now + ")")
		if err := d.MigrateDownTo(ctx, 2); err != nil {
			t.Fatal(err)
		}
		if is := read(all); !slices.Equal(is, was) {
			t.Errorf("back again, the notes are %v, want %v", is, was)
		}
		if _, err := d.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	})
}

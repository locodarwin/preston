package db_test

import (
	"context"
	"slices"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A database from before there were tags, with notes and a template in it, gets them: each
// keeps all it had and has none, and may be given some. Going back leaves the notes too.
func TestNotesFromBeforeTags(t *testing.T) {
	dbtest.EachURL(t, func(t *testing.T, rawURL string) {
		ctx := context.Background()
		d, err := db.Open(ctx, rawURL)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = d.Close() }()
		if n, err := d.MigrateTo(ctx, 1); err != nil || n != 1 {
			t.Fatalf("to the first: %d, %v", n, err)
		}
		exec := func(query string) {
			t.Helper()
			if _, err := d.ExecContext(ctx, query); err != nil {
				t.Fatalf("%s: %v", query, err)
			}
		}
		exec("INSERT INTO users (id, email, name, created_at, updated_at) VALUES ('u', 'u@example.com', 'U', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)")
		exec("INSERT INTO notebooks (id, name, slug, is_personal, created_at, updated_at) VALUES ('l', 'L', 'l', FALSE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)")
		exec("INSERT INTO subnotebooks (id, notebook_id, name, sort_key, clocks, created_at, updated_at) VALUES ('p', 'l', 'P', 'a0', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)")
		const cols = "(id, notebook_id, subnotebook_id, unfiled_by, created_by, title, body, aliases, sort_key, deleted_at, clocks, created_at, updated_at)"
		exec("INSERT INTO notes " + cols + " VALUES ('filed', 'l', 'p', NULL, 'u', 'Tides', 'High at #noon', '[\"Ebb\"]', 'a0', NULL, '{\"title\":\"c\"}', '2026-01-02 03:04:05', '2026-01-02 03:04:05')")
		exec("INSERT INTO notes " + cols + " VALUES ('unfiled', 'l', NULL, 'u', 'u', '', 'x', '[]', 'a1', '2026-02-02 03:04:05', '{}', '2026-01-02 03:04:05', '2026-01-02 03:04:05')")
		exec("INSERT INTO note_templates (id, notebook_id, name, color, fields, body, sort_key, clocks, created_at, updated_at) VALUES" +
			" ('t', 'l', 'Repair', 'blue', '[{\"id\":\"f\",\"name\":\"Cost\",\"kind\":\"number\"}]', '## Steps', 'a0', '{\"name\":\"c\"}', '2026-01-02 03:04:05', '2026-01-02 03:04:05')")
		read := func() []string {
			t.Helper()
			rows, err := d.QueryContext(ctx, "SELECT id || '|' || title || '|' || body || '|' || aliases || '|' || sort_key || '|' || clocks || '|' ||"+
				" CASE WHEN deleted_at IS NULL THEN 'live' ELSE 'trash' END FROM notes"+
				" UNION ALL SELECT 'z' || id || '|' || name || '|' || color || '|' || fields || '|' || body || '|' || sort_key || '|' || clocks FROM note_templates ORDER BY 1")
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = rows.Close() }()
			var out []string
			for rows.Next() {
				var s string
				if err := rows.Scan(&s); err != nil {
					t.Fatal(err)
				}
				out = append(out, s)
			}
			return out
		}
		same := func(when string, was []string) {
			t.Helper()
			is := read()
			if len(is) != 3 || !slices.Equal(is, was) {
				t.Errorf("%s: %v, want %v", when, is, was)
			}
		}
		was := read()
		if n, err := d.Migrate(ctx); err != nil || n < 1 {
			t.Fatalf("to the newest: %d, %v", n, err)
		}
		same("with tags", was)
		var none int
		if err := d.QueryRowContext(ctx, "SELECT count(*) FROM notes WHERE tags = '[]'").Scan(&none); err != nil || none != 2 {
			t.Errorf("%d notes have no tags (%v), want both", none, err)
		}
		if err := d.QueryRowContext(ctx, "SELECT count(*) FROM note_templates WHERE tags = '[]'").Scan(&none); err != nil || none != 1 {
			t.Errorf("%d templates have no tags (%v), want the one", none, err)
		}
		exec("UPDATE note_templates SET tags = '[\"house\"]'")
		exec("UPDATE notes SET tags = '[\"house/roof\"]' WHERE id = 'filed'")
		if err := d.MigrateDownTo(ctx, 1); err != nil {
			t.Fatal(err)
		}
		same("back without them", was)
		if _, err := d.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		same("and with them again", was)
	})
}

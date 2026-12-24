package db_test

import (
	"context"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A history from before its versions could have names is all there after, with none, and
// there again on the way back.
func TestHistoryFromBeforeNames(t *testing.T) {
	dbtest.EachURL(t, func(t *testing.T, rawURL string) {
		ctx := context.Background()
		d, err := db.Open(ctx, rawURL)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = d.Close() }()
		if n, err := d.MigrateTo(ctx, 5); err != nil || n != 5 {
			t.Fatalf("to the fifth: %d, %v", n, err)
		}
		const now = "'2026-01-02 03:04:05'"
		for _, query := range []string{
			"INSERT INTO users (id, email, name, created_at, updated_at) VALUES ('ann', 'ann@example.com', 'Ann', " + now + ", " + now + ")",
			"INSERT INTO notebooks (id, name, slug, is_personal, created_at, updated_at) VALUES ('l', 'L', 'l', FALSE, " + now + ", " + now + ")",
			"INSERT INTO notes (id, notebook_id, unfiled_by, created_by, changed_by, title, body, aliases, tags, sort_key, clocks, created_at, updated_at) VALUES ('n', 'l', 'ann', 'ann', 'ann', 'T', 'Text', '[]', '[]', 'a1', '{}', " + now + ", " + now + ")",
			"INSERT INTO note_versions (id, notebook_id, note_id, actor_id, body, event, created_at, updated_at) VALUES ('v', 'l', 'n', 'ann', 'Words', '', " + now + ", " + now + ")",
		} {
			if _, err := d.ExecContext(ctx, query); err != nil {
				t.Fatalf("%s: %v", query, err)
			}
		}
		read := func(query string) (out string) {
			t.Helper()
			if err := d.QueryRowContext(ctx, query).Scan(&out); err != nil {
				t.Fatal(err)
			}
			return out
		}
		const all = "SELECT id || '|' || note_id || '|' || actor_id || '|' || body || '|' || event || '|' || CAST(updated_at AS TEXT) FROM note_versions"
		was := read(all)
		if _, err := d.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		if is, name := read(all), read("SELECT name FROM note_versions"); is != was || name != "" {
			t.Errorf("it is %q, named %q, want %q", is, name, was)
		}
		if err := d.MigrateDownTo(ctx, 5); err != nil {
			t.Fatal(err)
		}
		if is := read(all); is != was {
			t.Errorf("back again, it is %q, want %q", is, was)
		}
	})
}

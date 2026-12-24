package db_test

import (
	"context"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// People and tokens from before bots stay as they were, there and back.
func TestPeopleFromBeforeBots(t *testing.T) {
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
		exec := func(query string) {
			t.Helper()
			if _, err := d.ExecContext(ctx, query); err != nil {
				t.Fatalf("%s: %v", query, err)
			}
		}
		read := func(query string) (out string) {
			t.Helper()
			if err := d.QueryRowContext(ctx, query).Scan(&out); err != nil {
				t.Fatalf("%s: %v", query, err)
			}
			return out
		}
		const now = "'2026-01-02 03:04:05'"
		exec("INSERT INTO users (id, email, name, created_at, updated_at) VALUES ('ann', 'ann@example.com', 'Ann', " + now + ", " + now + ")")
		exec("INSERT INTO api_tokens (id, user_id, name, token_hash, can_write, created_at) VALUES ('t', 'ann', 'Script', 'h', TRUE, " + now + ")")
		all := func() string {
			return read("SELECT email || '|' || name || '|' || CAST(updated_at AS TEXT) FROM users WHERE id = 'ann'") + read("SELECT user_id || '|' || name || '|' || CAST(can_write AS TEXT) FROM api_tokens")
		}
		was := all()
		if _, err := d.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		if is := all() + read("SELECT COALESCE(bot_of, '') FROM users"); is != was {
			t.Errorf("it is %q, want %q", is, was)
		}
		if err := d.MigrateDownTo(ctx, 5); err != nil {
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

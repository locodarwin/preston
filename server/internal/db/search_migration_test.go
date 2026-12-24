package db_test

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// A database from before search, with notes in it, learns who last changed each: the last
// one who wrote in it, or whoever made it. All else stays, there and back. A device that has
// a copy of the notes hears of those that someone else changed.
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
		exec("INSERT INTO notebooks (id, name, slug, is_personal, change_seq, created_at, updated_at) VALUES ('l', 'L', 'l', FALSE, 7, " + now + ", " + now + ")")
		exec("INSERT INTO notebooks (id, name, slug, is_personal, change_seq, created_at, updated_at) VALUES ('m', 'M', 'm', FALSE, 3, " + now + ", " + now + ")")
		exec("INSERT INTO memberships (notebook_id, user_id, role, created_at) VALUES ('l', 'ann', 'owner', " + now + ")")
		exec("INSERT INTO subnotebooks (id, notebook_id, name, sort_key, clocks, created_at, updated_at) VALUES ('p', 'l', 'P', 'a0', '{}', " + now + ", " + now + ")")
		for _, n := range []string{"written", "made", "nobody", "locked", "longer", "tagged"} {
			exec("INSERT INTO notes (id, notebook_id, subnotebook_id, created_by, title, body, aliases, tags, sort_key, clocks, created_at, updated_at) VALUES ('" +
				n + "', 'l', 'p', 'ann', 'T', 'Text', '[\"x\"]', '[\"house\"]', 'a0', '{\"title\":\"c\"}', " + now + ", " + now + ")")
		}
		exec("INSERT INTO notes (id, notebook_id, unfiled_by, created_by, title, sort_key, clocks, created_at, updated_at) VALUES ('unfiled', 'l', 'ann', 'ann', 'T', 'a0', '{}', " + now + ", " + now + ")")
		event := func(id, note, actor, event, from, to string) {
			exec("INSERT INTO note_versions (id, notebook_id, note_id, actor_id, body, event, created_at, updated_at) VALUES ('" + id + "', 'l', '" + note + "', " + actor + ", 'Text', '" + event + "', '" + from + "', '" + to + "')")
		}
		version := func(id, note, actor, at string) { event(id, note, actor, "", at, at) }
		version("v1", "written", "'ann'", "2026-01-03 00:00:00")
		version("v2", "written", "'ben'", "2026-01-04 00:00:00")
		// Someone whose account is gone wrote last.
		version("v3", "written", "NULL", "2026-01-05 00:00:00")
		version("v4", "nobody", "NULL", "2026-01-05 00:00:00")
		// Ben only locked it, after ann wrote.
		version("v5", "locked", "'ann'", "2026-01-03 00:00:00")
		event("v6", "locked", "'ben'", "locked", "2026-01-04 00:00:00", "2026-01-04 00:00:00")
		event("v7", "locked", "'ben'", "unlocked", "2026-01-05 00:00:00", "2026-01-05 00:00:00")
		// Ben began before ann did, and went on after.
		event("v8", "longer", "'ben'", "", "2026-01-03 00:00:00", "2026-01-03 00:09:00")
		event("v9", "longer", "'ann'", "", "2026-01-03 00:05:00", "2026-01-03 00:06:00")
		version("va", "tagged", "'ann'", "2026-01-03 00:00:00")
		event("vb", "tagged", "'ben'", "tagged", "2026-01-04 00:00:00", "2026-01-04 00:00:00")
		version("vc", "unfiled", "'ben'", "2026-01-03 00:00:00")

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
		if got := read("changed_by"); !slices.Equal(got, []string{"ann", "ben", "ann", "ann", "ben", "ben", "ben"}) {
			t.Errorf("locked, longer, made, nobody, tagged, unfiled and written were last changed by %v", got)
		}
		pulled, err := syncer.New(store.New(d), slog.New(slog.DiscardHandler), nil).Pull(ctx, "ann", "l", 7)
		if err != nil {
			t.Fatal(err)
		}
		var heard []string
		for _, c := range pulled.Changes {
			heard = append(heard, fmt.Sprint(c.Seq, c.Entity, " ", c.ID, " ", c.Fields, len(c.Clocks["changed_by"])))
		}
		if want := []string{
			"8note longer map[changed_by:ben] 25", "9note tagged map[changed_by:ben] 25",
			"10note unfiled map[changed_by:ben] 25", "11note written map[changed_by:ben] 25",
		}; !slices.Equal(heard, want) {
			t.Errorf("a device hears %q, want %q", heard, want)
		}
		var seq int
		if err := d.QueryRowContext(ctx, "SELECT change_seq FROM notebooks WHERE id = 'm'").Scan(&seq); err != nil || seq != 3 {
			t.Errorf("a notebook without notes is at %d, %v", seq, err)
		}
		if is := read(all); len(is) != 7 || !slices.Equal(is, was) {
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

// Two servers that start on one database at once: one migrates it, the other waits for that.
func TestTwoMigrateAtOnce(t *testing.T) {
	dbtest.EachURL(t, func(t *testing.T, rawURL string) {
		if !strings.HasPrefix(rawURL, "postgres") {
			t.Skip("a SQLite database has one server, which holds a lock on its folder")
		}
		ctx := context.Background()
		first, err := db.Open(ctx, rawURL)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = first.Close() }()
		if _, err := first.MigrateTo(ctx, 1); err != nil {
			t.Fatal(err)
		}
		_, latest, err := first.SchemaVersion(ctx)
		if err != nil {
			t.Fatal(err)
		}
		const servers = 4
		ran, failed := make(chan int, servers), make(chan error, servers)
		for range servers {
			go func() {
				d, err := db.Open(ctx, rawURL)
				n := 0
				if err == nil {
					n, err = d.Migrate(ctx)
					_ = d.Close()
				}
				ran <- n
				failed <- err
			}()
		}
		all := 0
		for range servers {
			all += <-ran
			if err := <-failed; err != nil {
				t.Error(err)
			}
		}
		if all != int(latest)-1 {
			t.Errorf("%d migrations ran, want %d", all, latest-1)
		}
	})
}

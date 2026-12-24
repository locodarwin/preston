package db_test

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// The one first migration goes in, out and in again on an empty database.
func TestFirstMigrationGoesBothWays(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		if err := d.MigrateDownTo(ctx, 1); err != nil {
			t.Fatal(err)
		}
		raw, err := os.ReadFile(filepath.Join("migrations", string(d.Dialect), "00001_first.sql"))
		if err != nil {
			t.Fatal(err)
		}
		up, down, ok := strings.Cut(string(raw), "-- +goose Down")
		if !ok {
			t.Fatal("no way down")
		}
		for _, step := range []string{down, up} {
			if _, err := d.ExecContext(ctx, step); err != nil {
				t.Fatal(err)
			}
		}
		made, dropped := strings.Count(up, "CREATE TABLE "), strings.Count(down, "DROP TABLE ")
		if made != dropped {
			t.Errorf("%d tables are made and %d dropped", made, dropped)
		}
	})
}

// What the database itself holds a note and a word to: a note is in a subnotebook
// or in one person's Unfiled, never both and never neither, and a word is in
// one list.
func TestPlacesOfNotesAndWords(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		exec := func(query string) error {
			_, err := d.ExecContext(ctx, query)
			return err
		}
		for _, query := range []string{
			"INSERT INTO users (id, email, name, created_at, updated_at) VALUES ('u', 'u@example.com', 'U', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
			"INSERT INTO notebooks (id, name, slug, is_personal, created_at, updated_at) VALUES ('l', 'L', 'l', FALSE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
			"INSERT INTO subnotebooks (id, notebook_id, name, sort_key, clocks, created_at, updated_at) VALUES ('p', 'l', 'P', 'a0', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
		} {
			if err := exec(query); err != nil {
				t.Fatal(err)
			}
		}
		note := func(id, subnotebook, unfiled string) error {
			return exec("INSERT INTO notes (id, notebook_id, subnotebook_id, unfiled_by, created_by, sort_key, clocks, created_at, updated_at) VALUES ('" +
				id + "', 'l', " + subnotebook + ", " + unfiled + ", 'u', 'a0', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)")
		}
		word := func(id, user, subnotebook string) error {
			return exec("INSERT INTO dictionary_words (id, notebook_id, user_id, subnotebook_id, word, clocks, created_at, updated_at) VALUES ('" +
				id + "', 'l', " + user + ", " + subnotebook + ", 'w', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)")
		}
		for _, c := range []struct {
			what string
			err  error
			ok   bool
		}{
			{"a filed note", note("filed", "'p'", "NULL"), true},
			{"an unfiled note", note("unfiled", "NULL", "'u'"), true},
			{"a note in both", note("both", "'p'", "'u'"), false},
			{"a note in neither", note("neither", "NULL", "NULL"), false},
			{"a person's word", word("mine", "'u'", "NULL"), true},
			{"a subnotebook's word", word("subnotebook", "NULL", "'p'"), true},
			{"the notebook's word", word("notebook", "NULL", "NULL"), true},
			{"a word in two lists", word("two", "'u'", "'p'"), false},
		} {
			if (c.err == nil) != c.ok {
				t.Errorf("%s: %v", c.what, c.err)
			}
		}
	})
}

// Both databases have the same tables with the same columns in the same order,
// so that both make the same Go types.
func TestBothSchemasAreTheSame(t *testing.T) {
	names := func(dialect string) []string {
		files, err := filepath.Glob(filepath.Join("migrations", dialect, "*.sql"))
		if err != nil || len(files) < 2 {
			t.Fatalf("the migrations: %v, %v", files, err)
		}
		var all string
		for i, f := range files {
			raw, err := os.ReadFile(f)
			if err != nil {
				t.Fatal(err)
			}
			rest := string(raw)
			if i == 0 {
				// Past the comment that says which database the other file is for.
				_, rest, _ = strings.Cut(rest, "-- Instance\n")
			}
			all += rest
		}
		return strings.Split(strings.NewReplacer("TIMESTAMPTZ", "TIMESTAMP", "BYTEA", "BLOB").Replace(all), "\n")
	}
	lite, pg := names("sqlite"), names("postgres")
	if !slices.Equal(lite, pg) {
		for i := range min(len(lite), len(pg)) {
			if lite[i] != pg[i] {
				t.Fatalf("line %d after the first heading: %q and %q", i, lite[i], pg[i])
			}
		}
		t.Fatalf("%d lines and %d", len(lite), len(pg))
	}
}

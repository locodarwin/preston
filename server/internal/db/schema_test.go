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

// What the database itself holds a page and a word to: a page is in a project
// or in one person's Unfiled, never both and never neither, and a word is in
// one list.
func TestPlacesOfPagesAndWords(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		exec := func(query string) error {
			_, err := d.ExecContext(ctx, query)
			return err
		}
		for _, query := range []string{
			"INSERT INTO users (id, email, name, created_at, updated_at) VALUES ('u', 'u@example.com', 'U', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
			"INSERT INTO libraries (id, name, slug, is_personal, created_at, updated_at) VALUES ('l', 'L', 'l', FALSE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
			"INSERT INTO projects (id, library_id, name, sort_key, clocks, created_at, updated_at) VALUES ('p', 'l', 'P', 'a0', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
		} {
			if err := exec(query); err != nil {
				t.Fatal(err)
			}
		}
		page := func(id, project, unfiled string) error {
			return exec("INSERT INTO pages (id, library_id, project_id, unfiled_by, created_by, sort_key, clocks, created_at, updated_at) VALUES ('" +
				id + "', 'l', " + project + ", " + unfiled + ", 'u', 'a0', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)")
		}
		word := func(id, user, project string) error {
			return exec("INSERT INTO dictionary_words (id, library_id, user_id, project_id, word, clocks, created_at, updated_at) VALUES ('" +
				id + "', 'l', " + user + ", " + project + ", 'w', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)")
		}
		for _, c := range []struct {
			what string
			err  error
			ok   bool
		}{
			{"a filed page", page("filed", "'p'", "NULL"), true},
			{"an unfiled page", page("unfiled", "NULL", "'u'"), true},
			{"a page in both", page("both", "'p'", "'u'"), false},
			{"a page in neither", page("neither", "NULL", "NULL"), false},
			{"a person's word", word("mine", "'u'", "NULL"), true},
			{"a project's word", word("project", "NULL", "'p'"), true},
			{"the library's word", word("library", "NULL", "NULL"), true},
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
		raw, err := os.ReadFile(filepath.Join("migrations", dialect, "00001_first.sql"))
		if err != nil {
			t.Fatal(err)
		}
		// Past the comment that says which database the other file is for.
		_, rest, _ := strings.Cut(string(raw), "-- Instance\n")
		return strings.Split(strings.NewReplacer("TIMESTAMPTZ", "TIMESTAMP", "BYTEA", "BLOB").Replace(rest), "\n")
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

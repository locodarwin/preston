package db_test

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// released are the migrations that people's databases have been through, by
// the SHA-256 of what they say. None may ever change: a database that has run
// one doesn't run it again, so whatever is put in later is missing there. A
// change to the schema is a new migration, one file for each database.
//
// When a build with a new migration goes out: add its two files here, and run
//
//	PRESTON_WRITE_MADE=1 go test ./internal/db -run TestWriteMade
//
// for a database as that build makes it, which TestUpgradeKeepsEveryRow opens
// from then on.
var released = map[string]string{
	"sqlite/00001_first.sql":                   "ff9ddf3b8bf122a41218bf3dbb069a2bb6519bc435bccdb41aaa59f4a625c555",
	"postgres/00001_first.sql":                 "c8b2106492d06b1b62b4a7b4804ec4f4473accd57179ae6258d44b424fe20785",
	"sqlite/00002_personal_library_name.sql":   "b0cd0ff9a1dab15dceda2792625c3c55417caded2877601f6bce1c978f6fe21a",
	"postgres/00002_personal_library_name.sql": "b0cd0ff9a1dab15dceda2792625c3c55417caded2877601f6bce1c978f6fe21a",
	"sqlite/00003_drafts.sql":                  "74dbfc4d3f1322d2beb4fa1e0dbf8059f95c660aac4275e7895c47a30953588f",
	"postgres/00003_drafts.sql":                "77b6bf9275b1d18299b80b651a1ab749d61e2a965fce822586daf3b6ed6f2646",
}

func TestReleasedMigrationsNeverChange(t *testing.T) {
	names := map[string][]string{}
	for _, dialect := range []string{"sqlite", "postgres"} {
		files, err := filepath.Glob(filepath.Join("migrations", dialect, "*.sql"))
		if err != nil || len(files) == 0 {
			t.Fatalf("no migrations for %s: %v", dialect, err)
		}
		for _, f := range files {
			names[dialect] = append(names[dialect], filepath.Base(f))
		}
	}
	if !slices.Equal(names["sqlite"], names["postgres"]) {
		t.Errorf("the two databases have migrations of their own: %v and %v", names["sqlite"], names["postgres"])
	}
	for name, want := range released {
		raw, err := os.ReadFile(filepath.Join("migrations", filepath.FromSlash(name)))
		if err != nil {
			t.Errorf("a released migration is gone: %v", err)
			continue
		}
		sum := sha256.Sum256(bytes.ReplaceAll(raw, []byte("\r\n"), []byte("\n")))
		if got := hex.EncodeToString(sum[:]); got != want {
			t.Errorf("%s was changed after it was released (it is %s now). Put it back, and make the change in a new migration.", name, got)
		}
	}
}

// made are the databases kept in testdata, one of each released schema, with
// two rows in every table.
func made(t *testing.T) []string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join("testdata", "made-*.db.gz"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no database of an earlier build: %v", err)
	}
	return files
}

func TestWriteMade(t *testing.T) {
	if os.Getenv("PRESTON_WRITE_MADE") == "" {
		t.Skip("PRESTON_WRITE_MADE not set")
	}
	ctx := context.Background()
	d := dbtest.Open(t)
	fill(t, d)
	version, _, err := d.SchemaVersion(ctx)
	if err != nil {
		t.Fatal(err)
	}
	whole := filepath.Join(t.TempDir(), "whole.db")
	if _, err := d.ExecContext(ctx, "VACUUM INTO ?", whole); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(whole)
	if err != nil {
		t.Fatal(err)
	}
	to := filepath.Join("testdata", fmt.Sprintf("made-%d.db.gz", version))
	if _, err := os.Stat(to); err == nil {
		t.Fatalf("%s is there already, and is of a build that people have", to)
	}
	var out bytes.Buffer
	w, _ := gzip.NewWriterLevel(&out, gzip.BestCompression)
	if _, err := w.Write(raw); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll("testdata", 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(to, out.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
}

func unpack(t *testing.T, file string) string {
	t.Helper()
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	r, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	to := filepath.Join(t.TempDir(), "made.db")
	if err := os.WriteFile(to, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	return to
}

// openMade opens an earlier build's database: as it is, or, for Postgres,
// with its rows in tables of the same version.
func openMade(t *testing.T, file, url string) (old, d *db.DB) {
	t.Helper()
	ctx := context.Background()
	open := func(url string) *db.DB {
		d, err := db.Open(ctx, url)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = d.Close() })
		return d
	}
	old = open("sqlite://" + unpack(t, file))
	if strings.HasPrefix(url, "sqlite://") {
		return old, open("sqlite://" + unpack(t, file))
	}
	version, _, err := old.SchemaVersion(ctx)
	if err != nil {
		t.Fatal(err)
	}
	d = open(url)
	if _, err := d.MigrateTo(ctx, version); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Copy(ctx, old, d, db.CopyOptions{}); err != nil {
		t.Fatal(err)
	}
	return old, d
}

// lost says what a database no longer has of the rows another held: a table,
// a column, or a row with the values it had. What was added isn't said.
func lost(t *testing.T, old, now *db.DB) []string {
	t.Helper()
	ctx := context.Background()
	was, err := old.Tables(ctx)
	if err != nil {
		t.Fatal(err)
	}
	is, err := now.Tables(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, tb := range was {
		i := slices.IndexFunc(is, func(x db.TableInfo) bool { return x.Name == tb.Name })
		if i < 0 {
			out = append(out, "the table "+tb.Name)
			continue
		}
		if c := slices.IndexFunc(tb.Columns, func(c string) bool { return !slices.Contains(is[i].Columns, c) }); c >= 0 {
			out = append(out, "the column "+tb.Name+"."+tb.Columns[c])
			continue
		}
		had, has := dumpTable(t, old, tb), dumpTable(t, now, tb)
		if len(had) != 2 {
			t.Fatalf("the earlier build's %s has %d rows, want 2", tb.Name, len(had))
		}
		for _, row := range had {
			if !slices.Contains(has, row) {
				out = append(out, "a row of "+tb.Name+": "+row)
			}
		}
	}
	return out
}

// Whatever build made a database, this one opens it and has every row of it,
// as it was. A migration that means to change what a column holds needs its
// own word on that here.
func TestUpgradeKeepsEveryRow(t *testing.T) {
	ctx := context.Background()
	for _, file := range made(t) {
		t.Run(filepath.Base(file), func(t *testing.T) {
			dbtest.EachURL(t, func(t *testing.T, url string) {
				old, d := openMade(t, file, url)
				if _, err := d.Migrate(ctx); err != nil {
					t.Fatal(err)
				}
				if current, latest, err := d.SchemaVersion(ctx); err != nil || current != latest {
					t.Fatalf("at version %d of %d: %v", current, latest, err)
				}
				if err := d.CheckMade(ctx); err != nil {
					t.Errorf("what it became is not what a new one is: %v", err)
				}
				for _, what := range lost(t, old, d) {
					t.Errorf("lost %s", what)
				}
			})
		})
	}
}

// The second migration's word on that: a personal library called Personal is
// My Writing Projects after it. One with a name of its person's own keeps it,
// and so does a shared library that somebody called Personal.
func TestUpgradeNamesPersonalLibraries(t *testing.T) {
	ctx := context.Background()
	dbtest.EachURL(t, func(t *testing.T, url string) {
		_, d := openMade(t, filepath.Join("testdata", "made-1.db.gz"), url)
		for _, l := range []struct {
			id, name string
			personal bool
		}{{"as-made", "Personal", true}, {"renamed", "Night shift", true}, {"shared", "Personal", false}} {
			if _, err := d.ExecContext(ctx, fmt.Sprintf(
				"INSERT INTO libraries (id, name, slug, is_personal, created_at, updated_at) SELECT '%s', '%s', '%s-slug', %t, created_at, updated_at FROM libraries LIMIT 1",
				l.id, l.name, l.id, l.personal)); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := d.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		for id, want := range map[string]string{"as-made": "My Writing Projects", "renamed": "Night shift", "shared": "Personal"} {
			var name, slug string
			if err := d.QueryRowContext(ctx, "SELECT name, slug FROM libraries WHERE id = '"+id+"'").Scan(&name, &slug); err != nil {
				t.Fatal(err)
			}
			if name != want || slug != id+"-slug" {
				t.Errorf("%s is %q at %q, want %q at its old slug", id, name, slug, want)
			}
		}
	})
}

// TestUpgradeKeepsEveryRow, put to migrations there aren't yet: one that adds is
// passed, and one that takes something away is caught.
func TestAnUpgradeThatLosesIsCaught(t *testing.T) {
	ctx := context.Background()
	for name, c := range map[string]struct {
		does []string
		want string
	}{
		"adds":            {[]string{"ALTER TABLE sections ADD COLUMN mood TEXT", "CREATE TABLE drafts_of (id TEXT PRIMARY KEY)"}, ""},
		"drops a row":     {[]string{"DELETE FROM page_comments WHERE id = 'page_comments.id.1'"}, "a row of page_comments"},
		"changes a value": {[]string{"UPDATE projects SET name = UPPER(name)"}, "a row of projects"},
		"drops a column":  {[]string{"ALTER TABLE sections DROP COLUMN synopsis"}, "the column sections.synopsis"},
	} {
		t.Run(name, func(t *testing.T) {
			dbtest.EachURL(t, func(t *testing.T, url string) {
				old, d := openMade(t, made(t)[0], url)
				d.AddMigration(goose.NewGoMigration(9000, &goose.GoFunc{RunTx: func(ctx context.Context, tx *sql.Tx) error {
					for _, q := range c.does {
						if _, err := tx.ExecContext(ctx, q); err != nil {
							return err
						}
					}
					return nil
				}}, nil))
				if _, err := d.Migrate(ctx); err != nil {
					t.Fatal(err)
				}
				got := strings.Join(lost(t, old, d), "\n")
				if c.want == "" && got != "" || !strings.Contains(got, c.want) {
					t.Errorf("lost %q, want %q", got, c.want)
				}
			})
		})
	}
}

// A database that says version 1 and holds something else, as the test
// builds before the first migration was settled made, is refused.
func TestCheckMadeRefusesAnEarlierFirstMigration(t *testing.T) {
	ctx := context.Background()
	for name, change := range map[string]string{
		"a column it lacks":     "ALTER TABLE files DROP COLUMN in_text",
		"a column it had":       "ALTER TABLE series ADD COLUMN mood TEXT",
		"a table it lacks":      "DROP TABLE page_comments",
		"nothing, so it opens":  "",
		"a table not Preston's": "CREATE TABLE spatial_ref_sys (srid INTEGER)",
	} {
		t.Run(name, func(t *testing.T) {
			dbtest.Each(t, func(t *testing.T, d *db.DB) {
				if change != "" {
					if _, err := d.ExecContext(ctx, change); err != nil {
						t.Fatal(err)
					}
				}
				refused := strings.Contains(name, " it ") && change != ""
				if err := d.CheckMade(ctx); errors.Is(err, db.ErrNotOurs) != refused || !refused && err != nil {
					t.Errorf("CheckMade = %v", err)
				}
			})
		})
	}
}

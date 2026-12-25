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
	"regexp"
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
	"postgres/00001_first.sql":       "d724744c700dc5533bd21a3d9f8e04b643ee940100970209f2489324b62db29f",
	"postgres/00002_tags.sql":        "0949f56d0066322c8a762a66859843ed9e16c24024cd7f1d5f9d240aeedcf730",
	"postgres/00003_search.sql":      "2f3a69e071767d76c8dbf6f620a6ccd160c72aaec0ca807b531e789b5d6bfa5a",
	"postgres/00004_daily.sql":       "8e14ee883901b00cb95bbb9f488c946460bb592faaa3bdd8b42f4fff2e627a58",
	"postgres/00005_order.sql":       "7710a5d2f2e2de09fca0a5d0a77056f650d97c00d087b67cd74a988408d31b0d",
	"postgres/00006_history.sql":     "9b661991088887ff542e5b68bcd79a627d2ef9336c090c8f136f553babf8cb7e",
	"postgres/00007_agents.sql":      "78aaa7eae84f64007fdc1c6bf893cd958d60d8c4e369cc0bc18e98ddaf8e42c1",
	"postgres/00008_asking.sql":      "b5f764ba936ce184ea41cf4b269035b5fc9070725e16761fa4680522384d3716",
	"postgres/00009_capture.sql":     "3911804be67783fbb196236a1861cd467ecd561505325336bb03ebe3a5dd7431",
	"postgres/00010_speech_only.sql": "a252943eb5b4c207bc81207065d7ecad78afd7502a61e5e7e6bbde9490e60ed4",
	"sqlite/00001_first.sql":         "bb455c2d33b17ecb7781a5e987e809aa2d1e0217ae63055e7a386bab9eaf3ad8",
	"sqlite/00002_tags.sql":          "0949f56d0066322c8a762a66859843ed9e16c24024cd7f1d5f9d240aeedcf730",
	"sqlite/00003_search.sql":        "82be5c20dd008126702d65318e3349e48f84a992060602add92421e3118e318a",
	"sqlite/00004_daily.sql":         "489035edc92216b4f95eaca0308c893bd4d3bbc94092a070811b91a197c1a819",
	"sqlite/00005_order.sql":         "cded60a8328dcb3e74dfc04c5207fff72eaa14a25c5a5b95fd67b91c0b8d1d4f",
	"sqlite/00006_history.sql":       "9b661991088887ff542e5b68bcd79a627d2ef9336c090c8f136f553babf8cb7e",
	"sqlite/00007_agents.sql":        "1339f3f2a7943c8a58df630ad1c8901f0c4e5177e405ae3d1e14157083a628cc",
	"sqlite/00008_asking.sql":        "695d520cbd2d8fe07bc252e013ee9e592b8b23d39fbb5ce1de3b4a3595bba73d",
	"sqlite/00009_capture.sql":       "4a61f16c2edecaf666a0f1a56c8545cdb22bf1a93661f436191ca41dc6cd5c95",
	"sqlite/00010_speech_only.sql":   "e84c16dcd41ab0cb95405198b5b082137f1f9e2d0d88acc80ee73699d80062cf",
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

// made are databases of the builds before this one, one of each released schema,
// kept in testdata, and one as this build makes it; each has two rows in every
// table.
func made(t *testing.T) map[string]func(t *testing.T) string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join("testdata", "made-*.db.gz"))
	if err != nil || len(released) > 0 && len(files) == 0 {
		t.Fatalf("no database of an earlier build: %v", err)
	}
	out := map[string]func(t *testing.T) string{ownBuild: madeNow}
	for _, file := range files {
		out[filepath.Base(file)] = func(t *testing.T) string { return unpack(t, file) }
	}
	return out
}

const ownBuild = "this build"

// madeNow makes a database as this build does.
func madeNow(t *testing.T) string {
	t.Helper()
	d := dbtest.Open(t)
	fill(t, d)
	whole := filepath.Join(t.TempDir(), "made.db")
	if _, err := d.ExecContext(context.Background(), "VACUUM INTO ?", whole); err != nil {
		t.Fatal(err)
	}
	return whole
}

func TestWriteMade(t *testing.T) {
	if os.Getenv("PRESTON_WRITE_MADE") == "" {
		t.Skip("PRESTON_WRITE_MADE not set")
	}
	ctx := context.Background()
	_, version, err := dbtest.Open(t).SchemaVersion(ctx)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(madeNow(t))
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
func openMade(t *testing.T, file func(*testing.T) string, url string) (old, d *db.DB) {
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
	old = open("sqlite://" + file(t))
	if strings.HasPrefix(url, "sqlite://") {
		return old, open("sqlite://" + file(t))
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

// meantToGo is what a migration takes away on purpose: what notes meant, which was made from
// them, and who let them be sent to a language model (00010).
var meantToGo = regexp.MustCompile(`^(the table note_(passages|readings)$|a row of asking_consents: )`)

// Whatever build made a database, this one opens it and has every row of it,
// as it was. A migration that means to change what a column holds needs its
// own word on that here.
func TestUpgradeKeepsEveryRow(t *testing.T) {
	ctx := context.Background()
	for name, file := range made(t) {
		t.Run(name, func(t *testing.T) {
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
					if !meantToGo.MatchString(what) {
						t.Errorf("lost %s", what)
					}
				}
			})
		})
	}
}

// TestUpgradeKeepsEveryRow, put to migrations there aren't yet: one that adds is
// passed, and one that takes something away is caught.
func TestAnUpgradeThatLosesIsCaught(t *testing.T) {
	ctx := context.Background()
	for name, c := range map[string]struct {
		does []string
		want string
	}{
		"adds":            {[]string{"ALTER TABLE notes ADD COLUMN mood TEXT", "CREATE TABLE labels (id TEXT PRIMARY KEY)"}, ""},
		"drops a row":     {[]string{"DELETE FROM note_comments WHERE id = 'note_comments.id.1'"}, "a row of note_comments"},
		"changes a value": {[]string{"UPDATE subnotebooks SET name = UPPER(name)"}, "a row of subnotebooks"},
		"drops a column":  {[]string{"ALTER TABLE notes DROP COLUMN aliases"}, "the column notes.aliases"},
	} {
		t.Run(name, func(t *testing.T) {
			dbtest.EachURL(t, func(t *testing.T, url string) {
				old, d := openMade(t, madeNow, url)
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
		"a column it lacks":     "ALTER TABLE notes DROP COLUMN aliases",
		"a column it had":       "ALTER TABLE subnotebooks ADD COLUMN mood TEXT",
		"a table it lacks":      "DROP TABLE note_comments",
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

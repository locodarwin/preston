package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/backup"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// notes is what each person saw in the notebook of a database kept in
// testdata, on the build that made it.
type notes struct {
	Notebook string                  `json:"notebook"`
	People   map[string][]syncer.Row `json:"people"` // by email
}

// seen reads notes from a database.
func seen(t *testing.T, d *db.DB, notebook string, emails ...string) notes {
	t.Helper()
	ctx := context.Background()
	st := store.New(d)
	s := syncer.New(st, slog.New(slog.DiscardHandler), nil)
	out := notes{Notebook: notebook, People: map[string][]syncer.Row{}}
	for _, email := range emails {
		u, err := st.GetUserByEmail(ctx, email)
		if err != nil {
			t.Fatalf("%s: %v", email, err)
		}
		snap, err := s.Bootstrap(ctx, u.ID, notebook)
		if err != nil {
			t.Fatalf("%s: %v", email, err)
		}
		out.People[email] = snap.Rows
	}
	return out
}

// TestWriteMadeNotes keeps a database as this build makes it, with notes in
// it, for the builds after it. See internal/db/released_test.go for when.
func TestWriteMadeNotes(t *testing.T) {
	if os.Getenv("PRESTON_WRITE_MADE") == "" {
		t.Skip("PRESTON_WRITE_MADE not set")
	}
	h := newHouse(t, t.TempDir(), "")
	out, err := h.command("backup", "now")
	if err != nil {
		t.Fatal(err)
	}
	h.kill()
	name := backupName.FindString(out)
	version := strings.TrimSuffix(name[strings.LastIndex(name, "-s")+2:], ".db")
	to := filepath.Join("testdata", "notes-"+version)
	if _, err := os.Stat(to + ".db.gz"); err == nil {
		t.Fatalf("%s.db.gz is there already, and is of a build that people have", to)
	}
	file := filepath.Join(h.dir, "backups", name)
	d, err := db.Open(context.Background(), "sqlite://"+file)
	if err != nil {
		t.Fatal(err)
	}
	// Sessions and links are nobody's business in a repository.
	for _, table := range []string{"sessions", "magic_links", "jobs"} {
		if _, err := d.ExecContext(context.Background(), "DELETE FROM "+table); err != nil {
			t.Fatal(err)
		}
	}
	said, _ := json.Marshal(seen(t, d, h.notebook, "ana@example.com", "ben@example.com", "gus@example.com"))
	whole := filepath.Join(t.TempDir(), "whole.db")
	if _, err := d.ExecContext(context.Background(), "VACUUM INTO ?", whole); err != nil {
		t.Fatal(err)
	}
	_ = d.Close()
	raw, err := os.ReadFile(whole)
	if err != nil {
		t.Fatal(err)
	}
	var packed bytes.Buffer
	w, _ := gzip.NewWriterLevel(&packed, gzip.BestCompression)
	_, _ = w.Write(raw)
	_ = w.Close()
	if err := os.MkdirAll("testdata", 0o750); err != nil {
		t.Fatal(err)
	}
	for path, raw := range map[string][]byte{to + ".db.gz": packed.Bytes(), to + ".json": append(said, '\n')} {
		if err := os.WriteFile(path, raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// The notes in a database that an earlier build made are, for each person in
// them, what they were: opened by this build as it starts, and restored by it
// from a backup. Rows and fields may be added, and none lost or changed.
func TestNotesOfAnEarlierBuild(t *testing.T) {
	ctx := context.Background()
	quiet := slog.New(slog.DiscardHandler)
	files, _ := filepath.Glob(filepath.Join("testdata", "notes-*.db.gz"))
	if len(files) == 0 {
		t.Skip("no build is out yet, so there is no database of an earlier one")
	}
	for _, packed := range files {
		var was notes
		raw, err := os.ReadFile(strings.TrimSuffix(packed, ".db.gz") + ".json")
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &was); err != nil {
			t.Fatal(err)
		}
		check := func(t *testing.T, d *db.DB) {
			t.Helper()
			var emails []string
			for email := range was.People {
				emails = append(emails, email)
			}
			// As it goes to a device.
			raw, _ := json.Marshal(seen(t, d, was.Notebook, emails...))
			var is notes
			if err := json.Unmarshal(raw, &is); err != nil {
				t.Fatal(err)
			}
			for email, rows := range was.People {
				has := map[string]syncer.Row{}
				for _, r := range is.People[email] {
					has[r.Entity+" "+r.ID] = r
				}
				if len(rows) < 15 {
					t.Errorf("%s saw only %d rows", email, len(rows))
				}
				for _, r := range rows {
					now, ok := has[r.Entity+" "+r.ID]
					if !ok {
						t.Errorf("%s has lost the %s %s", email, r.Entity, r.ID)
						continue
					}
					for name, v := range r.Fields {
						if !reflect.DeepEqual(now.Fields[name], v) {
							t.Errorf("%s: the %s of the %s %s is %.80v, and was %.80v", email, name, r.Entity, r.ID, now.Fields[name], v)
						}
					}
				}
				if email == "ana@example.com" && strings.Contains(string(mustJSON(is.People[email])), "Quillfish") {
					t.Error("Ana sees Ben's private subnotebook")
				}
			}
		}
		t.Run(filepath.Base(packed)+", opened", func(t *testing.T) {
			d, err := db.Open(ctx, "sqlite://"+unpackNotes(t, packed))
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = d.Close() }()
			if _, err := backup.Prepare(ctx, d, t.TempDir(), quiet); err != nil {
				t.Fatal(err)
			}
			check(t, d)
		})
		t.Run(filepath.Base(packed)+", restored", func(t *testing.T) {
			dbtest.EachURL(t, func(t *testing.T, url string) {
				if _, err := backup.Restore(ctx, url, t.TempDir(), unpackNotes(t, packed), quiet); err != nil {
					t.Fatal(err)
				}
				d, err := db.Open(ctx, url)
				if err != nil {
					t.Fatal(err)
				}
				defer func() { _ = d.Close() }()
				check(t, d)
			})
		})
	}
}

func mustJSON(v any) []byte {
	raw, _ := json.Marshal(v)
	return raw
}

func unpackNotes(t *testing.T, packed string) string {
	t.Helper()
	f, err := os.Open(packed)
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
	to := filepath.Join(t.TempDir(), "notes.db")
	if err := os.WriteFile(to, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	return to
}

// The server says plainly that it won't start on the database of an early
// test build, and leaves the file as it is.
func TestServeRefusesAnEarlyBuildsDatabase(t *testing.T) {
	k := newKillable(t, t.TempDir())
	if err := k.start(); err != nil {
		t.Fatal(err)
	}
	k.kill()
	path := filepath.Join(k.dir, "preston.db")
	d, err := sql.Open("sqlite", db.FileURI(path))
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{"ALTER TABLE notes DROP COLUMN aliases", "PRAGMA wal_checkpoint(TRUNCATE)"} {
		if _, err := d.ExecContext(context.Background(), q); err != nil {
			t.Fatal(err)
		}
	}
	_ = d.Close()
	was, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	err = k.start()
	if err == nil {
		t.Fatal("it started")
	}
	// The last line of what the desktop app keeps as server.log.
	lines := strings.Split(strings.TrimSpace(k.said()), "\n")
	if last := lines[len(lines)-1]; !strings.HasPrefix(last, "preston: this database was made by an early test build of Preston") {
		t.Errorf("it says %q", last)
	}
	if is, err := os.ReadFile(path); err != nil || !bytes.Equal(is, was) {
		t.Errorf("the database was changed (%v)", err)
	}
	if _, err := os.Stat(filepath.Join(k.dir, "backups")); !os.IsNotExist(err) {
		t.Error("a backup was made")
	}
}

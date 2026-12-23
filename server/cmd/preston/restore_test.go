package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/dbtest"
)

var backupName = regexp.MustCompile(`preston-\d{8}T\d{6}Z-(\w+)-s\d+(-\d+)?\.db`)

// The backup and restore commands, as someone runs them, on a data folder
// with notes in it: everything comes back as it was for each person, the
// private subnotebook private; the database as it was before is there to go back to;
// and a backup with the attachments and secret.key is a whole Preston on
// another computer.
func TestBackupAndRestoreOfNotes(t *testing.T) {
	dbtest.EachURL(t, func(t *testing.T, url string) {
		h := newHouse(t, t.TempDir(), url)
		run := func(args ...string) string {
			t.Helper()
			out, err := h.command(args...)
			if err != nil {
				t.Fatal(err)
			}
			return out
		}
		at := "/notebooks/" + h.notebook
		was := h.all()
		if ana := strings.Join(was["Ana"], "\n"); len(was["Ana"]) < 25 || !strings.Contains(ana, "says 200 High at noon in The Lighthouse") || strings.Contains(ana, "Quillfish") {
			t.Fatalf("Ana has %s", ana)
		}
		if ben := strings.Join(was["Ben"], "\n"); !strings.Contains(ben, "says 200 A picture of the keeper of Quillfish") {
			t.Fatalf("Ben has %s", ben)
		}
		for who := range h.people {
			for _, person := range []string{"Ana", "Ben"} {
				all := strings.Join(was[who], "\n")
				if strings.Contains(all, "Only "+person+" reads this.") != (who == person) || strings.Contains(all, "A slip of only "+person+"'s") != (who == person) {
					t.Fatalf("what is in %s's Unfiled, as %s sees it: %s", person, who, all)
				}
			}
		}

		// With the server running.
		made := backupName.FindString(run("backup", "now"))
		if list := run("backup", "list"); made == "" || !strings.Contains(list, made) || !strings.Contains(list, "manual") {
			t.Fatalf("made %q, and the list says %s", made, list)
		}

		// Then the notes change: words, a row deleted, a file deleted for
		// good, and the private subnotebook opened to everyone.
		h.ask("Ana", "PATCH", at+"/notes/"+h.open["day"], map[string]any{"title": "Another"}, 200)
		h.ask("Ana", "PATCH", at+"/notes/"+h.open["note"], map[string]any{"body": "Someone else."}, 200)
		h.ask("Ana", "DELETE", at+"/files/"+h.open["file"], nil, 204)
		h.ask("Ben", "PUT", at+"/subnotebooks/"+h.private["subnotebook"]+"/private", map[string]any{"private": false}, 204)
		later := h.all()
		if !strings.Contains(strings.Join(later["Ana"], "\n"), "Quillfish") {
			t.Fatal("the opened subnotebook is not Ana's to see")
		}

		if out, err := h.command("restore", made); err == nil || !strings.Contains(err.Error(), "stop the server first") {
			t.Fatalf("restoring under a running server: %v %s", err, out)
		}
		h.kill()
		out := run("restore", made)
		safety := ""
		for _, name := range backupName.FindAllString(out, -1) {
			if strings.Contains(name, "prerestore") {
				safety = name
			}
		}
		if safety == "" {
			t.Fatalf("restore says %s", out)
		}
		if err := h.start(); err != nil {
			t.Fatal(err)
		}
		h.same("after the restore", was)

		// Back to how it was before that.
		h.kill()
		run("restore", safety)
		if err := h.start(); err != nil {
			t.Fatal(err)
		}
		h.same("after going back", later)
		h.kill()

		// A file that is no backup, or none at all, changes nothing.
		notes := filepath.Join(t.TempDir(), "notes.txt")
		if err := os.WriteFile(notes, []byte("not a backup"), 0o600); err != nil {
			t.Fatal(err)
		}
		for _, file := range []string{notes, "preston-20200101T000000Z-manual-s1.db"} {
			if out, err := h.command("restore", file); err == nil {
				t.Errorf("restored %s: %s", file, out)
			}
		}

		// Another computer: a new folder with the files, the key and the one
		// backup. Its database is a file, whatever this one's was.
		other := t.TempDir()
		if err := os.CopyFS(filepath.Join(other, "attachments"), os.DirFS(filepath.Join(h.dir, "attachments"))); err != nil {
			t.Fatal(err)
		}
		key, err := os.ReadFile(filepath.Join(h.dir, "secret.key"))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(other, "secret.key"), key, 0o600); err != nil {
			t.Fatal(err)
		}
		from := filepath.Join(h.dir, "backups", made)
		h.dir, h.url = other, ""
		if out := run("restore", from); strings.Contains(out, "The database as it was") {
			t.Errorf("a new folder had a database: %s", out)
		}
		if err := h.start(); err != nil {
			t.Fatal(err)
		}
		h.same("on another computer", was)
		h.kill()

		// Nothing half made is left, and nobody else on the computer can read it.
		err = filepath.WalkDir(other, func(path string, e fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if strings.Contains(e.Name(), ".restor") || strings.HasSuffix(e.Name(), ".partial") {
				t.Errorf("left %s", path)
			}
			if strings.HasSuffix(e.Name(), ".db") {
				if info, err := e.Info(); err != nil || info.Mode().Perm()&0o077 != 0 {
					t.Errorf("%s is %v (%v)", path, info.Mode(), err)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	})
}

// Moving to the other database with the command, notes and all.
func TestMigrateDBOfNotes(t *testing.T) {
	dbtest.EachURL(t, func(t *testing.T, url string) {
		h := newHouse(t, t.TempDir(), "")
		was := h.all()
		h.kill()
		to := url
		if !strings.HasPrefix(url, "postgres") {
			to = "sqlite://" + filepath.Join(t.TempDir(), "moved.db")
		}
		out, err := h.command("migrate-db", "--to", to)
		if err != nil || !strings.Contains(out, "Copied") {
			t.Fatalf("%v %s", err, out)
		}
		h.url = to
		if err := h.start(); err != nil {
			t.Fatal(err)
		}
		h.same("in the other database", was)
	})
}

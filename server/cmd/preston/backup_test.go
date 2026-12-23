package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/locodarwin/preston/server/internal/backup"
	"github.com/locodarwin/preston/server/internal/config"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// soFar is what the devices were told is kept, as of now.
func soFar(devices []*device) []*device {
	var out []*device
	for _, d := range devices {
		c := &device{k: d.k, name: d.name, scene: d.scene, words: map[string][]string{}, files: slices.Clone(d.files)}
		for scene, words := range d.words {
			c.words[scene] = slices.Clone(words)
		}
		out = append(out, c)
	}
	return out
}

// Backups are made while people write and upload, and one is restored after
// the files it names were deleted for good. It holds everything that was
// kept before it was begun; every section says what its document does; every
// file is there; and each device, told that its copy is of another history,
// loads a fresh one and carries on.
func TestARestoredBackupIsWhole(t *testing.T) {
	dbtest.EachURL(t, func(t *testing.T, url string) {
		ctx := context.Background()
		quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
		k := newKillable(t, t.TempDir())
		k.url = url
		if err := k.start(); err != nil {
			t.Fatal(err)
		}
		shared, devices := k.setup(4)
		into := filepath.Join(k.dir, "backups")

		// A few edits and files are in before the first, and more go in
		// while each is made.
		var made backup.Info
		var before []*device
		for range 3 {
			stop := k.busy(shared, devices)
			time.Sleep(300 * time.Millisecond)
			stop()
			before = soFar(devices)
			stop = k.busy(shared, devices)
			time.Sleep(50 * time.Millisecond)
			d, err := db.Open(ctx, url)
			if err != nil {
				t.Fatal(err)
			}
			made, err = backup.Snapshot(ctx, d, into, backup.Manual, time.Now())
			if err != nil {
				t.Fatal(err)
			}
			_ = d.Close()
			time.Sleep(50 * time.Millisecond)
			stop()
		}
		if len(before[0].files) == 0 {
			t.Fatal("no files were sent before the backup")
		}
		k.drain(devices)
		k.kill()

		// Every file is deleted for good, and the hourly upkeep goes over the
		// store long after.
		d, err := db.Open(ctx, url)
		if err != nil {
			t.Fatal(err)
		}
		for _, table := range []string{"file_versions", "files"} {
			if _, err := d.ExecContext(ctx, "DELETE FROM "+table); err != nil {
				t.Fatal(err)
			}
		}
		kept, err := files.New(filepath.Join(k.dir, "attachments"))
		if err != nil {
			t.Fatal(err)
		}
		unnamed := filepath.Join(k.dir, "attachments", "0123456789abcdef0123456789abcdef")
		if err := os.WriteFile(unnamed, []byte("no row's"), 0o600); err != nil {
			t.Fatal(err)
		}
		entries, _ := os.ReadDir(filepath.Join(k.dir, "attachments"))
		for _, e := range entries {
			old := time.Now().Add(-48 * time.Hour)
			if err := os.Chtimes(filepath.Join(k.dir, "attachments", e.Name()), old, old); err != nil {
				t.Fatal(err)
			}
		}
		st := store.New(d)
		sender, _ := mail.New("", "preston@example.org", quiet)
		acc, err := newAccounts(config.Config{BaseURL: "http://" + k.addr, DataDir: k.dir, Local: "on"}, st, sender, quiet)
		if err != nil {
			t.Fatal(err)
		}
		maintain(ctx, quiet, syncer.New(st, quiet, nil), acc, kept, into, time.Now())
		if _, err := os.Stat(unnamed); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("a file that nothing names stays: %v", err)
		}
		_ = d.Close()

		if _, err := backup.Restore(ctx, url, into, filepath.Join(into, made.Name), quiet); err != nil {
			t.Fatal(err)
		}
		if err := k.start(); err != nil {
			t.Fatal(err)
		}
		for _, d := range devices {
			if err := d.pull(k.client); err == nil {
				t.Errorf("%s was not told to load a fresh copy", d.name)
			}
			d.replica = nil
		}
		// The files the restored rows name, all of them.
		fresh := &device{k: k}
		if err := fresh.pull(k.client); err != nil {
			t.Fatal(err)
		}
		named := 0
		for key, fields := range maps.All(fresh.replica) {
			if id, ok := cutEntity(key, "file_version"); ok && fields["deleted_at"] == nil {
				named++
				if resp, _, err := k.call(k.client, "GET", "/libraries/"+k.library+"/file-versions/"+id+"/file", "", nil, nil); err != nil || resp.StatusCode != 200 {
					t.Errorf("a file the backup names is gone: %v", err)
				}
			}
		}
		if named < len(before[0].files) {
			t.Errorf("%d files in the backup, want at least %d", named, len(before[0].files))
		}
		k.check(before)

		// The devices go on from there.
		stop := k.busy(shared, devices)
		time.Sleep(300 * time.Millisecond)
		stop()
		for _, d := range devices {
			if len(d.refused) > 0 {
				t.Errorf("%s was refused after the restore: %v", d.name, d.refused)
			}
		}
	})
}

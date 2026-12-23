package backup_test

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/locodarwin/preston/server/internal/backup"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
)

// A backup the disk has no room for fails, says so, leaves nothing behind
// and takes none of the backups there are. A restore that doesn't fit leaves
// the database as it was.
func TestABackupThatDoesNotFit(t *testing.T) {
	dbtest.OnSmallDisk(t, 24, func(t *testing.T, dir string) {
		ctx := context.Background()
		url, into := "sqlite://"+dir+"/preston.db", dir+"/backups"
		d, err := db.Open(ctx, url)
		must(t, err)
		_, err = d.Migrate(ctx)
		must(t, err)
		st := store.New(d)
		must(t, st.SetInstanceSetting(ctx, "k", "before"))
		good, err := backup.Snapshot(ctx, d, into, backup.Manual, at("2026-12-01T03:00:00Z"))
		must(t, err)
		must(t, st.SetInstanceSetting(ctx, "k", "after"))
		empty := dbtest.Fill(t, dir, 100<<10)
		if _, err := backup.Snapshot(ctx, d, into, backup.Nightly, at("2026-12-02T03:00:00Z")); !db.IsFull(err) {
			t.Errorf("a backup that doesn't fit: %v", err)
		}
		must(t, d.Close())
		if _, err := backup.Restore(ctx, url, into, into+"/"+good.Name, quiet); err == nil {
			t.Error("a restore that doesn't fit went through")
		}
		left, err := os.ReadDir(into)
		must(t, err)
		if len(left) != 1 || left[0].Name() != good.Name {
			t.Errorf("the folder holds %v, want the one good backup", left)
		}
		if _, err := os.Stat(dir + "/preston.db.restoring"); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("a restore left its copy: %v", err)
		}
		empty()
		d, err = db.Open(ctx, url)
		must(t, err)
		defer func() { _ = d.Close() }()
		if v, _, err := store.New(d).InstanceSetting(ctx, "k"); err != nil || v != "after" {
			t.Errorf("the database says %q, %v", v, err)
		}
	})
}

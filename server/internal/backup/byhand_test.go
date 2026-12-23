package backup_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/backup"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
)

// A database put back by hand, without "preston restore", is given a new sync
// epoch as well; one that is started again, was moved, or came through a crash
// is not.
func TestAnOlderDatabasePutBackByHand(t *testing.T) {
	dbtest.EachURL(t, func(t *testing.T, rawURL string) {
		ctx := context.Background()
		data := t.TempDir()
		open := func() *store.Store {
			t.Helper()
			d, err := db.Open(ctx, rawURL)
			must(t, err)
			t.Cleanup(func() { _ = d.Close() })
			return store.New(d)
		}
		st := open()
		_, err := st.DB().Migrate(ctx)
		must(t, err)
		epoch := func() string {
			t.Helper()
			v, _, err := st.InstanceSetting(ctx, store.SyncEpochKey)
			must(t, err)
			return v
		}
		start := func() string {
			t.Helper()
			must(t, backup.NoticePutBack(ctx, st, data, quiet))
			return epoch()
		}
		// count is what a copy of the database made now would hold.
		count := func() string {
			t.Helper()
			v, _, err := st.InstanceSetting(ctx, "database_count")
			must(t, err)
			return v
		}
		putBack := func(copied string) { must(t, st.SetInstanceSetting(ctx, "database_count", copied)) }

		first := start()
		if first == "" {
			t.Fatal("no epoch")
		}
		early := count()
		must(t, backup.Count(ctx, st, data)) // stopped
		stopped := count()
		if start() != first {
			t.Error("an ordinary restart was taken for a restore")
		}
		if start() != first {
			t.Error("a start after a crash was taken for a restore")
		}

		for what, copied := range map[string]string{"while it ran": early, "once it had stopped": stopped} {
			had := epoch()
			putBack(copied)
			now := start()
			if now == had {
				t.Errorf("a copy made %s and put back went unnoticed", what)
			}
			all, err := st.Restores(ctx)
			must(t, err)
			if last := all[len(all)-1]; last.Was != had || last.Epoch != now || time.Since(last.At) > time.Minute {
				t.Errorf("a copy made %s: %+v", what, last)
			}
			if start() != now {
				t.Error("the next start was taken for another one")
			}
		}

		// "preston restore" has given the database an epoch already.
		must(t, st.NoteRestore(ctx, time.Time{}))
		putBack("1")
		if had := epoch(); start() != had {
			t.Error("a restore was taken for two")
		}
		// Another database altogether, and a file that is damaged or missing.
		must(t, st.SetInstanceSetting(ctx, store.SyncEpochKey, uuid.NewString()))
		putBack("1")
		if had := epoch(); start() != had {
			t.Error("another database was taken for an older one")
		}
		file := filepath.Join(data, "database-count.json")
		for _, broken := range []func() error{
			func() error { return os.WriteFile(file, []byte(`{"epo`), 0o600) },
			func() error { return os.Remove(file) },
		} {
			must(t, broken())
			if had := epoch(); start() != had {
				t.Error("a file that says nothing was taken for a restore")
			}
		}
	})
}

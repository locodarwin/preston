package exchange

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/jobs"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestTheScheduledExport(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		log := slog.New(slog.NewTextHandler(io.Discard, nil))
		st := store.New(d)
		svc := syncer.New(st, log, nil)
		blobs, err := files.New(t.TempDir())
		must(t, err)
		now := store.Now()
		me, nb := uuid.NewString(), uuid.NewString()
		must(t, st.CreateUser(ctx, sqlitedb.CreateUserParams{ID: me, Email: "a@example.com", Name: "Ann", IsInstanceAdmin: true, Now: now}))
		must(t, st.CreateNotebook(ctx, sqlitedb.CreateNotebookParams{ID: nb, Name: "Home", Slug: "home", Now: now}))
		must(t, st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{NotebookID: nb, UserID: me, Role: "owner", Now: now}))
		house := uuid.NewString()
		for i, made := range []struct{ entity, id, fields string }{
			{"subnotebook", house, `{"name":"House","description":"","language":"en-US","color":"blue","sort_key":"a0","archived_at":null,"deleted_at":null}`},
			{"note", uuid.NewString(), `{"subnotebook_id":"` + house + `","parent_id":null,"created_by":"` + me + `","template_id":null,"title":"Roof","body":"",
				"aliases":[],"picture_id":null,"sort_key":"a0","deleted_at":null}`},
		} {
			op := syncer.Op{Entity: made.entity, ID: made.id}
			must(t, json.Unmarshal([]byte(made.fields), &op.Fields))
			op.OpID, op.HLC = uuid.NewString(), fmt.Sprintf("%013d-%04x-phone", now.UnixMilli(), i)
			res, _, err := svc.Push(ctx, me, nb, []syncer.Op{op})
			must(t, err)
			if res[0].Status != "applied" {
				t.Fatalf("%+v", res[0])
			}
		}

		clock := now
		runner := jobs.New(st, log, func() time.Time { return clock })
		var mails []mail.Message
		dir := filepath.Join(t.TempDir(), "exports")
		e := NewSchedule(st, svc, blobs, log, runner, ScheduleConfig{Dir: dir, Hour: 4, Keep: 2,
			Mail: func(_ context.Context, m mail.Message) error { mails = append(mails, m); return nil }})
		if NewSchedule(st, svc, blobs, log, runner, ScheduleConfig{}) != nil {
			t.Fatal("exports without a folder")
		}

		// The folder is not there, and is not made. One email for two failures.
		for range 2 {
			if err := e.Run(ctx); err == nil {
				t.Fatal("exported to a folder that is not there")
			}
		}
		if _, err := os.Stat(dir); !os.IsNotExist(err) || len(mails) != 1 || !strings.Contains(mails[0].Text, dir) {
			t.Fatalf("the folder: %v, mails %v", err, mails)
		}
		if s, err := e.Status(ctx); err != nil || s.LastErrorAt == nil || s.LastOKAt != nil {
			t.Fatalf("%+v %v", s, err)
		}

		must(t, os.Mkdir(dir, 0o750))
		must(t, os.WriteFile(filepath.Join(dir, "mine.txt"), nil, 0o600))
		must(t, os.MkdirAll(filepath.Join(dir, unfinished, "left"), 0o750)) // by a server that stopped
		for range 4 {
			clock = clock.Add(24 * time.Hour)
			must(t, e.Run(ctx))
		}
		s, err := e.Status(ctx)
		must(t, err)
		if len(s.Kept) != 2 || s.Kept[0] != clock.UTC().Format(dated) || s.LastOKAt == nil || !s.LastOKAt.After(*s.LastErrorAt) {
			t.Fatalf("%+v", s)
		}
		if raw, err := os.ReadFile(filepath.Join(dir, s.Kept[0], "Home", "House", "Roof.md")); err != nil || !strings.Contains(string(raw), `title: "Roof"`) {
			t.Fatalf("%q %v", raw, err)
		}
		left, err := os.ReadDir(dir)
		must(t, err)
		if len(left) != 3 {
			t.Fatalf("in the folder: %v", left)
		}

		// One that fails halfway leaves the whole ones, and nothing of itself.
		must(t, d.Close())
		if err := e.Run(ctx); err == nil {
			t.Fatal("exported without a database")
		}
		if left, _ = os.ReadDir(dir); len(left) != 3 {
			t.Fatalf("in the folder: %v", left)
		}
	})
}

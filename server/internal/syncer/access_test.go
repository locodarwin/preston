package syncer_test

import (
	"context"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// takesAway is a watcher that takes a guest's projects from them with the
// first op of theirs that lands: as an owner might in the middle of a push.
type takesAway struct {
	w       *world
	project string
	done    bool
}

func (a *takesAway) Applied(ctx context.Context, q store.Queries, op syncer.Applied) error {
	if a.done || op.ActorID != a.w.users["guest"] {
		return nil
	}
	a.done = true
	if _, err := q.DeleteProjectPerson(ctx, sqlitedb.DeleteProjectPersonParams{ProjectID: a.project, UserID: op.ActorID}); err != nil {
		return err
	}
	return store.ResetMember(ctx, q, op.LibraryID, op.ActorID)
}

func (a *takesAway) Committed() {}

// Each op of a push goes by the access its sender has then, not by what
// they had as the push began: a guest whose project is taken from them
// meanwhile writes no more there, though they are a guest still.
func TestAccessLostInTheMiddleOfAPushEndsIt(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.project("Shared")
		w.share(p, true)
		w.svc.SetWatcher(&takesAway{w: w, project: p})
		first, second := uuid.NewString(), uuid.NewString()
		_, _, err := w.svc.Push(context.Background(), w.users["guest"], w.ws, w.signed("guest",
			op("page", first, later(0), newPage(p, nil, "Before")),
			op("page", second, later(1), newPage(p, nil, "After")),
		))
		if apperr.KindOf(err) != apperr.Gone {
			t.Errorf("the push answers %v, want that access changed", err)
		}
		if w.count("pages", "id = ?", first) != 1 || w.count("pages", "id = ?", second) != 0 {
			t.Errorf("made %d before and %d after the project was taken away, want 1 and 0",
				w.count("pages", "id = ?", first), w.count("pages", "id = ?", second))
		}
	})
}

// meanwhile is a store in which something happens just as the change log is
// read.
type meanwhile struct {
	store.Queries
	happens func()
}

func (m meanwhile) ListChanges(ctx context.Context, arg sqlitedb.ListChangesParams) ([]sqlitedb.ChangeLog, error) {
	m.happens()
	return m.Queries.ListChanges(ctx, arg)
}

// A pull during which the person's access changed answers that it did: what
// it read was picked by the access from before, and its change number would
// be past the reset, so that no later pull would say so.
func TestAPullAcrossAChangeOfAccessSaysSo(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p := w.project("Hidden")
		seq, err := w.st.GetChangeSeq(ctx, w.ws)
		must(t, err)
		plain := w.st.Queries
		w.st.Queries = meanwhile{plain, func() {
			w.share(p, true)
			w.push("owner", op("page", uuid.NewString(), later(0), newPage(p, nil, "New")))
		}}
		_, err = w.svc.Pull(ctx, w.users["guest"], w.ws, seq)
		w.st.Queries = plain
		if apperr.KindOf(err) != apperr.Gone {
			t.Errorf("the pull answers %v, want that access changed", err)
		}
	})
}

// A guest's trash holds what is deleted in the projects shared with them,
// and nothing of any other, of the library's or of anyone's Unfiled.
func TestAGuestsTrashIsTheirProjectsAlone(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		shared, hidden, gone := w.project("Shared"), w.project("Hidden"), w.project("Unannounced")
		w.share(shared, true)
		w.push("owner", op("project", gone, later(1), deletedNow()))
		var theirs []string
		all := 1
		for _, project := range []any{shared, hidden, nil} {
			made := map[string]map[string]any{"folder": w.newFolder("owner", project, "Maps")}
			if p, ok := project.(string); ok {
				made["page"] = newPage(p, w.mainPage(p), "Notes")
			} else {
				made["page_template"] = map[string]any{"name": "Ship", "sort_key": "a0"}
			}
			for entity, row := range made {
				id := uuid.NewString()
				for _, res := range w.push("owner", op(entity, id, later(1), row), op(entity, id, later(2), deletedNow())) {
					wantStatus(t, res, "applied")
				}
				all++
				if project == shared {
					theirs = append(theirs, id)
				}
			}
		}
		listed := func(role string) []string {
			trash, err := w.svc.Trash(ctx, w.users[role], w.ws)
			must(t, err)
			var ids []string
			for _, r := range trash {
				ids = append(ids, r.ID)
			}
			slices.Sort(ids)
			return ids
		}
		slices.Sort(theirs)
		// Something of the owner's own is in nobody else's.
		own := uuid.NewString()
		w.all("owner", op("page", own, later(1), newPage(nil, nil, "Mine")), op("page", own, later(2), deletedNow()))
		if got := listed("owner"); !slices.Contains(got, own) {
			t.Errorf("the owner's trash lacks their own page: %v", got)
		}
		if got := listed("guest"); !slices.Equal(got, theirs) {
			t.Errorf("the guest's trash holds %v, want %v", got, theirs)
		}
		if got := listed("member"); len(got) != all {
			t.Errorf("a member's trash holds %d, want %d", len(got), all)
		}
	})
}

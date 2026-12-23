package syncer_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// filled is a notebook with two subnotebooks, one shared with the guest, each
// with a note in it.
type filled struct {
	*world
	shared, private string
	note            string // a note of the shared subnotebook
}

func fill(t *testing.T, d *db.DB) *filled {
	t.Helper()
	w := newWorld(t, d)
	f := &filled{world: w, shared: w.subnotebook("Shared"), private: w.subnotebook("Private")}
	f.note = topNote(f.shared)
	h := hlcAt(time.Now().Add(-time.Minute), "a")
	for _, res := range w.push("owner",
		op("note", f.note, h, newNote(f.shared, nil, "")),
		op("note", topNote(f.private), h, newNote(f.private, nil, "")),
	) {
		wantStatus(t, res, "applied")
	}
	w.share(f.shared, true)
	return f
}

// newNotebook makes an empty notebook with nobody in it.
func newNotebook(t *testing.T, st *store.Store) string {
	t.Helper()
	id := uuid.NewString()
	must(t, st.CreateNotebook(context.Background(), sqlitedb.CreateNotebookParams{ID: id, Name: "Other", Slug: "other-" + id[:8], Now: store.Now()}))
	return id
}

func rowsOf(t *testing.T, f *filled, userID, ws string) []syncer.Row {
	t.Helper()
	snap, err := f.svc.Bootstrap(context.Background(), userID, ws)
	must(t, err)
	return snap.Rows
}

func titled(rows []syncer.Row, entity, field, value string) []syncer.Row {
	var out []syncer.Row
	for _, r := range rows {
		if r.Entity == entity && r.Fields[field] == value {
			out = append(out, r)
		}
	}
	return out
}

func counts(rows []syncer.Row) map[string]int {
	out := map[string]int{}
	for _, r := range rows {
		out[r.Entity]++
	}
	return out
}

func find(rows []syncer.Row, entity, id string) *syncer.Row {
	for i := range rows {
		if rows[i].Entity == entity && rows[i].ID == id {
			return &rows[i]
		}
	}
	return nil
}

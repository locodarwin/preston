package syncer_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func deletedNow() map[string]any {
	return map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}
}

// takes pushes an op a device made and pulls, merging as a device does, and
// returns the row as the device then has it.
func (w *world) takes(role string, o syncer.Op) map[string]any {
	w.t.Helper()
	ctx := context.Background()
	mine, clocks := map[string]any{}, map[string]string{}
	if row, ok := w.snapshotOf(role, o.Entity, o.ID); ok {
		mine, clocks = row.Fields, row.Clocks
	}
	for name, raw := range o.Fields {
		var val any
		must(w.t, json.Unmarshal(raw, &val))
		mine[name], clocks[name] = val, o.HLC
	}
	seq, err := w.st.GetChangeSeq(ctx, w.ws)
	must(w.t, err)
	wantStatus(w.t, w.push(role, o)[0], "applied")
	changes, err := w.svc.Pull(ctx, w.users[role], w.ws, seq)
	must(w.t, err)
	for _, c := range changes.Changes {
		for name, val := range c.Fields {
			if c.ID == o.ID && c.Clocks[name] > clocks[name] {
				mine[name], clocks[name] = val, c.Clocks[name]
			}
		}
	}
	return mine
}

func (w *world) snapshotOf(role, entity, id string) (syncer.Row, bool) {
	w.t.Helper()
	snap, err := w.svc.Bootstrap(context.Background(), w.users[role], w.ws)
	must(w.t, err)
	for _, r := range snap.Rows {
		if r.Entity == entity && r.ID == id {
			return r, true
		}
	}
	return syncer.Row{}, false
}

// A book begun offline in a series that someone has since put in the trash,
// or that is gone from it, is made with all its writing, in no series. REST,
// whose caller hears why, and a book that is already there are refused.
func TestABookMadeOfflineOutlivesItsSeries(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, elsewhere := newWorld(t, d), newWorld(t, d)
		trashed, theirs := uuid.NewString(), uuid.NewString()
		w.push("owner", op("series", trashed, later(0), newSeries("Saga")), op("series", trashed, later(1), deletedNow()))
		elsewhere.push("owner", op("series", theirs, later(0), newSeries("Not yours")))
		for what, series := range map[string]string{"in the trash": trashed, "purged": uuid.NewString(), "of another library": theirs} {
			p, s := uuid.NewString(), uuid.NewString()
			if got := w.takes("member", op("project", p, later(2), merge(newProject("Book two"), map[string]any{"series_id": series}))); got["series_id"] != nil {
				t.Errorf("a series %s: the device has the book in %v", what, got["series_id"])
			}
			for _, res := range w.push("member",
				op("section", s, later(3), newSection(p, "Chapter one")),
				op("section_update", uuid.NewString(), later(4), sectionRow(s, edit(t, 11, "A week of writing.")))) {
				wantStatus(t, res, "applied")
			}
			if got := w.rowFields("project", p); got["series_id"] != nil || got["name"] != "Book two" {
				t.Errorf("a series %s: the book is %v", what, got)
			}
			if got := w.rowFields("section", s)["body"]; got != "A week of writing." {
				t.Errorf("a series %s: the chapter says %q", what, got)
			}
		}

		there := w.project("Already here")
		wantRefused(t, "a project moved to a trashed series", w.push("member", op("project", there, later(5), map[string]any{"series_id": trashed}))[0], "in the trash")
		_, _, err := w.write("member", syncer.Write{Entity: "project", Mode: syncer.Create,
			Fields: fields(map[string]any{"name": "By script", "type": "novel", "series_id": trashed})})
		wantKind(t, err, apperr.Invalid)
	})
}

// A scene added offline to a chapter that has moved deeper, or is gone, is
// made with its text, as deep as there is room above it, or at the top. The
// device takes the place it was given.
func TestASceneMadeOfflineFindsRoom(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.project("Book")
		chain := w.chain(p, 5)
		wantStatus(t, w.push("owner", op("section", chain[0], later(5), map[string]any{"parent_id": w.section(p, "Volume").ID}))[0], "applied")
		scene := func(what, parent string, want any) {
			t.Helper()
			s := uuid.NewString()
			if got := w.takes("member", op("section", s, later(6), sectionIn(p, parent, "Scene"))); got["parent_id"] != want {
				t.Errorf("%s: the device has it in %v, want %v", what, got["parent_id"], want)
			}
			wantStatus(t, w.push("member", op("section_update", uuid.NewString(), later(7), sectionRow(s, edit(t, 11, "A week of writing."))))[0], "applied")
			if got := w.rowFields("section", s); got["parent_id"] != want || got["body"] != "A week of writing." {
				t.Errorf("%s: %v, want it in %v", what, got, want)
			}
		}
		// The volume and four of the chain are above the deepest it can be.
		scene("in a chapter now too deep", chain[4], chain[3])
		scene("in a chapter that is gone", uuid.NewString(), nil)
		checkTree(t, w)

		_, _, err := w.write("member", syncer.Write{Entity: "section", Mode: syncer.Create, Fields: fields(sectionIn(p, chain[4], "By script"))})
		wantKind(t, err, apperr.Invalid)
	})
}

// The same for a page and a folder: a page goes to the top of its bible, and
// a folder to the top of its project's files.
func TestAPageAndAFolderMadeOfflineFindRoom(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p, other := w.project("Book"), w.project("Other")
		main := w.mainPage(p)
		page := uuid.NewString()
		if got := w.takes("member", op("page", page, later(1), newPage(p, uuid.NewString(), "Notes"))); got["parent_id"] != nil {
			t.Errorf("a page under one that is gone: the device has it in %v, want the top", got["parent_id"])
		}
		wantStatus(t, w.push("member", op("page_update", uuid.NewString(), later(2), pageRow(page, edit(t, 11, "A week of notes."))))[0], "applied")
		if got := w.rowFields("page", page); got["parent_id"] != nil || got["space_id"] != syncer.SpaceID(p, "bible") || got["body"] != "A week of notes." {
			t.Errorf("a page under one that is gone: %v", got)
		}
		// As deep as pages go, and one more.
		deep := []string{main}
		for range 64 {
			id := uuid.NewString()
			wantStatus(t, w.push("owner", op("page", id, later(1), newPage(p, deep[len(deep)-1], "Deep")))[0], "applied")
			deep = append(deep, id)
		}
		if got := w.takes("member", op("page", uuid.NewString(), later(3), newPage(p, deep[64], "Deeper"))); got["parent_id"] != deep[63] {
			t.Errorf("a page past the depth is in %v, want %v", got["parent_id"], deep[63])
		}

		folder := func(what, parent string, want any) {
			t.Helper()
			if got := w.takes("member", op("folder", uuid.NewString(), later(3), merge(w.newFolder("member", p, "Maps"), map[string]any{"parent_id": parent}))); got["parent_id"] != want {
				t.Errorf("%s: the device has it in %v, want %v", what, got["parent_id"], want)
			}
		}
		moved := uuid.NewString()
		wantStatus(t, w.push("owner", op("folder", moved, later(0), w.newFolder("owner", p, "Research")))[0], "applied")
		wantStatus(t, w.push("owner", op("folder", moved, later(1), map[string]any{"project_id": other}))[0], "applied")
		folder("in a folder that is gone", uuid.NewString(), nil)
		folder("in a folder now in another project's files", moved, nil)
		at := ""
		var folders []string
		for range 33 {
			id := uuid.NewString()
			f := w.newFolder("owner", p, "Deep")
			if at != "" {
				f["parent_id"] = at
			}
			wantStatus(t, w.push("owner", op("folder", id, later(1), f))[0], "applied")
			at, folders = id, append(folders, id)
		}
		folder("in a folder too deep", folders[32], folders[31])
	})
}

// A move made offline that can no longer be made leaves the row where it
// was, on the device too, and what was written with it is kept. A move that
// is only that is refused, so whoever made it hears.
func TestAMoveThatCannotBeMadeLeavesTheRestOfTheEdit(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.project("Book")
		w.mainPage(p)
		for entity, row := range map[string]func(parent any) map[string]any{
			"section": func(parent any) map[string]any {
				return merge(newSection(p, "Old"), map[string]any{"parent_id": parent})
			},
			"page": func(parent any) map[string]any {
				return newPage(p, parent, "Old")
			},
			"folder": func(parent any) map[string]any {
				return merge(w.newFolder("owner", p, "Old"), map[string]any{"parent_id": parent})
			},
		} {
			title := "title"
			if entity == "folder" {
				title = "name"
			}
			top, id := uuid.NewString(), uuid.NewString()
			for _, res := range w.push("owner", op(entity, top, later(0), row(nil)), op(entity, id, later(0), row(top))) {
				wantStatus(t, res, "applied")
			}
			gone := uuid.NewString()
			got := w.takes("member", op(entity, id, later(1), map[string]any{"parent_id": gone, title: "New"}))
			if got["parent_id"] != top || w.rowFields(entity, id)["parent_id"] != top || w.rowFields(entity, id)[title] != "New" {
				t.Errorf("a %s moved into one that is gone: the device has it in %v, the server %v; want it still in %s, renamed", entity, got["parent_id"], w.rowFields(entity, id), top)
			}
			got = w.takes("member", op(entity, top, later(2), map[string]any{"parent_id": id, title: "Newer"}))
			if was := row(nil)["parent_id"]; got["parent_id"] != was || w.rowFields(entity, top)["parent_id"] != was || w.rowFields(entity, top)[title] != "Newer" {
				t.Errorf("a %s moved into one inside it: the device has it in %v, the server %v; want it still in %v, renamed", entity, got["parent_id"], w.rowFields(entity, top), was)
			}
			wantRefused(t, "a move alone", w.push("member", op(entity, id, later(3), map[string]any{"parent_id": gone}))[0], "does not exist")
		}
		checkTree(t, w)
	})
}

// A page moved to another bible, under a page that is gone or one of its own
// subpages, or to a bible that is gone, stays in the bible it was in with
// all that is under it, and keeps what else the device wrote.
func TestAPageThatCannotMoveToABibleStaysInItsOwn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p, other := w.project("Book"), w.project("Other")
		here, there := syncer.SpaceID(p, "bible"), syncer.SpaceID(other, "bible")
		top, under := uuid.NewString(), uuid.NewString()
		w.all("owner", op("page", top, later(0), newPage(p, nil, "People")), op("page", under, later(0), newPage(p, top, "Korrin")))
		n := 0
		for what, to := range map[string]map[string]any{
			"under a page that is gone": {"space_id": there, "parent_id": uuid.NewString()},
			"under its own subpage":     {"space_id": there, "parent_id": under},
			"to a bible that is gone":   {"space_id": uuid.NewString(), "parent_id": nil},
		} {
			n++
			seq := w.seq()
			got := w.takes("member", op("page", top, later(n), merge(map[string]any{"title": what, "sort_key": "a1"}, to)))
			for name, want := range map[string]any{"space_id": here, "parent_id": nil, "sort_key": "a0", "title": what} {
				if got[name] != want || w.rowFields("page", top)[name] != want {
					t.Errorf("%s: %s is %v on the device and %v on the server, want %v", what, name, got[name], w.rowFields("page", top)[name], want)
				}
			}
			if w.rowFields("page", under)["space_id"] != here || strings.Contains(w.pulled("owner", seq), under) {
				t.Errorf("%s: the page under it moved", what)
			}
		}
	})
}

// Typing for a section or page that is gone cannot be placed; its refusal
// is one the app offers the text back for.
func TestTypingForWhatIsGoneIsOfferedBack(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		for entity, row := range map[string]map[string]any{
			"section_update": sectionRow(uuid.NewString(), edit(t, 11, "Words.")),
			"page_update":    pageRow(uuid.NewString(), edit(t, 11, "Words.")),
		} {
			res := w.push("member", op(entity, uuid.NewString(), later(1), row))[0]
			wantRefused(t, "a "+entity, res, "does not exist")
			if res.Code != syncer.RefusedCode {
				t.Errorf("a %s for what is gone has the code %q", entity, res.Code)
			}
		}
	})
}

package syncer_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// A refused write says nothing of rows its sender cannot see: a row in a
// subnotebook hidden from them, or in someone else's Unfiled, answers as one that
// does not exist. The rows to ask about are made for each person: a guest, and
// a member, who sees every subnotebook but no one else's Unfiled.
func TestRefusalsTellNothingHidden(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		shared, hidden := w.subnotebook("Shared"), w.subnotebook("Hidden")
		w.share(shared, true)
		inHidden, unfiled := uuid.NewString(), uuid.NewString()
		w.all("owner",
			op("note", inHidden, hlcAt(now, "a"), newNote(hidden, nil, "Layoffs")),
			op("note", unfiled, hlcAt(now, "a"), newNote(nil, nil, "Quit in spring")),
		)
		later := func(n int) string { return hlcAt(now.Add(time.Duration(n)*time.Second), "g") }
		for _, c := range []struct{ role, secret string }{{"guest", inHidden}, {"guest", unfiled}, {"member", unfiled}} {
			mine, owned, drawing := uuid.NewString(), uuid.NewString(), uuid.NewString()
			w.all("owner", op("note", mine, hlcAt(now, "a"), newNote(shared, nil, "Paint")))
			w.all(c.role, op("note", owned, later(0), newNote(nil, nil, "Of their own")),
				op("note_drawing", drawing, later(0), map[string]any{"note_id": mine, "made_by": w.users[c.role]}))
			// said is all that the answers to every write about a note say.
			said := func(id string) string {
				t.Helper()
				var out []string
				ask := func(what string, o syncer.Op) {
					t.Helper()
					res := w.push(c.role, o)[0]
					if raw := string(mustJSON(t, res.Row)); strings.Contains(raw, "Layoffs") || strings.Contains(raw, "Quit") {
						t.Fatalf("the %s is told of the note: %s", c.role, raw)
					}
					out = append(out, fmt.Sprintf("%s: %s %s %s %v", what, res.Status, res.Code, res.Message, res.Row != nil))
				}
				me := w.users[c.role]
				for what, f := range map[string]map[string]any{
					"renamed": {"title": "Mine"}, "written": {"body": "Mine"}, "moved in": {"subnotebook_id": shared, "parent_id": nil},
					"taken": {"subnotebook_id": nil, "unfiled_by": me, "parent_id": nil}, "locked": {"locked_by": me}, "deleted": {"deleted_at": now},
					"put under one": {"parent_id": mine},
				} {
					ask(what, op("note", id, later(1), f))
				}
				ask("a note moved under it", op("note", mine, later(1), map[string]any{"parent_id": id}))
				ask("their own moved under it", op("note", owned, later(1), map[string]any{"parent_id": id}))
				ask("typing", op("note_update", uuid.NewString(), later(1), typed(t, id, 9, "Mine")))
				ask("a field", op("note_field", syncer.NoteFieldID(id, "home"), later(1), fieldOn(id, "home", "Home", "short_text", "")))
				ask("a link to it", op("note_field", uuid.NewString(), later(1), fieldOn(mine, nil, "Ally", "link", id)))
				ask("a thread", threadOn(me, id, uuid.NewString(), uuid.NewString(), "x", later(1))[0])
				ask("a drawing", op("note_drawing", uuid.NewString(), later(1), map[string]any{"note_id": id, "made_by": me}))
				ask("a shape", op("drawing_shape", uuid.NewString(), later(1), shapeRow(id, drawing, "rect", nil)))
				// Through REST too.
				for what, f := range map[string]map[string]any{"title": {"title": "Mine"}, "place": {"subnotebook_id": shared, "parent_id": nil}} {
					_, _, err := w.write(c.role, syncer.Write{Entity: "note", ID: id, Mode: syncer.Update, Fields: fields(f)})
					out = append(out, fmt.Sprintf("rest %s: %v %v", what, apperr.KindOf(err), err))
				}
				_, _, err := w.write(c.role, syncer.Write{Entity: "note", ID: id, Mode: syncer.Delete})
				out = append(out, fmt.Sprintf("rest delete: %v %v", apperr.KindOf(err), err))
				_, _, err = w.write(c.role, syncer.Write{Entity: "note", ID: mine, Mode: syncer.Update, Fields: fields(map[string]any{"parent_id": id})})
				out = append(out, fmt.Sprintf("rest under: %v %v", apperr.KindOf(err), err))
				_, _, err = w.write(c.role, syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"parent_id": id})})
				out = append(out, fmt.Sprintf("rest new under: %v %v", apperr.KindOf(err), err))
				for _, m := range []syncer.NoteMove{{NoteIDs: []string{id}, SubnotebookID: shared}, {NoteIDs: []string{id}}, {NoteIDs: []string{mine}, ParentID: id}, {NoteIDs: []string{owned}, ParentID: id}} {
					_, err := w.svc.MoveNotes(t.Context(), w.users[c.role], w.ws, m)
					out = append(out, fmt.Sprintf("moved: %v %v", apperr.KindOf(err), err))
				}
				slices.Sort(out)
				return strings.Join(out, "\n")
			}
			if got, want := said(c.secret), said(uuid.NewString()); got != want {
				t.Errorf("the %s can tell that a note is there:\n%s\n\none that is not:\n%s", c.role, got, want)
			}
			// A new note under it is made either way, at the top.
			for what, parent := range map[string]string{"hidden": c.secret, "missing": uuid.NewString()} {
				id := uuid.NewString()
				res := w.push(c.role, op("note", id, later(1), newNote(shared, parent, "One")))[0]
				if got := w.rowFields("note", id); res.Status != "applied" || res.Message != "" || got["parent_id"] != nil || got["subnotebook_id"] != shared {
					t.Errorf("the %s's new note under a %s one: %s %q, in %v", c.role, what, res.Status, res.Message, got)
				}
			}
			// And one in a subnotebook that is hidden, or is not there, is their own.
			for what, subnotebook := range map[string]string{"hidden": hidden, "missing": uuid.NewString()} {
				if c.role == "member" && what == "hidden" {
					continue // it isn't, from them
				}
				id := uuid.NewString()
				res := w.push(c.role, op("note", id, later(1), newNote(subnotebook, nil, "Two")))[0]
				if got := w.rowFields("note", id); res.Status != "applied" || res.Message != "" || got["subnotebook_id"] != nil || got["unfiled_by"] != w.users[c.role] {
					t.Errorf("the %s's new note in a %s subnotebook: %s %q, in %v", c.role, what, res.Status, res.Message, got)
				}
			}
		}
		for id, title := range map[string]string{inHidden: "Layoffs", unfiled: "Quit in spring"} {
			if got := w.rowFields("note", id); got["title"] != title || got["body"] != "" || got["deleted_at"] != nil || got["locked_by"] != nil {
				t.Errorf("the note was changed: %v", got)
			}
		}
	})
}

// A guest's refusal names the rule where their own request decides it (the
// kind of row), and the general rule otherwise, so it never says where a
// hidden row lives; for one there is, it is what they would be told if it were
// gone.
func TestGuestRefusalsNameTheRule(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		shared, hidden := w.subnotebook("Shared"), w.subnotebook("Hidden")
		w.share(shared, true)
		secret := uuid.NewString()
		w.all("owner", op("note", secret, hlcAt(now, "a"), newNote(hidden, nil, "Layoffs")))
		const general = "Guests can only change what is in the subnotebooks shared with them."
		later := hlcAt(now.Add(time.Second), "g")
		for _, c := range []struct {
			name, entity, id string
			fields           map[string]any
			want             string
		}{
			{"a subnotebook", "subnotebook", uuid.NewString(), newSubnotebook("Mine"), "Guests can't make or change"},
			{"a shared subnotebook's place in the trash", "subnotebook", shared, deletedNow(), "Only the subnotebook's owner"},
			{"a note template", "note_template", uuid.NewString(), map[string]any{"name": "Mine", "sort_key": "a0"}, "Guests can't make or change"},
			{"a hidden note", "note", secret, map[string]any{"title": "Mine"}, "What this belongs to is gone"},
			{"a thread on a hidden note", "note_thread", uuid.NewString(), map[string]any{"note_id": secret, "created_by": w.users["guest"], "quote": ""}, "What this belongs to is gone"},
			{"a folder in Notebook Files", "folder", uuid.NewString(), w.newFolder("guest", nil, "Mine"), general},
		} {
			res := w.push("guest", op(c.entity, c.id, later, c.fields))[0]
			if res.Status != "rejected" || !strings.HasPrefix(res.Message, c.want) {
				t.Errorf("%s: %s %q, want %q", c.name, res.Status, res.Message, c.want)
			}
		}
	})
}

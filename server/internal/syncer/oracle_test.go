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
// project hidden from them, or in someone else's Unfiled, answers as one that
// does not exist. The rows to ask about are made for each person: a guest, and
// a member, who sees every project but no one else's Unfiled.
func TestRefusalsTellNothingHidden(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		shared, hidden := w.project("Shared"), w.project("Hidden")
		w.share(shared, true)
		inHidden, unfiled := uuid.NewString(), uuid.NewString()
		w.all("owner",
			op("page", inHidden, hlcAt(now, "a"), newPage(hidden, nil, "Layoffs")),
			op("page", unfiled, hlcAt(now, "a"), newPage(nil, nil, "Quit in spring")),
		)
		later := func(n int) string { return hlcAt(now.Add(time.Duration(n)*time.Second), "g") }
		for _, c := range []struct{ role, secret string }{{"guest", inHidden}, {"guest", unfiled}, {"member", unfiled}} {
			mine, owned, drawing := uuid.NewString(), uuid.NewString(), uuid.NewString()
			w.all("owner", op("page", mine, hlcAt(now, "a"), newPage(shared, nil, "Paint")))
			w.all(c.role, op("page", owned, later(0), newPage(nil, nil, "Of their own")),
				op("page_drawing", drawing, later(0), map[string]any{"page_id": mine, "made_by": w.users[c.role]}))
			// said is all that the answers to every write about a page say.
			said := func(id string) string {
				t.Helper()
				var out []string
				ask := func(what string, o syncer.Op) {
					t.Helper()
					res := w.push(c.role, o)[0]
					if raw := string(mustJSON(t, res.Row)); strings.Contains(raw, "Layoffs") || strings.Contains(raw, "Quit") {
						t.Fatalf("the %s is told of the page: %s", c.role, raw)
					}
					out = append(out, fmt.Sprintf("%s: %s %s %s %v", what, res.Status, res.Code, res.Message, res.Row != nil))
				}
				me := w.users[c.role]
				for what, f := range map[string]map[string]any{
					"renamed": {"title": "Mine"}, "written": {"body": "Mine"}, "moved in": {"project_id": shared, "parent_id": nil},
					"taken": {"project_id": nil, "unfiled_by": me, "parent_id": nil}, "locked": {"locked_by": me}, "deleted": {"deleted_at": now},
					"put under one": {"parent_id": mine},
				} {
					ask(what, op("page", id, later(1), f))
				}
				ask("a page moved under it", op("page", mine, later(1), map[string]any{"parent_id": id}))
				ask("their own moved under it", op("page", owned, later(1), map[string]any{"parent_id": id}))
				ask("typing", op("page_update", uuid.NewString(), later(1), typed(t, id, 9, "Mine")))
				ask("a field", op("page_field", syncer.PageFieldID(id, "home"), later(1), fieldOn(id, "home", "Home", "short_text", "")))
				ask("a link to it", op("page_field", uuid.NewString(), later(1), fieldOn(mine, nil, "Ally", "link", id)))
				ask("a thread", threadOn(me, id, uuid.NewString(), uuid.NewString(), "x", later(1))[0])
				ask("a drawing", op("page_drawing", uuid.NewString(), later(1), map[string]any{"page_id": id, "made_by": me}))
				ask("a shape", op("drawing_shape", uuid.NewString(), later(1), shapeRow(id, drawing, "rect", nil)))
				// Through REST too.
				for what, f := range map[string]map[string]any{"title": {"title": "Mine"}, "place": {"project_id": shared, "parent_id": nil}} {
					_, _, err := w.write(c.role, syncer.Write{Entity: "page", ID: id, Mode: syncer.Update, Fields: fields(f)})
					out = append(out, fmt.Sprintf("rest %s: %v %v", what, apperr.KindOf(err), err))
				}
				_, _, err := w.write(c.role, syncer.Write{Entity: "page", ID: id, Mode: syncer.Delete})
				out = append(out, fmt.Sprintf("rest delete: %v %v", apperr.KindOf(err), err))
				_, _, err = w.write(c.role, syncer.Write{Entity: "page", ID: mine, Mode: syncer.Update, Fields: fields(map[string]any{"parent_id": id})})
				out = append(out, fmt.Sprintf("rest under: %v %v", apperr.KindOf(err), err))
				_, _, err = w.write(c.role, syncer.Write{Entity: "page", Mode: syncer.Create, Fields: fields(map[string]any{"parent_id": id})})
				out = append(out, fmt.Sprintf("rest new under: %v %v", apperr.KindOf(err), err))
				for _, m := range []syncer.PageMove{{PageIDs: []string{id}, ProjectID: shared}, {PageIDs: []string{id}}, {PageIDs: []string{mine}, ParentID: id}, {PageIDs: []string{owned}, ParentID: id}} {
					_, err := w.svc.MovePages(t.Context(), w.users[c.role], w.ws, m)
					out = append(out, fmt.Sprintf("moved: %v %v", apperr.KindOf(err), err))
				}
				slices.Sort(out)
				return strings.Join(out, "\n")
			}
			if got, want := said(c.secret), said(uuid.NewString()); got != want {
				t.Errorf("the %s can tell that a page is there:\n%s\n\none that is not:\n%s", c.role, got, want)
			}
			// A new page under it is made either way, at the top.
			for what, parent := range map[string]string{"hidden": c.secret, "missing": uuid.NewString()} {
				id := uuid.NewString()
				res := w.push(c.role, op("page", id, later(1), newPage(shared, parent, "One")))[0]
				if got := w.rowFields("page", id); res.Status != "applied" || res.Message != "" || got["parent_id"] != nil || got["project_id"] != shared {
					t.Errorf("the %s's new page under a %s one: %s %q, in %v", c.role, what, res.Status, res.Message, got)
				}
			}
			// And one in a project that is hidden, or is not there, is their own.
			for what, project := range map[string]string{"hidden": hidden, "missing": uuid.NewString()} {
				if c.role == "member" && what == "hidden" {
					continue // it isn't, from them
				}
				id := uuid.NewString()
				res := w.push(c.role, op("page", id, later(1), newPage(project, nil, "Two")))[0]
				if got := w.rowFields("page", id); res.Status != "applied" || res.Message != "" || got["project_id"] != nil || got["unfiled_by"] != w.users[c.role] {
					t.Errorf("the %s's new page in a %s project: %s %q, in %v", c.role, what, res.Status, res.Message, got)
				}
			}
		}
		for id, title := range map[string]string{inHidden: "Layoffs", unfiled: "Quit in spring"} {
			if got := w.rowFields("page", id); got["title"] != title || got["body"] != "" || got["deleted_at"] != nil || got["locked_by"] != nil {
				t.Errorf("the page was changed: %v", got)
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
		shared, hidden := w.project("Shared"), w.project("Hidden")
		w.share(shared, true)
		secret := uuid.NewString()
		w.all("owner", op("page", secret, hlcAt(now, "a"), newPage(hidden, nil, "Layoffs")))
		const general = "Guests can only change what is in the subnotebooks shared with them."
		later := hlcAt(now.Add(time.Second), "g")
		for _, c := range []struct {
			name, entity, id string
			fields           map[string]any
			want             string
		}{
			{"a project", "project", uuid.NewString(), newProject("Mine"), "Guests can't make or change"},
			{"a shared project's place in the trash", "project", shared, deletedNow(), "Only the subnotebook's owner"},
			{"a page template", "page_template", uuid.NewString(), map[string]any{"name": "Mine", "sort_key": "a0"}, "Guests can't make or change"},
			{"a hidden page", "page", secret, map[string]any{"title": "Mine"}, "What this belongs to is gone"},
			{"a thread on a hidden page", "page_thread", uuid.NewString(), map[string]any{"page_id": secret, "created_by": w.users["guest"], "quote": ""}, "What this belongs to is gone"},
			{"a folder in Library Files", "folder", uuid.NewString(), w.newFolder("guest", nil, "Mine"), general},
		} {
			res := w.push("guest", op(c.entity, c.id, later, c.fields))[0]
			if res.Status != "rejected" || !strings.HasPrefix(res.Message, c.want) {
				t.Errorf("%s: %s %q, want %q", c.name, res.Status, res.Message, c.want)
			}
		}
	})
}

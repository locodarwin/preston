package syncer_test

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// A guest's refused write says nothing of rows they cannot see: a row in
// another project answers as one that does not exist, and so does a series,
// which guests never see.
func TestRefusalsTellGuestsNothingHidden(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		shared, hidden := w.project("Shared"), w.project("Hidden")
		w.share(shared, true)
		mine, secret, series := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.push("owner",
			op("section", mine, hlcAt(now, "a"), newSection(shared, "Paint")),
			op("section", secret, hlcAt(now, "a"), newSection(hidden, "Layoffs")),
			op("series", series, hlcAt(now, "a"), newSeries("Unannounced")),
		)

		later := hlcAt(now.Add(time.Second), "g")
		message := func(entity, id string, fields map[string]any) string {
			t.Helper()
			res := w.push("guest", op(entity, id, later, fields))[0]
			if res.Status != "rejected" || res.Row != nil && res.Row.ID != mine && res.Row.ID != shared {
				t.Fatalf("%v: %s, row %v", fields, res.Status, res.Row)
			}
			return res.Message
		}
		same := func(what, hiddenMsg, missingMsg string) {
			t.Helper()
			if hiddenMsg != missingMsg {
				t.Errorf("%s: a hidden row answers %q, a missing one %q", what, hiddenMsg, missingMsg)
			}
		}
		// A new section is made either way, at the top.
		for what, parent := range map[string]string{"hidden": secret, "missing": uuid.NewString()} {
			id := uuid.NewString()
			res := w.push("guest", op("section", id, later, sectionIn(shared, parent, "One")))[0]
			if got := w.rowFields("section", id); res.Status != "applied" || res.Message != "" || got["parent_id"] != nil {
				t.Errorf("a new section in a %s one: %s %q, in %v", what, res.Status, res.Message, got["parent_id"])
			}
		}
		same("a section's new parent",
			message("section", mine, map[string]any{"parent_id": secret}),
			message("section", mine, map[string]any{"parent_id": uuid.NewString()}))
		same("a project's series",
			message("project", shared, map[string]any{"series_id": series}),
			message("project", shared, map[string]any{"series_id": uuid.NewString()}))
		same("a new section's project",
			message("section", uuid.NewString(), newSection(hidden, "One")),
			message("section", uuid.NewString(), newSection(uuid.NewString(), "Two")))
	})
}

// A guest's refusal names the rule where their own request decides it (the
// kind of row), and the general rule
// otherwise, so it never says where a hidden row lives; for one there is, it is
// what they would be told if it were gone.
func TestGuestRefusalsNameTheRule(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		shared, hidden := w.project("Shared"), w.project("Hidden")
		w.share(shared, true)
		secret, home, hiddenMain := uuid.NewString(), topPage(w.ws), topPage(hidden)
		w.push("owner",
			op("section", secret, hlcAt(now, "a"), newSection(hidden, "Layoffs")),
			op("page", home, hlcAt(now, "a"), pageIn(w.membersBible(), nil, "")),
			op("page", hiddenMain, hlcAt(now, "a"), newPage(hidden, nil, "")),
		)
		const general = "Guests can only change what is in the projects shared with them."
		later := hlcAt(now.Add(time.Second), "g")
		thread := func(page string) map[string]any {
			return map[string]any{"page_id": page, "created_by": w.users["guest"], "quote": ""}
		}
		for _, c := range []struct {
			name, entity, id string
			fields           map[string]any
			want             string
		}{
			{"a project", "project", uuid.NewString(), newProject("Mine"), "Guests can't make or change projects"},
			{"a shared project's series", "project", shared, map[string]any{"series_number": "2"}, "Only the library's members can change where a book is"},
			{"a shared project's place in the trash", "project", shared, deletedNow(), "Only the book's owner"},
			{"a series", "series", uuid.NewString(), newSeries("Mine"), "Guests can't make or change series"},
			{"a page template", "page_template", uuid.NewString(), map[string]any{"name": "Mine", "sort_key": "a0"}, "Guests can't make or change page templates"},
			{"a page in a series' bible", "page", uuid.NewString(), pageIn(w.membersBible(), nil, "Mine"), general},
			{"a page in a hidden project's bible", "page", uuid.NewString(), newPage(hidden, nil, "Mine"), general},
			{"a page in no space there is", "page", uuid.NewString(), pageIn(uuid.NewString(), nil, "Mine"), general},
			{"a new section in a hidden project", "section", uuid.NewString(), newSection(hidden, "Mine"), general},
			{"a hidden section", "section", secret, map[string]any{"title": "Mine"}, "What this belongs to is gone"},
			{"a thread on a hidden page", "page_thread", uuid.NewString(), thread(hiddenMain), general},
			{"a thread on the library's page", "page_thread", uuid.NewString(), thread(home), general},
		} {
			res := w.push("guest", op(c.entity, c.id, later, c.fields))[0]
			if res.Status != "rejected" || !strings.HasPrefix(res.Message, c.want) {
				t.Errorf("%s: %s %q, want %q", c.name, res.Status, res.Message, c.want)
			}
		}
		// A new page is made under neither, at the top of the bible it names.
		w.push("owner", bibleOf(shared, hlcAt(now, "a")))
		for what, parent := range map[string]string{"hidden": home, "missing": uuid.NewString()} {
			id := uuid.NewString()
			res := w.push("guest", op("page", id, later, newPage(shared, parent, "Mine")))[0]
			if got := w.rowFields("page", id); res.Status != "applied" || res.Message != "" || got["parent_id"] != nil || got["space_id"] != syncer.SpaceID(shared, "bible") {
				t.Errorf("a new page under a %s one: %s %q, in %v", what, res.Status, res.Message, got)
			}
			move := w.push("guest", op("page", id, hlcAt(now.Add(2*time.Second), "g"), map[string]any{"parent_id": parent}))[0]
			if move.Message != "parent_id points at a page that does not exist." {
				t.Errorf("a page moved under a %s one: %s %q", what, move.Status, move.Message)
			}
		}
	})
}

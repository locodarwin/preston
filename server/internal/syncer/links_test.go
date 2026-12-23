package syncer_test

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func pageRow(page string, update []byte) map[string]any {
	return map[string]any{"page_id": page, "data": encode(update), "deleted_at": nil}
}

func TestLinkTargets(t *testing.T) {
	syncer.SetAppAddress("https://preston.example.com")
	defer syncer.SetAppAddress("")
	id, other := "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c"
	for href, want := range map[string]string{
		"/?page=" + id:                               "page " + id,
		"/projects/" + other + "?page=" + id:         "page " + id,
		"/projects/" + other + "?section=" + id:      "section " + id,
		"/?section=" + id + "#later":                 "section " + id,
		"https://preston.example.com/?page=" + id:    "page " + id,
		"https://Preston.Example.com/?section=" + id: "section " + id,
		"/?page=not-an-id":                           " ",
		"/?section=":                                 " ",
		"/?file=" + id:                               " ",
		"/projects/" + id:                            " ",
		"https://example.com":                        " ",
		"mailto:someone@example.com":                 " ",
		// Another site, however it is written, is not the app.
		"https://evil.example/?page=" + id:                    " ",
		"//evil.example/?page=" + id:                          " ",
		"/\\evil.example/?section=" + id:                      " ",
		"/\t/evil.example/?section=" + id:                     " ",
		"http://preston.example.com.evil.example/?page=" + id: " ",
	} {
		entity, got := syncer.LinkTarget(href)
		if entity+" "+got != want {
			t.Errorf("LinkTarget(%q) = %q, want %q", href, entity+" "+got, want)
		}
	}
}

func TestRenamingKeepsLinksCurrent(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		project := w.project("House")
		main, plan, section := topPage(project), uuid.NewString(), uuid.NewString()
		href := "/projects/" + project + "?page=" + plan
		w.push("owner",
			op("page", main, hlcAt(now, "a"), newPage(project, nil, "")),
			op("page", plan, hlcAt(now, "a"), newPage(project, main, "Paint plan")),
			op("section", section, hlcAt(now, "a"), newSection(project, "The shop")),
		)
		// The page and the section link to the plan; one link is worded
		// on purpose.
		page := edit(t, 70, "See [Paint plan]("+href+") and [the colors]("+href+").")
		body := edit(t, 71, "From [Paint plan]("+href+").")
		w.push("owner",
			op("page_update", uuid.NewString(), hlcAt(now, "a"), pageRow(main, page)),
			op("section_update", uuid.NewString(), hlcAt(now, "a"), sectionRow(section, body)),
		)
		later := now.Add(time.Second)
		wantStatus(t, w.push("member", op("page", plan, hlcAt(later, "b"), map[string]any{"title": "Paint and colors"}))[0], "applied")

		if got := w.rowFields("page", main)["body"]; got != "See [Paint and colors]("+href+") and [the colors]("+href+")." {
			t.Errorf("the page reads %q", got)
		}
		if got := w.rowFields("section", section)["body"]; got != "From [Paint and colors]("+href+")." {
			t.Errorf("the section reads %q", got)
		}
		// A section renamed: its links follow too.
		todo := uuid.NewString()
		w.push("owner",
			op("page", todo, hlcAt(later, "a"), newPage(project, main, "To do")),
			op("page_update", uuid.NewString(), hlcAt(later, "a"), pageRow(todo, edit(t, 72, "Fix [The shop](/?section="+section+")."))),
		)
		wantStatus(t, w.push("owner", op("section", section, hlcAt(later.Add(time.Second), "a"), map[string]any{"title": "The paint shop"}))[0], "applied")
		if got := w.rowFields("page", todo)["body"]; got != "Fix [The paint shop](/?section="+section+")." {
			t.Errorf("after renaming the section the page reads %q", got)
		}
	})
}

func TestTheLinkListFollowsTheText(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		project := w.project("House")
		plan, section := uuid.NewString(), uuid.NewString()
		w.push("owner",
			op("section", plan, hlcAt(now, "a"), newSection(project, "Plan")),
			op("section", section, hlcAt(now, "a"), newSection(project, "Paint")),
		)
		first := edit(t, 74, "See [Plan](/?section="+plan+") and [it again](/?section="+plan+").")
		w.push("owner", op("section_update", uuid.NewString(), hlcAt(now, "a"), sectionRow(section, first)))
		if n := w.links(plan); n != 1 {
			t.Fatalf("%d links listed, want 1", n)
		}
		// A body written whole, without the link.
		later := now.Add(time.Second)
		wantStatus(t, w.push("owner", op("section", section, hlcAt(later, "a"), map[string]any{"body": "No links now."}))[0], "applied")
		if n := w.links(plan); n != 0 {
			t.Fatalf("%d links listed after the link went", n)
		}
		// A section made with a link in its body.
		other := uuid.NewString()
		fields := newSection(project, "Other")
		fields["body"] = "[Plan](/?section=" + plan + ")"
		w.push("owner", op("section", other, hlcAt(later, "a"), fields))
		if n := w.links(plan); n != 1 {
			t.Fatalf("%d links listed after a section was made with one, want 1", n)
		}
		// A section and a page of one ID are two targets: a link to the page
		// is not renamed with the section.
		wantStatus(t, w.push("owner", op("section", other, hlcAt(later.Add(time.Second), "a"), map[string]any{"body": "[Plan](/?page=" + plan + ")"}))[0], "applied")
		wantStatus(t, w.push("owner", op("section", plan, hlcAt(later.Add(time.Second), "a"), map[string]any{"title": "The plan"}))[0], "applied")
		if got := w.rowFields("section", other)["body"]; got != "[Plan](/?page="+plan+")" {
			t.Fatalf("a link to a page followed a section's name: %v", got)
		}
		// The list goes with the section.
		dd := w.st.DB()
		_, err := dd.ExecContext(context.Background(), rebind(dd, "DELETE FROM sections WHERE id = ?"), other)
		must(t, err)
		if n := w.links(plan); n != 0 {
			t.Fatalf("%d links listed after the section went", n)
		}
	})
}

// links counts the documents doc_links lists as linking to target.
func (w *world) links(target string) int {
	w.t.Helper()
	dd := w.st.DB()
	var n int
	must(w.t, dd.QueryRowContext(context.Background(), rebind(dd, "SELECT COUNT(*) FROM doc_links WHERE target_id = ?"), target).Scan(&n))
	return n
}

// Two sections that link to each other, both renamed and both typed in at
// once: on Postgres each rename wants the row the other holds, and none of
// them fails for it.
func TestRenamesAndTypingAtOnceAllLand(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p := w.project("Book")
		ids := []string{w.section(p, "Alpha").ID, w.section(p, "Beta").ID}
		link := func(title, id string) string { return fmt.Sprintf("See [%s](/projects/%s?section=%s).", title, p, id) }
		wantStatus(t, w.push("owner", op("section_update", uuid.NewString(), later(1), sectionRow(ids[0], edit(t, 11, link("Beta", ids[1])))))[0], "applied")
		wantStatus(t, w.push("owner", op("section_update", uuid.NewString(), later(1), sectionRow(ids[1], edit(t, 12, link("Alpha", ids[0])))))[0], "applied")
		for i := range 6 {
			var ops []syncer.Op
			for n, id := range ids {
				ops = append(ops,
					op("section", id, hlcAt(time.Now().Add(time.Second), "r"), map[string]any{"title": fmt.Sprintf("%s %d", []string{"Alpha", "Beta"}[n], i)}),
					op("section_update", uuid.NewString(), later(1), sectionRow(id, edit(t, uint64(1000+i), fmt.Sprintf("Typed %d.", i)))))
			}
			var wg sync.WaitGroup
			for _, o := range ops {
				wg.Go(func() {
					res, _, err := w.svc.Push(ctx, w.users["owner"], w.ws, []syncer.Op{o})
					if err != nil || res[0].Status != "applied" {
						t.Errorf("round %d, a %s: %v, %+v", i, o.Entity, err, res)
					}
				})
			}
			wg.Wait()
			if t.Failed() {
				return
			}
		}
	})
}

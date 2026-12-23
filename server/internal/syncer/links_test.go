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

func TestLinkTargets(t *testing.T) {
	syncer.SetAppAddress("https://preston.example.com")
	defer syncer.SetAppAddress("")
	id, other := "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c"
	for href, want := range map[string]string{
		"/?page=" + id:                            id,
		"/projects/" + other + "?page=" + id:      id,
		"/unfiled?page=" + id:                     id,
		"/?page=" + id + "#later":                 id,
		"https://preston.example.com/?page=" + id: id,
		"https://Preston.Example.com/?page=" + id: id,
		"/?page=not-an-id":                        "",
		"/?page=":                                 "",
		"/?file=" + id:                            "",
		"/projects/" + id:                         "",
		"https://example.com":                     "",
		"mailto:someone@example.com":              "",
		// Another site, however it is written, is not the app.
		"https://evil.example/?page=" + id:                    "",
		"//evil.example/?page=" + id:                          "",
		"/\\evil.example/?page=" + id:                         "",
		"/\t/evil.example/?page=" + id:                        "",
		"http://preston.example.com.evil.example/?page=" + id: "",
	} {
		got := syncer.LinkTarget(href)
		if got != want {
			t.Errorf("LinkTarget(%q) = %q, want %q", href, got, want)
		}
	}
}

func TestRenamingKeepsLinksCurrent(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		project := w.project("House")
		main, plan, note := topPage(project), uuid.NewString(), uuid.NewString()
		href := "/projects/" + project + "?page=" + plan
		w.push("owner",
			op("page", main, hlcAt(now, "a"), newPage(project, nil, "")),
			op("page", plan, hlcAt(now, "a"), newPage(project, main, "Paint plan")),
			op("page", note, hlcAt(now, "a"), newPage(project, nil, "The shop")),
		)
		// Two pages link to the plan; one link is worded on purpose.
		first := edit(t, 70, "See [Paint plan]("+href+") and [the colors]("+href+").")
		body := edit(t, 71, "From [Paint plan]("+href+").")
		w.push("owner",
			op("page_update", uuid.NewString(), hlcAt(now, "a"), pageRow(main, first)),
			op("page_update", uuid.NewString(), hlcAt(now, "a"), pageRow(note, body)),
		)
		later := now.Add(time.Second)
		wantStatus(t, w.push("member", op("page", plan, hlcAt(later, "b"), map[string]any{"title": "Paint and colors"}))[0], "applied")

		if got := w.rowFields("page", main)["body"]; got != "See [Paint and colors]("+href+") and [the colors]("+href+")." {
			t.Errorf("the page reads %q", got)
		}
		if got := w.rowFields("page", note)["body"]; got != "From [Paint and colors]("+href+")." {
			t.Errorf("the shop reads %q", got)
		}
		// The shop renamed: its links follow too.
		todo := uuid.NewString()
		w.push("owner",
			op("page", todo, hlcAt(later, "a"), newPage(project, main, "To do")),
			op("page_update", uuid.NewString(), hlcAt(later, "a"), pageRow(todo, edit(t, 72, "Fix [The shop](/?page="+note+")."))),
		)
		wantStatus(t, w.push("owner", op("page", note, hlcAt(later.Add(time.Second), "a"), map[string]any{"title": "The paint shop"}))[0], "applied")
		if got := w.rowFields("page", todo)["body"]; got != "Fix [The paint shop](/?page="+note+")." {
			t.Errorf("after renaming the shop the page reads %q", got)
		}
	})
}

func TestTheLinkListFollowsTheText(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		project := w.project("House")
		plan, note := uuid.NewString(), uuid.NewString()
		w.push("owner",
			op("page", plan, hlcAt(now, "a"), newPage(project, nil, "Plan")),
			op("page", note, hlcAt(now, "a"), newPage(project, nil, "Paint")),
		)
		first := edit(t, 74, "See [Plan](/?page="+plan+") and [it again](/?page="+plan+").")
		w.push("owner", op("page_update", uuid.NewString(), hlcAt(now, "a"), pageRow(note, first)))
		if n := w.links(plan); n != 1 {
			t.Fatalf("%d links listed, want 1", n)
		}
		// A body written whole, without the link.
		later := now.Add(time.Second)
		wantStatus(t, w.push("owner", op("page", note, hlcAt(later, "a"), map[string]any{"body": "No links now."}))[0], "applied")
		if n := w.links(plan); n != 0 {
			t.Fatalf("%d links listed after the link went", n)
		}
		// A page made with a link in its body.
		other := uuid.NewString()
		fields := newPage(project, nil, "Other")
		fields["body"] = "[Plan](/?page=" + plan + ")"
		w.push("owner", op("page", other, hlcAt(later, "a"), fields))
		if n := w.links(plan); n != 1 {
			t.Fatalf("%d links listed after a page was made with one, want 1", n)
		}
		// The list goes with the page.
		dd := w.st.DB()
		_, err := dd.ExecContext(context.Background(), rebind(dd, "DELETE FROM pages WHERE id = ?"), other)
		must(t, err)
		if n := w.links(plan); n != 0 {
			t.Fatalf("%d links listed after the page went", n)
		}
	})
}

// links counts the pages page_links lists as linking to target.
func (w *world) links(target string) int {
	w.t.Helper()
	dd := w.st.DB()
	var n int
	must(w.t, dd.QueryRowContext(context.Background(), rebind(dd, "SELECT COUNT(*) FROM page_links WHERE target_id = ?"), target).Scan(&n))
	return n
}

// Two pages that link to each other, both renamed and both typed in at
// once: on Postgres each rename wants the row the other holds, and none of
// them fails for it.
func TestRenamesAndTypingAtOnceAllLand(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p := w.project("House")
		ids := []string{w.page(p, "Alpha").ID, w.page(p, "Beta").ID}
		link := func(title, id string) string { return fmt.Sprintf("See [%s](/projects/%s?page=%s).", title, p, id) }
		wantStatus(t, w.push("owner", op("page_update", uuid.NewString(), later(1), pageRow(ids[0], edit(t, 11, link("Beta", ids[1])))))[0], "applied")
		wantStatus(t, w.push("owner", op("page_update", uuid.NewString(), later(1), pageRow(ids[1], edit(t, 12, link("Alpha", ids[0])))))[0], "applied")
		for i := range 6 {
			var ops []syncer.Op
			for n, id := range ids {
				ops = append(ops,
					op("page", id, hlcAt(time.Now().Add(time.Second), "r"), map[string]any{"title": fmt.Sprintf("%s %d", []string{"Alpha", "Beta"}[n], i)}),
					op("page_update", uuid.NewString(), later(1), pageRow(id, edit(t, uint64(1000+i), fmt.Sprintf("Typed %d.", i)))))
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

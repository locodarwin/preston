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
		"/?note=" + id:                            id,
		"/subnotebooks/" + other + "?note=" + id:  id,
		"/unfiled?note=" + id:                     id,
		"/?note=" + id + "#later":                 id,
		"https://preston.example.com/?note=" + id: id,
		"https://Preston.Example.com/?note=" + id: id,
		"/?note=not-an-id":                        "",
		"/?note=":                                 "",
		"/?file=" + id:                            "",
		"/subnotebooks/" + id:                     "",
		"https://example.com":                     "",
		"mailto:someone@example.com":              "",
		// Another site, however it is written, is not the app.
		"https://evil.example/?note=" + id:                    "",
		"//evil.example/?note=" + id:                          "",
		"/\\evil.example/?note=" + id:                         "",
		"/\t/evil.example/?note=" + id:                        "",
		"http://preston.example.com.evil.example/?note=" + id: "",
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
		subnotebook := w.subnotebook("House")
		main, plan, note := topNote(subnotebook), uuid.NewString(), uuid.NewString()
		href := "/subnotebooks/" + subnotebook + "?note=" + plan
		w.push("owner",
			op("note", main, hlcAt(now, "a"), newNote(subnotebook, nil, "")),
			op("note", plan, hlcAt(now, "a"), newNote(subnotebook, main, "Paint plan")),
			op("note", note, hlcAt(now, "a"), newNote(subnotebook, nil, "The shop")),
		)
		// Two notes link to the plan; one link is worded on purpose.
		first := edit(t, 70, "See [Paint plan]("+href+") and [the colors]("+href+").")
		body := edit(t, 71, "From [Paint plan]("+href+").")
		w.push("owner",
			op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(main, first)),
			op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(note, body)),
		)
		later := now.Add(time.Second)
		wantStatus(t, w.push("member", op("note", plan, hlcAt(later, "b"), map[string]any{"title": "Paint and colors"}))[0], "applied")

		if got := w.rowFields("note", main)["body"]; got != "See [Paint and colors]("+href+") and [the colors]("+href+")." {
			t.Errorf("the note reads %q", got)
		}
		if got := w.rowFields("note", note)["body"]; got != "From [Paint and colors]("+href+")." {
			t.Errorf("the shop reads %q", got)
		}
		// The shop renamed: its links follow too.
		todo := uuid.NewString()
		w.push("owner",
			op("note", todo, hlcAt(later, "a"), newNote(subnotebook, main, "To do")),
			op("note_update", uuid.NewString(), hlcAt(later, "a"), noteRow(todo, edit(t, 72, "Fix [The shop](/?note="+note+")."))),
		)
		wantStatus(t, w.push("owner", op("note", note, hlcAt(later.Add(time.Second), "a"), map[string]any{"title": "The paint shop"}))[0], "applied")
		if got := w.rowFields("note", todo)["body"]; got != "Fix [The paint shop](/?note="+note+")." {
			t.Errorf("after renaming the shop the note reads %q", got)
		}
	})
}

func TestTheLinkListFollowsTheText(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		subnotebook := w.subnotebook("House")
		plan, note := uuid.NewString(), uuid.NewString()
		w.push("owner",
			op("note", plan, hlcAt(now, "a"), newNote(subnotebook, nil, "Plan")),
			op("note", note, hlcAt(now, "a"), newNote(subnotebook, nil, "Paint")),
		)
		first := edit(t, 74, "See [Plan](/?note="+plan+") and [it again](/?note="+plan+").")
		w.push("owner", op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(note, first)))
		if n := w.links(plan); n != 1 {
			t.Fatalf("%d links listed, want 1", n)
		}
		// A body written whole, without the link.
		later := now.Add(time.Second)
		wantStatus(t, w.push("owner", op("note", note, hlcAt(later, "a"), map[string]any{"body": "No links now."}))[0], "applied")
		if n := w.links(plan); n != 0 {
			t.Fatalf("%d links listed after the link went", n)
		}
		// A note made with a link in its body.
		other := uuid.NewString()
		fields := newNote(subnotebook, nil, "Other")
		fields["body"] = "[Plan](/?note=" + plan + ")"
		w.push("owner", op("note", other, hlcAt(later, "a"), fields))
		if n := w.links(plan); n != 1 {
			t.Fatalf("%d links listed after a note was made with one, want 1", n)
		}
		// The list goes with the note.
		dd := w.st.DB()
		_, err := dd.ExecContext(context.Background(), rebind(dd, "DELETE FROM notes WHERE id = ?"), other)
		must(t, err)
		if n := w.links(plan); n != 0 {
			t.Fatalf("%d links listed after the note went", n)
		}
	})
}

// links counts the notes note_links lists as linking to target.
func (w *world) links(target string) int {
	w.t.Helper()
	dd := w.st.DB()
	var n int
	must(w.t, dd.QueryRowContext(context.Background(), rebind(dd, "SELECT COUNT(*) FROM note_links WHERE target_id = ?"), target).Scan(&n))
	return n
}

// Two notes that link to each other, both renamed and both typed in at
// once: on Postgres each rename wants the row the other holds, and none of
// them fails for it.
func TestRenamesAndTypingAtOnceAllLand(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p := w.subnotebook("House")
		ids := []string{w.note(p, "Alpha").ID, w.note(p, "Beta").ID}
		link := func(title, id string) string { return fmt.Sprintf("See [%s](/subnotebooks/%s?note=%s).", title, p, id) }
		wantStatus(t, w.push("owner", op("note_update", uuid.NewString(), later(1), noteRow(ids[0], edit(t, 11, link("Beta", ids[1])))))[0], "applied")
		wantStatus(t, w.push("owner", op("note_update", uuid.NewString(), later(1), noteRow(ids[1], edit(t, 12, link("Alpha", ids[0])))))[0], "applied")
		for i := range 6 {
			var ops []syncer.Op
			for n, id := range ids {
				ops = append(ops,
					op("note", id, hlcAt(time.Now().Add(time.Second), "r"), map[string]any{"title": fmt.Sprintf("%s %d", []string{"Alpha", "Beta"}[n], i)}),
					op("note_update", uuid.NewString(), later(1), noteRow(id, edit(t, uint64(1000+i), fmt.Sprintf("Typed %d.", i)))))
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

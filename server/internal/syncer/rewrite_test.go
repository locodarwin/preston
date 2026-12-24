package syncer_test

import (
	"bytes"
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// olderRenderer leaves out what the server's renderer once did, the folds in list items, and
// writes a code for a letter that it no longer does.
func olderRenderer(doc *ydoc.Node) string {
	var without func(n *ydoc.Node, inItem bool)
	without = func(n *ydoc.Node, inItem bool) {
		inItem = inItem || n.Type == "listItem"
		n.Content = slices.DeleteFunc(n.Content, func(c *ydoc.Node) bool { return inItem && c.Type == "fold" })
		for _, c := range n.Content {
			without(c, inItem)
		}
	}
	doc = doc.Clone()
	without(doc, false)
	return strings.ReplaceAll(ydoc.Markdown(doc), "”", "&#8221;")
}

// table is all that a query answers, a line for each row.
func (w *world) table(query string, args ...any) string {
	w.t.Helper()
	dd := w.st.DB()
	rows, err := dd.QueryContext(context.Background(), rebind(dd, query), args...)
	must(w.t, err)
	defer func() { _ = rows.Close() }()
	cols, err := rows.Columns()
	must(w.t, err)
	var out bytes.Buffer
	for rows.Next() {
		vals := make([]any, len(cols))
		for i := range vals {
			vals[i] = new(any)
		}
		must(w.t, rows.Scan(vals...))
		for i := range vals {
			v := *vals[i].(*any)
			if b, ok := v.([]byte); ok {
				v = string(b)
			}
			_, _ = fmt.Fprintf(&out, "%v | ", v)
		}
		out.WriteString("\n")
	}
	must(w.t, rows.Err())
	return out.String()
}

func TestBodiesAreWrittenAgain(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		back := syncer.SetRenderer(olderRenderer)
		defer func() { back() }()
		w := newWriting(t, d, time.Now().Add(-100*time.Hour))
		plan := uuid.NewString()
		subnotebook := w.rowFields("note", w.id)["subnotebook_id"]
		w.all("owner", op("note", plan, hlcAt(w.now, "a"), newNote(subnotebook, nil, "Plan")))
		// The same text three times in the history, another between, and a lock.
		text := "He said it”\n\n- Harbor\n\n  <details>\n  <summary>Nets</summary>\n\n  See [Plan](/?note=" + plan + ").\n\n  </details>"
		other := "Something else, as long as the text it takes the place of, so that nothing is cut."
		w.types(0, "owner", text)
		w.types(time.Hour, "owner", other)
		w.types(time.Hour, "member", text)
		w.types(time.Hour, "owner", other)
		w.types(time.Hour, "owner", text)
		clockAt := w.now
		w.all("owner", op("note", w.id, hlcAt(w.now, "a"), map[string]any{"locked_by": w.users["owner"]}))
		// One that needs nothing, one in the trash that does, and one that lacks only its links.
		same, thrown, listed := uuid.NewString(), uuid.NewString(), uuid.NewString()
		for _, id := range []string{same, thrown, listed} {
			w.all("owner", op("note", id, hlcAt(w.now, "a"), newNote(subnotebook, nil, "Two")))
		}
		w.all("owner", op("note_update", uuid.NewString(), hlcAt(w.now, "a"), noteRow(same, edit(t, 21, "Plain words."))),
			op("note_update", uuid.NewString(), hlcAt(w.now, "a"), noteRow(thrown, edit(t, 22, "Gone”"))),
			op("note_update", uuid.NewString(), hlcAt(w.now, "a"), noteRow(listed, edit(t, 23, "[Plan](/?note="+plan+")"))),
			op("note", thrown, hlcAt(w.now, "a"), map[string]any{"deleted_at": w.now}))
		dd := w.st.DB()
		_, err := dd.Exec("DELETE FROM note_links")
		must(t, err)

		body := func(id string) string {
			return strings.TrimSuffix(w.table("SELECT body FROM notes WHERE id = ?", id), " | \n")
		}
		was := body(w.id)
		if strings.Contains(was, "Nets") || !strings.Contains(was, "&#8221;") {
			t.Fatalf("the older renderer wrote %q", was)
		}
		documents := func() string { return w.table("SELECT * FROM note_updates ORDER BY id") }
		times := func() string {
			return w.table("SELECT id, title, created_at, updated_at, changed_by, deleted_at, locked_by FROM notes ORDER BY id") +
				w.table("SELECT id, note_id, actor_id, event, created_at, updated_at FROM note_versions ORDER BY id")
		}
		clock := func() string {
			r, ok := w.snapshotOf("owner", "note", w.id)
			if !ok {
				t.Fatal("no such note")
			}
			return r.Clocks["body"]
		}
		docs, before, seq, at := documents(), times(), w.seq(), clock()
		// An edit of the whole body on a device that has not sent it, made just after.
		waiting := hlcAt(clockAt.Add(time.Millisecond), "b")

		back()
		w.now = w.now.Add(50 * time.Hour)
		n, err := w.svc.RewriteBodies(ctx)
		must(t, err)
		if n != (syncer.Rewritten{Bodies: 2}) {
			t.Errorf("wrote %+v, want two", n)
		}
		is := body(w.id)
		if !strings.Contains(is, "Nets") || !strings.Contains(is, "said it”") {
			t.Errorf("the body is %q", is)
		}
		if got := body(thrown); got != "Gone”" {
			t.Errorf("the one in the trash is %q", got)
		}
		if documents() != docs {
			t.Error("a live document changed")
		}
		if got := times(); got != before {
			t.Errorf("times, versions or names changed:\n%s\nwas\n%s", got, before)
		}
		versions := w.table("SELECT body FROM note_versions WHERE note_id = ? AND event = ''", w.id)
		if strings.Count(versions, is) != 3 || strings.Contains(versions, was) || strings.Count(versions, other) != 2 {
			t.Errorf("the history holds:\n%s", versions)
		}
		if got := w.links(plan); got != 2 {
			t.Errorf("%d notes are listed as linking to Plan, want 2", got)
		}
		if got := clock(); got <= at || got >= waiting {
			t.Errorf("the body's clock is %s, was %s, and an edit made then has %s", got, at, waiting)
		}
		told := 0
		for _, c := range w.changes("owner", seq) {
			told++
			if len(c.Fields) != 1 || c.Fields["body"] == nil {
				t.Errorf("devices are told %+v", c)
			}
		}
		if told != 2 {
			t.Errorf("devices are told of %d changes, want 2", told)
		}

		// Only once for each renderer, and again after a backup from before is put back.
		seq = w.seq()
		back = syncer.SetRenderer(olderRenderer)
		if n, err := w.svc.RewriteBodies(ctx); err != nil || n.Bodies != 0 || w.seq() != seq {
			t.Errorf("the second time it wrote %+v, %v", n, err)
		}
		back()
		_, err = dd.Exec(rebind(dd, "UPDATE notes SET body = 'old' WHERE id = ?"), same)
		must(t, err)
		must(t, w.st.SetInstanceSetting(ctx, syncer.RendererSetting, ""))
		if n, err := w.svc.RewriteBodies(ctx); err != nil || n.Bodies != 1 || body(same) != "Plain words." {
			t.Errorf("after a backup it wrote %+v, %v, and the body is %q", n, err, body(same))
		}

		// The edit that waited wins.
		w.all("owner", op("note", w.id, hlcAt(w.now, "a"), map[string]any{"locked_by": nil}))
		w.all("owner", op("note", w.id, waiting, map[string]any{"body": "Written on the train."}))
		if got := body(w.id); got != "Written on the train." {
			t.Errorf("after the edit that waited the body is %q", got)
		}
	})
}

// A text that can't be read or that the renderer fails on stays as it is, and holds up
// neither the others nor the next start. Stopped halfway, the rest is done the next time.
func TestWritingBodiesAgainGoesOn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		subnotebook := w.subnotebook("House")
		back := syncer.SetRenderer(olderRenderer)
		defer back()
		var ids []string
		for i := range 6 {
			ids = append(ids, fmt.Sprintf("00000000-0000-4000-8000-00000000000%d", i))
			w.all("owner", op("note", ids[i], hlcAt(now, "a"), newNote(subnotebook, nil, "N")),
				op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(ids[i], edit(t, uint64(30+i), fmt.Sprintf("Text %d”", i)))))
		}
		dd := w.st.DB()
		for i, data := range []string{"not base64!", encode([]byte{9, 9, 9, 9, 200})} {
			_, err := dd.Exec(rebind(dd, "UPDATE note_updates SET data = ? WHERE note_id = ?"), data, ids[i])
			must(t, err)
		}
		body := func(i int) string { return w.table("SELECT body FROM notes WHERE id = ?", ids[i]) }

		// Stopped at the fourth note.
		ctx, stop := context.WithCancel(context.Background())
		defer stop()
		syncer.SetRenderer(func(doc *ydoc.Node) string {
			md := ydoc.Markdown(doc)
			if strings.Contains(md, "Text 3") {
				stop()
			}
			return md
		})
		if n, err := w.svc.RewriteBodies(ctx); err == nil || n.Bodies != 1 {
			t.Errorf("stopped, it says %+v, %v", n, err)
		}
		if !strings.Contains(body(2), "Text 2”") || !strings.Contains(body(4), "Text 4&#8221;") {
			t.Errorf("stopped halfway, the notes are %s and %s", body(2), body(4))
		}
		syncer.SetRenderer(func(doc *ydoc.Node) string {
			md := ydoc.Markdown(doc)
			if strings.Contains(md, "Text 4") {
				panic("no such block")
			}
			return md
		})
		n, err := w.svc.RewriteBodies(context.Background())
		must(t, err)
		if n != (syncer.Rewritten{Bodies: 2, Failed: 3}) {
			t.Errorf("%+v, want two written and three left", n)
		}
		for i, want := range []string{"Text 0&#8221;", "Text 1&#8221;", "Text 2”", "Text 3”", "Text 4&#8221;", "Text 5”"} {
			if got := body(i); !strings.Contains(got, want) {
				t.Errorf("note %d is %s, want %s", i, got, want)
			}
		}
		if n, err := w.svc.RewriteBodies(context.Background()); err != nil || n != (syncer.Rewritten{}) {
			t.Errorf("the next start does it again: %+v %v", n, err)
		}
	})
}

// When it is the database that fails, and not the text, it is done the next time.
func TestWritingBodiesAgainIsTriedAgain(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		now, id := time.Now(), uuid.NewString()
		back := syncer.SetRenderer(olderRenderer)
		defer back()
		w.all("owner", op("note", id, hlcAt(now, "a"), newNote(w.subnotebook("House"), nil, "N")),
			op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(id, edit(t, 30, "Text”"))))
		back()
		dd := w.st.DB()
		_, err := dd.Exec("ALTER TABLE note_links RENAME TO links_away")
		must(t, err)
		if n, err := w.svc.RewriteBodies(ctx); err == nil || n.Bodies != 0 || n.Failed == 0 {
			t.Errorf("without a table it says %+v, %v", n, err)
		}
		_, err = dd.Exec("ALTER TABLE links_away RENAME TO note_links")
		must(t, err)
		if n, err := w.svc.RewriteBodies(ctx); err != nil || n != (syncer.Rewritten{Bodies: 1}) {
			t.Errorf("the next time: %+v, %v", n, err)
		}
		if got := w.table("SELECT body FROM notes WHERE id = ?", id); !strings.Contains(got, "Text”") {
			t.Errorf("the note is %s", got)
		}
	})
}

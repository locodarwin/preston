package syncer_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// A note emptied again goes without a trace, and only if the server finds nothing in
// it either: what someone else, or another device, put there keeps it.
func TestABlankNoteGoesAndOneWithAnythingStays(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		start := time.Now().Add(-10 * time.Second)
		sec := 0
		tick := func(node string) string {
			sec++
			return hlcAt(start.Add(time.Duration(sec)*time.Millisecond), node)
		}
		home := w.subnotebook("Home")
		inTrash := func(id string) bool {
			t.Helper()
			trash, err := w.svc.Trash(context.Background(), w.users["owner"], w.ws)
			must(t, err)
			for _, r := range trash {
				if r.ID == id {
					return true
				}
			}
			return false
		}
		discard := func(id string) syncer.Op {
			o := op("note", id, tick("a"), map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)})
			o.IfBlank = true
			return o
		}
		made := func(title string) string {
			id := uuid.NewString()
			// As a device makes one: it names no other names.
			fields := merge(newNote(home, nil, title), map[string]any{"created_by": w.users["owner"]})
			delete(fields, "aliases")
			w.all("owner", op("note", id, tick("a"), fields))
			return id
		}
		says := func(id, md string, base ...[]byte) []byte {
			u := edit(t, uint64(100+sec), md, base...)
			w.all("owner", op("note_update", uuid.NewString(), tick("a"), noteRow(id, u)))
			return u
		}

		for what, md := range map[string]string{"nothing": "", "an empty list": "- ", "an empty heading": "# "} {
			id := made("")
			first := says(id, "Tide times")
			// Taken out again, whatever is left of its shape.
			rest, err := ydoc.Replace([][]byte{first}, ydoc.Parse(md), uint64(5000+sec))
			must(t, err)
			w.all("owner", op("note_update", uuid.NewString(), tick("a"), noteRow(id, rest)))
			w.all("owner", discard(id))
			if w.rowsHave(id) {
				t.Errorf("emptied to %s: the note is still there", what)
			}
			if inTrash(id) || w.count("note_versions", "note_id = ?", id) != 0 {
				t.Errorf("emptied to %s: it left something in the trash or its history", what)
			}
			// Words that come after all, from a device that had not heard, bring it back.
			w.all("owner", op("note_update", uuid.NewString(), hlcAt(start, "b"), noteRow(id, edit(t, uint64(9000+sec), "- "))))
			if w.rowsHave(id) || inTrash(id) {
				t.Errorf("emptied to %s: a row with nothing in it brought it back", what)
			}
			before := w.seq()
			w.all("owner", op("note_update", uuid.NewString(), hlcAt(start, "b"), typed(t, id, uint64(19000+sec), "Late words.")))
			if !w.rowsHave(id) || inTrash(id) {
				t.Errorf("emptied to %s: late words did not bring it back", what)
			}
			if got := w.pulled("owner", before); !strings.Contains(got, "deleted_at") {
				t.Errorf("emptied to %s: no device hears that it is back: %s", what, got)
			}
			// A name given to it does the same, and one deleted with words in it stays deleted.
			named := made("")
			w.all("owner", discard(named))
			w.all("owner", op("note", named, tick("b"), map[string]any{"title": "Tides"}))
			if !w.rowsHave(named) {
				t.Errorf("emptied to %s: a late title did not bring it back", what)
			}
			w.all("owner", op("note", named, tick("a"), map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}))
			w.all("owner", op("note_update", uuid.NewString(), tick("b"), typed(t, named, uint64(29000+sec), "More.")))
			if w.rowsHave(named) || !inTrash(named) {
				t.Errorf("a note deleted with something in it came back by itself")
			}
		}

		note := func(fill func(id string)) string {
			id := made("")
			fill(id)
			return id
		}
		for what, id := range map[string]string{
			"a title":         made("Tides"),
			"words":           note(func(id string) { says(id, "x") }),
			"an image":        note(func(id string) { says(id, "![boat](https://example.com/a.png)") }),
			"a line":          note(func(id string) { says(id, "---") }),
			"another name":    note(func(id string) { w.all("owner", op("note", id, tick("b"), map[string]any{"aliases": []any{"Ebb"}})) }),
			"a note under it": note(func(id string) { w.all("owner", op("note", uuid.NewString(), tick("b"), newNote(home, id, "Under"))) }),
			"a field": note(func(id string) {
				w.all("owner", op("note_field", syncer.NoteFieldID(id, "home"), tick("b"), fieldOn(id, "home", "Home", "short_text", "")))
			}),
			"a comment": note(func(id string) {
				w.all("owner", threadOn(w.users["owner"], id, uuid.NewString(), uuid.NewString(), "Hm", tick("b"))...)
			}),
			"a lock": note(func(id string) {
				w.all("owner", op("note", id, tick("b"), map[string]any{"locked_by": w.users["owner"]}))
			}),
			"another's own words": note(func(id string) {
				w.all("member", op("note_update", uuid.NewString(), tick("m"), typed(t, id, 77, "From Bo.")))
			}),
		} {
			before := w.seq()
			res := w.push("owner", discard(id))[0]
			if !w.rowsHave(id) || inTrash(id) {
				t.Errorf("with %s, the note was thrown away (%s %s)", what, res.Status, res.Message)
			}
			// The device that deleted it hears that it is still there.
			if res.Status == "applied" {
				if got := w.pulled("owner", before); got == "[]" || got == "null" {
					t.Errorf("with %s, nothing tells the device it stayed", what)
				}
				if at := w.rowFields("note", id)["deleted_at"]; at != nil {
					t.Errorf("with %s, deleted_at is %v", what, at)
				}
			}
			// Deleted by hand it goes to the trash as ever.
			w.all("owner", op("note", id, tick("a"), map[string]any{"locked_by": nil}))
			w.all("owner", op("note", id, tick("a"), map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}))
			if !inTrash(id) {
				t.Errorf("with %s, a deleted note is not in the trash", what)
			}
		}

		// A tag is about nothing in a note that has nothing in it: the note goes, and
		// has its tag still if words come after all.
		only := note(func(id string) { w.all("owner", op("note", id, tick("b"), tagged("tides"))) })
		w.all("owner", discard(only))
		if w.rowsHave(only) || inTrash(only) || w.count("note_versions", "note_id = ?", only) != 0 {
			t.Error("with only a tag, the note left something")
		}
		w.all("owner", op("note_update", uuid.NewString(), hlcAt(start, "b"), typed(t, only, 41, "Late words.")))
		if !w.rowsHave(only) || w.tagsOn(only) != `["tides"]` {
			t.Errorf("late words brought it back with %s", w.tagsOn(only))
		}

		// One whose words were taken out before it was deleted by hand has a history
		// to go back to.
		id := made("")
		first := says(id, "Written, then lost")
		rest, err := ydoc.Replace([][]byte{first}, ydoc.Parse(""), 31)
		must(t, err)
		w.all("owner", op("note_update", uuid.NewString(), tick("a"), noteRow(id, rest)))
		w.all("owner", op("note", id, tick("a"), map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}))
		if !inTrash(id) {
			t.Error("a note with only a history is not in the trash")
		}
	})
}

// rowsHave is whether the owner's devices have a note, and not as a deleted one.
func (w *world) rowsHave(id string) bool {
	w.t.Helper()
	r, ok := w.sees("owner")[id]
	return ok && r["deleted_at"] == nil
}

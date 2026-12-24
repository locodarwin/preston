package syncer_test

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// aheadWorld is a notebook on a server whose clock went ahead and was put right.
type aheadWorld struct {
	*world
	real time.Time
	off  time.Duration
	note string
}

func newAhead(t *testing.T, d *db.DB, off time.Duration) *aheadWorld {
	t.Helper()
	w := &aheadWorld{world: newWorld(t, d), real: time.Now().Truncate(time.Millisecond), off: off, note: uuid.NewString()}
	w.svc.SetNow(func() time.Time { return w.real.Add(w.off).UTC() })
	w.all("owner", op("note", w.note, w.at(0, "a"), newNote(w.subnotebook("Garden"), nil, "Shed")))
	return w
}

// at is the clock of an edit some seconds after it all began, by the server's time.
func (w *aheadWorld) at(second int, node string) string {
	return hlcAt(w.real.Add(w.off).Add(time.Duration(second)*time.Second), node)
}

// set sends an edit of the note, which is taken, and gives the clock it got if another.
func (w *aheadWorld) set(hlc string, fields map[string]any) string {
	w.t.Helper()
	res := w.push("owner", op("note", w.note, hlc, fields))[0]
	wantStatus(w.t, res, "applied")
	return res.HLC
}

func (w *aheadWorld) is(field string, want any) {
	w.t.Helper()
	if got := w.sees("owner")[w.note][field]; got != want {
		w.t.Fatalf("%s = %v, want %v", field, got, want)
	}
}

func (w *aheadWorld) clock(field string) string {
	w.t.Helper()
	snap, err := w.svc.Bootstrap(context.Background(), w.users["owner"], w.ws)
	must(w.t, err)
	return snap.Rows[slices.IndexFunc(snap.Rows, func(r syncer.Row) bool { return r.ID == w.note })].Clocks[field]
}

// What is written after the server's clock was put right stays, though what it replaces
// has a clock from the future, and every device takes it.
func TestAfterTheServersClockWasAhead(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, off := range []time.Duration{50 * time.Second, 10 * time.Minute, 24 * time.Hour, 400 * 24 * time.Hour} {
			w := newAhead(t, d, off)
			w.set(w.at(1, "a"), map[string]any{"title": "While it was ahead"})
			held := w.clock("title")
			w.off = 0

			seq := w.seq()
			as := w.set(w.at(10, "a"), map[string]any{"title": "Harbor plans"})
			w.is("title", "Harbor plans")
			if got := w.clock("title"); got <= held || got != as {
				t.Errorf("%v: the title's clock is %s, and the device heard %q: want one after %s", off, got, as, held)
			}
			if w.pulled("owner", seq) == "[]" {
				t.Errorf("%v: no device hears of it", off)
			}
			// The newest is known by when it was written, not by when it comes.
			w.set(w.at(30, "b"), map[string]any{"title": "Newest"})
			w.set(w.at(20, "phone"), map[string]any{"title": "Written before that, sent after"})
			w.is("title", "Newest")

			// Also once that time has really come.
			w.real = w.real.Add(off + time.Hour)
			w.set(hlcAt(w.real.Add(-off/10-time.Hour), "phone"), map[string]any{"title": "Later"})
			w.is("title", "Later")
			if as := w.set(w.at(0, "a"), map[string]any{"title": "And after"}); as != "" {
				t.Errorf("%v: the clock is still another: %s", off, as)
			}
			w.is("title", "And after")
		}
	})
}

// The clock may be wrong once more, by less, before it is right: what is written in that
// time says so too, and does not keep out what is written once it is right.
func TestAfterTheServersClockWasAheadTwice(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, off := range []time.Duration{50 * time.Second, 10 * time.Minute, 23 * time.Hour} {
			w := newAhead(t, d, 24*time.Hour)
			w.set(w.at(1, "a"), map[string]any{"title": "While it was a day ahead"})
			w.off = off
			w.set(w.at(2, "a"), map[string]any{"title": "While it was still ahead"})
			w.is("title", "While it was still ahead")
			w.off = 0
			w.set(w.at(10, "a"), map[string]any{"title": "Harbor plans"})
			w.is("title", "Harbor plans")
			w.set(w.at(5, "phone"), map[string]any{"title": "Written before that, sent after"})
			w.is("title", "Harbor plans")
			w.set(w.at(11, "phone"), map[string]any{"title": "Newest"})
			w.is("title", "Newest")
		}
	})
}

// The same for all else that an edit changes.
func TestAllThatIsWrittenAfterTheServersClockWasAhead(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newAhead(t, d, time.Hour)
		over := uuid.NewString()
		first := w.sees("owner")[w.note]["subnotebook_id"]
		w.all("owner", op("note", over, w.at(0, "a"), newNote(first, nil, "Over it")))
		w.set(w.at(1, "a"), map[string]any{"aliases": []any{"A", "B"}, "parent_id": over, "deleted_at": w.real})
		w.set(w.at(2, "a"), map[string]any{"deleted_at": nil})
		second := w.subnotebook("Woods")
		w.off = 0

		// Several fields at once, some of them new to it.
		as := w.set(w.at(9, "a"), map[string]any{"title": "Both", "deleted_at": w.real})
		if as == "" || w.clock("title") != as || w.clock("deleted_at") != as {
			t.Errorf("clocks %s and %s, and the device heard %q", w.clock("title"), w.clock("deleted_at"), as)
		}
		w.set(w.at(8, "phone"), map[string]any{"title": "Older"})
		w.is("title", "Both")
		w.set(w.at(10, "a"), map[string]any{"deleted_at": nil})
		w.is("deleted_at", nil)

		w.set(w.at(11, "a"), map[string]any{"parent_id": nil, "subnotebook_id": second})
		w.is("parent_id", nil)
		w.is("subnotebook_id", second)

		one := op("note", w.note, w.at(12, "a"), map[string]any{"aliases": []any{"B", "one"}})
		one.Was = fields(map[string]any{"aliases": []any{"A", "B"}})
		two := op("note", w.note, w.at(11, "phone"), map[string]any{"aliases": []any{"A", "B", "two"}})
		two.Was = one.Was
		w.all("owner", one, two)
		if got := string(mustJSON(t, w.sees("owner")[w.note]["aliases"])); got != `["B","one","two"]` {
			t.Errorf("aliases = %s", got)
		}

		// A script's write is the newest too, and a device's edit from before it is not.
		w.set(w.at(13, "a"), map[string]any{"title": "By hand"})
		w.real = w.real.Add(20 * time.Second)
		w.mustWrite("owner", syncer.Write{Entity: "note", ID: w.note, Mode: syncer.Update, Fields: fields(map[string]any{"title": "By a script"})})
		w.is("title", "By a script")
		w.set(w.at(-5, "phone"), map[string]any{"title": "From before it"})
		w.is("title", "By a script")
		w.set(w.at(5, "a"), map[string]any{"title": "By hand again"})
		w.is("title", "By hand again")
	})
}

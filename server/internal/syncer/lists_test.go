package syncer_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

type list = []any

func tf(id, name string, more ...string) map[string]any {
	out := map[string]any{"id": id, "name": name, "kind": "short_text"}
	if more != nil {
		out["kind"] = "choice"
		choices := list{}
		for _, c := range more {
			choices = append(choices, c)
		}
		out["choices"] = choices
	}
	return out
}

// Two people change one list while apart: what each did to it is done, whoever's reaches
// the server first and whatever their clocks say.
func TestAListChangedByTwo(t *testing.T) {
	for _, c := range []struct {
		name               string
		entity, field      string
		was, one, two      list
		oneFirst, twoFirst list
	}{
		{"each adds a name", "note", "aliases", list{"A"}, list{"A", "one"}, list{"A", "two"}, list{"A", "one", "two"}, list{"A", "two", "one"}},
		{"both add the same", "note", "aliases", list{}, list{"same"}, list{"same"}, list{"same"}, list{"same"}},
		{"a removed one stays removed", "note", "aliases", list{"A", "B"}, list{"B"}, list{"A", "B", "two"}, list{"B", "two"}, list{"B", "two"}},
		{"both remove", "note", "aliases", list{"A", "B"}, list{"B"}, list{"A"}, list{}, list{}},
		{"one puts them in order", "note", "aliases", list{"A", "B"}, list{"B", "A"}, list{"A", "B", "two"}, list{"B", "A", "two"}, list{"B", "A", "two"}},
		{"each adds a tag", "note", "tags", list{"plan"}, list{"plan", "house"}, list{"plan", "2027"}, list{"plan", "house", "2027"}, list{"plan", "2027", "house"}},
		{"both add one tag, with other capitals", "note", "tags", list{}, list{"House", "a"}, list{"house"}, list{"House", "a"}, list{"house", "a"}},
		{"one gives a tag capitals", "note", "tags", list{"house", "b"}, list{"House", "b"}, list{"house", "b", "c"}, list{"House", "b", "c"}, list{"House", "b", "c"}},
		{"one takes a tag off, one adds one", "note", "tags", list{"House", "b"}, list{"b"}, list{"House", "b", "c"}, list{"b", "c"}, list{"b", "c"}},
		{"one renames a tag, one adds one", "note", "tags", list{"house"}, list{"home"}, list{"house", "c"}, list{"home", "c"}, list{"c", "home"}},
		{"names are not the same with other capitals", "note", "aliases", list{}, list{"Rose"}, list{"rose"}, list{"Rose", "rose"}, list{"rose", "Rose"}},
		{"each adds a field", "note_template", "fields", list{tf("a", "A")}, list{tf("a", "A"), tf("one", "One")}, list{tf("a", "A"), tf("two", "Two")},
			list{tf("a", "A"), tf("one", "One"), tf("two", "Two")}, list{tf("a", "A"), tf("two", "Two"), tf("one", "One")}},
		{"one names it, one adds a choice", "note_template", "fields", list{tf("a", "A", "x")}, list{tf("a", "Named", "x")}, list{tf("a", "A", "x", "y")},
			list{tf("a", "Named", "x", "y")}, list{tf("a", "Named", "x", "y")}},
		{"one takes out what the other names", "note_template", "fields", list{tf("a", "A")}, list{}, list{tf("a", "Named")}, list{tf("a", "Named")}, list{tf("a", "Named")}},
	} {
		dbtest.Each(t, func(t *testing.T, d *db.DB) {
			for _, oneFirst := range []bool{true, false} {
				for _, oneNewer := range []bool{true, false} {
					w := newWorld(t, d)
					id := uuid.NewString()
					past := func(s int) string { return hlcAt(time.Now().Add(time.Duration(s)*time.Second), "a") }
					row := newNote(w.subnotebook("Garden"), nil, "Rose")
					if c.entity == "note_template" {
						row = map[string]any{"name": "Rose", "sort_key": "a0"}
					}
					row[c.field] = c.was
					w.all("owner", w.signed("owner", op(c.entity, id, past(-50), row))...)
					at := map[bool]string{true: past(-20), false: past(-30)}
					one := op(c.entity, id, at[oneNewer], map[string]any{c.field: c.one})
					two := op(c.entity, id, at[!oneNewer], map[string]any{c.field: c.two})
					one.Was = fields(map[string]any{c.field: c.was})
					two.Was = one.Was
					want, first, second := c.oneFirst, one, two
					if !oneFirst {
						want, first, second = c.twoFirst, two, one
					}
					w.all("owner", first)
					w.all("owner", second)
					// One sent again, as when its answer was lost, changes nothing.
					if res := w.push("owner", first)[0]; res.Status != "duplicate" {
						t.Fatalf("%s: sent again it is %s", c.name, res.Status)
					}
					got := w.sees("owner")[id][c.field]
					if string(mustJSON(t, got)) != string(mustJSON(t, want)) {
						t.Errorf("%s (first %v, newer %v): %s, want %s", c.name, oneFirst, oneNewer, mustJSON(t, got), mustJSON(t, want))
					}
				}
			}
		})
	}
}

// The devices of both take what came of it: the server's list is newer than either's.
func TestAMergedListIsNewerThanWhatMadeIt(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		id := uuid.NewString()
		w.all("owner", w.signed("owner", op("note", id, hlcAt(time.Now().Add(-time.Minute), "a"), newNote(w.subnotebook("Garden"), nil, "Rose")))...)
		seq := w.seq()
		var newest string
		for i, name := range []string{"one", "two"} {
			o := op("note", id, hlcAt(time.Now().Add(time.Duration(-10*i-10)*time.Second), "a"), map[string]any{"aliases": list{name}})
			o.Was = fields(map[string]any{"aliases": list{}})
			w.all("owner", o)
			newest = max(newest, o.HLC)
		}
		changes, err := w.svc.Pull(t.Context(), w.users["owner"], w.ws, seq)
		must(t, err)
		last := changes.Changes[len(changes.Changes)-1]
		if last.Clocks["aliases"] <= newest {
			t.Errorf("the list is as of %s, and an edit is of %s", last.Clocks["aliases"], newest)
		}
	})
}

// What comes to more than a list may hold is refused, for the person to be told.
func TestAMergedListIsNoLongerThanAny(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		id := uuid.NewString()
		names := list{}
		for range 49 {
			names = append(names, uuid.NewString())
		}
		row := newNote(w.subnotebook("Garden"), nil, "Rose")
		row["aliases"] = names
		w.all("owner", w.signed("owner", op("note", id, hlcAt(time.Now().Add(-time.Minute), "a"), row))...)
		add := func(name string) syncer.Result {
			o := op("note", id, later(0), map[string]any{"aliases": append(append(list{}, names...), name)})
			o.Was = map[string]json.RawMessage{"aliases": mustJSON(t, names)}
			return w.push("owner", o)[0]
		}
		if res := add("one"); res.Status != "applied" {
			t.Fatalf("the fiftieth: %s (%s)", res.Status, res.Message)
		}
		wantRefused(t, "one too many", add("two"), "50")
	})
}

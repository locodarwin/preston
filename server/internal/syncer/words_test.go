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

// wordyRow makes a row with a field of words in it, and says which field.
func wordyRow(w *world, what, value string) (entity, id, field string) {
	id = uuid.NewString()
	made := hlcAt(time.Now().Add(-time.Minute), "a")
	switch what {
	case "name", "description":
		row := newSubnotebook("Harbor")
		row[what] = value
		w.all("owner", op("subnotebook", id, made, row))
		return "subnotebook", id, what
	case "title":
		w.all("owner", w.signed("owner", op("note", id, made, newNote(w.subnotebook("House"), nil, value)))...)
		return "note", id, "title"
	case "template name", "body":
		field = strings.TrimPrefix(what, "template ")
		row := map[string]any{"name": "Plant", "sort_key": "a0"}
		row[field] = value
		w.all("owner", op("note_template", id, made, row))
		return "note_template", id, field
	}
	note := uuid.NewString()
	w.all("owner", append(w.signed("owner", op("note", note, made, newNote(w.subnotebook("House"), nil, "Rose"))),
		op("note_field", id, made, fieldOn(note, nil, "Known", what, value)))...)
	return "note_field", id, "value"
}

// Two people write in one field while apart: the words of both are there, whoever's
// reach the server first and whatever their clocks say.
func TestWordsWrittenByTwo(t *testing.T) {
	const newest = "the newest" // of the two edits
	for _, c := range []struct {
		name, what         string
		was, one, two      string
		oneFirst, twoFirst string
	}{
		{"each adds words", "description", "The boat leaves.", "At dawn The boat leaves.", "The boat leaves. Nobody waves.", "At dawn The boat leaves. Nobody waves.", "At dawn The boat leaves. Nobody waves."},
		{"both write at the end", "long_text", "It", "It is", "It was", "It is was", "It was is"},
		{"one takes out, one adds", "long_text", "a red old boat", "a old boat", "a red old boat, sunk", "a old boat, sunk", "a old boat, sunk"},
		{"both write the same", "long_text", "It", "It is", "It is", "It is", "It is"},
		{"the first words of both", "long_text", "", "one", "two", "one two", "two one"},
		{"other words in one place", "long_text", "a red boat", "a blue boat", "a green boat", "a blue green boat", "a green blue boat"},
		{"a title", "title", "Harbor", "Old Harbor", "Harbor plans", "Old Harbor plans", "Old Harbor plans"},
		{"a subnotebook's name", "name", "House", "Old House", "House plans", "Old House plans", "Old House plans"},
		{"other words in one place of a name", "name", "Red boat", "Blue boat", "Green boat", newest, newest},
		{"other words in one place of a title", "title", "Red boat", "Blue boat", "Green boat", newest, newest},
		{"a title both make shorter", "title", "Old Red Boat", "Old Boat", "New Old Red", "New Old", "New Old"},
		{"a template's name", "template name", "Plant", "Old Plant", "Plant pot", "Old Plant pot", "Old Plant pot"},
		{"a template's text", "body", "# Soil\n\nDry.", "# Soil\n\nDry, sandy.", "# Good Soil\n\nDry.\n\nSun.", "# Good Soil\n\nDry, sandy.\n\nSun.", "# Good Soil\n\nDry, sandy.\n\nSun."},
		{"a line", "short_text", "The mainland", "On The mainland", "The mainland, north", "On The mainland, north", "On The mainland, north"},
		{"two numbers", "number", "12", "125", "13", newest, newest},
		{"two choices", "choice", "Red", "Red sky", "Dark Red", newest, newest},
	} {
		dbtest.Each(t, func(t *testing.T, d *db.DB) {
			for _, oneFirst := range []bool{true, false} {
				for _, oneNewer := range []bool{true, false} {
					w := newWorld(t, d)
					entity, id, field := wordyRow(w, c.what, c.was)
					at := map[bool]string{true: hlcAt(time.Now().Add(-20*time.Second), "a"), false: hlcAt(time.Now().Add(-30*time.Second), "a")}
					one := op(entity, id, at[oneNewer], map[string]any{field: c.one})
					two := op(entity, id, at[!oneNewer], map[string]any{field: c.two})
					one.Was = fields(map[string]any{field: c.was})
					two.Was = one.Was
					want, first, second := c.oneFirst, one, two
					if !oneFirst {
						want, first, second = c.twoFirst, two, one
					}
					if want == newest {
						want = map[bool]string{true: c.one, false: c.two}[oneNewer]
					}
					w.all("owner", first)
					w.all("owner", second)
					// One sent again, as when its answer was lost, changes nothing.
					if res := w.push("owner", first)[0]; res.Status != "duplicate" {
						t.Fatalf("%s: sent again it is %s", c.name, res.Status)
					}
					if got := w.sees("owner")[id][field]; got != want {
						t.Errorf("%s (first %v, newer %v): %q, want %q", c.name, oneFirst, oneNewer, got, want)
					}
				}
			}
		})
	}
}

// Both devices take what came of it, also the one whose clock is ahead.
func TestMergedWordsAreNewerThanWhatMadeThem(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		entity, id, field := wordyRow(w, "description", "It")
		seq := w.seq()
		var newest string
		for i, word := range []string{"It is", "It was"} {
			o := op(entity, id, hlcAt(time.Now().Add(time.Duration(-10*i-10)*time.Second), "a"), map[string]any{field: word})
			o.Was = fields(map[string]any{field: "It"})
			w.all("owner", o)
			newest = max(newest, o.HLC)
		}
		changes, err := w.svc.Pull(t.Context(), w.users["owner"], w.ws, seq)
		must(t, err)
		last := changes.Changes[len(changes.Changes)-1]
		if last.Clocks[field] <= newest {
			t.Errorf("the words are as of %s, and an edit is of %s", last.Clocks[field], newest)
		}
	})
}

// An edit that says nothing of what was there, or something that is no text, is the whole
// value if it is the newest; so is one whose words don't fit beside the others'.
func TestWordsThatStandByThemselves(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		entity, id, field := wordyRow(w, "description", "It")
		set := func(ms int, value string, was map[string]any) syncer.Result {
			o := op(entity, id, later(ms), map[string]any{field: value})
			if was != nil {
				o.Was = fields(was)
			}
			return w.push("owner", o)[0]
		}
		long := strings.Repeat("a", 6000)
		for i, c := range []struct {
			value string
			was   map[string]any
		}{
			{"No was", nil},
			{"Another field's", map[string]any{"title": "It"}},
			{"A number", map[string]any{field: 3}},
			{"Nothing", map[string]any{field: nil}},
			{"It " + long, nil},
			{"It " + strings.Repeat("b", 6000), map[string]any{field: "It"}},
		} {
			if res := set(i, c.value, c.was); res.Status != "applied" {
				t.Fatalf("%.20s: %s (%s)", c.value, res.Status, res.Message)
			}
			if got := w.sees("owner")[id][field]; got != c.value {
				t.Errorf("%.20q, want %.20q", got, c.value)
			}
		}
	})
}

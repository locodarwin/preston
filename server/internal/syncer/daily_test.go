package syncer_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

const aDay = "2026-12-22"

// daily is what a device sends for a day's note.
type daily struct {
	*world
	role      string
	sub, note string
}

func (w *world) daily(role, day string) daily {
	return daily{w, role, syncer.DailySubnotebookID(w.ws, w.users[role], 1), syncer.DayNoteID(w.ws, w.users[role], day, 1)}
}

// makes is how a device makes a day's note, and the subnotebook if it has none: how each
// starts under the earliest clock, and that it is there under one of now.
func (d daily) makes(hlc, day string, sub bool, more map[string]any) []syncer.Op {
	first := "0000000000000-0000" + hlc[18:]
	var ops []syncer.Op
	if sub {
		ops = append(ops, op("subnotebook", d.sub, first, map[string]any{"name": syncer.DailyName, "sort_key": "a0"}),
			op("subnotebook", d.sub, hlc, map[string]any{"deleted_at": nil}))
	}
	me := d.users[d.role]
	return append(ops, op("note", d.note, first, merge(map[string]any{
		"subnotebook_id": d.sub, "unfiled_by": nil, "parent_id": nil, "created_by": me, "day": day, "title": "", "sort_key": "a0",
	}, more)), op("note", d.note, hlc, map[string]any{"created_by": me, "deleted_at": nil}))
}

// Two devices that are offline on the same day make one note in one subnotebook, with what
// was done on either, whichever is heard of first. In a shared notebook nobody else sees it.
func TestOneDayIsOneNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		start := time.Now().Add(-time.Minute)
		at := func(s int, node string) string { return hlcAt(start.Add(time.Duration(s)*time.Second), node) }
		for _, first := range []string{"a", "b"} {
			t.Run(first+" first", func(t *testing.T) {
				w := newWorld(t, d)
				day := w.daily("owner", aDay)
				other := w.subnotebook("House")
				from := map[string][]syncer.Op{
					"a": append(day.makes(at(1, "a"), aDay, true, nil),
						op("note_update", uuid.NewString(), at(2, "a"), typed(t, day.note, 11, "From the phone.")),
						op("note", day.note, at(3, "a"), map[string]any{"title": "A good day", "tags": []any{"trip"}}),
						op("subnotebook", day.sub, at(3, "a"), map[string]any{"name": "Journal"}),
						op("note", day.note, at(4, "a"), map[string]any{"subnotebook_id": other, "unfiled_by": nil, "parent_id": nil})),
					"b": append(day.makes(at(9, "b"), aDay, true, nil),
						op("note_update", uuid.NewString(), at(10, "b"), typed(t, day.note, 12, "From the desk."))),
				}
				second := map[string]string{"a": "b", "b": "a"}[first]
				w.all("owner", from[first]...)
				if w.count("subnotebooks", "id = ? AND private = ?", day.sub, true) != 1 {
					t.Error("the subnotebook is not private from the start")
				}
				w.all("owner", from[second]...)
				if n := w.count("notes", "notebook_id = ? AND day = ?", w.ws, aDay); n != 1 {
					t.Errorf("%d notes for the day", n)
				}
				if n := w.count("subnotebooks", "notebook_id = ?", w.ws); n != 2 {
					t.Errorf("%d subnotebooks", n)
				}
				got := w.rowFields("note", day.note)
				body, _ := got["body"].(string)
				if !strings.Contains(body, "From the phone.") || !strings.Contains(body, "From the desk.") {
					t.Errorf("the text is %q", body)
				}
				if got["title"] != "A good day" || got["subnotebook_id"] != other || got["day"] != aDay {
					t.Errorf("the note is %v", got)
				}
				if name := w.rowFields("subnotebook", day.sub)["name"]; name != "Journal" {
					t.Errorf("the subnotebook is called %q", name)
				}
			})
		}
		w := newWorld(t, d)
		day := w.daily("owner", aDay)
		w.all("owner", day.makes(at(1, "a"), aDay, true, nil)...)
		for _, role := range []string{"member", "guest"} {
			for id := range w.sees(role) {
				if strings.Contains(id, day.note) || strings.Contains(id, day.sub) {
					t.Errorf("a %s is sent %s", role, id)
				}
			}
		}
		// A guest has theirs in their own Unfiled, and so has whoever's subnotebook is gone.
		guest := w.daily("guest", aDay)
		w.all("guest", guest.makes(at(1, "g"), aDay, false, nil)...)
		if got := w.rowFieldsAs("guest", "note", guest.note); got["unfiled_by"] != w.users["guest"] || got["subnotebook_id"] != nil {
			t.Errorf("a guest's day is in %v", got)
		}
	})
}

// A day that was taken to the trash on one device while another wrote in it comes back
// only if it was made there after that, and never loses a word.
func TestADayInTheTrash(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		start := time.Now().Add(-time.Minute)
		at := func(s int, node string) string { return hlcAt(start.Add(time.Duration(s)*time.Second), node) }
		day := w.daily("owner", aDay)
		w.all("owner", append(day.makes(at(1, "a"), aDay, true, nil), op("note_update", uuid.NewString(), at(2, "a"), typed(t, day.note, 11, "One.")),
			op("note", day.note, at(5, "a"), deletedNow()))...)
		w.all("owner", append(day.makes(at(3, "b"), aDay, true, nil), op("note_update", uuid.NewString(), at(4, "b"), typed(t, day.note, 12, "Two.")))...)
		if got := w.rowFields("note", day.note); got["deleted_at"] == nil || !strings.Contains(got["body"].(string), "Two.") {
			t.Errorf("deleted after it was written in, the note is %v", got)
		}
		w.all("owner", day.makes(at(9, "c"), aDay, true, nil)...)
		if got := w.rowFields("note", day.note); got["deleted_at"] != nil || !strings.Contains(got["body"].(string), "One.") {
			t.Errorf("made again after it was deleted, the note is %v", got)
		}
	})
}

// A script that makes a day's note when there is one changes nothing in it, and brings none
// back from the trash. An Idempotency-Key works as for any other note.
func TestAScriptLeavesADayAsItIs(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		post := func(key string, more map[string]any) (*syncer.Record, bool, error) {
			return w.svc.Write(context.Background(), w.users["owner"], w.ws, syncer.Write{Entity: "note", Mode: syncer.Create, Key: key,
				Fields: fields(merge(map[string]any{"day": aDay}, more))})
		}
		first, created, err := post("seven", map[string]any{"body": "What I wrote.", "title": "Mine"})
		if err != nil || !created {
			t.Fatalf("made: %v, %v", created, err)
		}
		at := func() int64 {
			seq, err := w.st.GetChangeSeq(context.Background(), w.ws)
			must(t, err)
			return seq
		}
		seq := at()
		for _, key := range []string{"", "seven", "eight"} {
			got, created, err := post(key, map[string]any{"body": "Weather: rain.", "title": "Weather", "tags": []any{"weather"}, "subnotebook_id": nil, "unfiled_by": w.users["owner"]})
			if err != nil || created || got.ID != first.ID || got.Fields["title"] != "Mine" || !strings.Contains(got.Fields["body"].(string), "What I wrote.") {
				t.Errorf("again with the key %q: %v, %v, %v", key, got, created, err)
			}
		}
		if now := at(); now != seq {
			t.Errorf("%d changes were made", now-seq)
		}
		w.all("owner", op("note", first.ID, hlcAt(time.Now().Add(time.Second), "a"), deletedNow()))
		if _, _, err := post("nine", map[string]any{"body": "Weather: rain."}); apperr.KindOf(err) != apperr.Conflict || !strings.Contains(err.Error(), "trash") {
			t.Errorf("in the trash: %v", err)
		}
		// The script's own retry is told what became of the note, as for any other.
		if got, created, err := post("seven", nil); err != nil || created || got.ID != first.ID || got.Fields["deleted_at"] == nil {
			t.Errorf("a retry once it is in the trash: %v, %v, %v", got, created, err)
		}
		if got := w.rowFields("note", first.ID); got["deleted_at"] == nil || !strings.Contains(got["body"].(string), "What I wrote.") {
			t.Errorf("the note is %v", got)
		}
	})
}

// A day that its person put in a shared subnotebook and that someone took out of their
// sight can't be written in by them: they get the next, and learn nothing more. For anyone
// else the ID is as any other.
func TestADayOutOfSight(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		at := func(s int) string { return hlcAt(time.Now().Add(time.Duration(s-30)*time.Second), "a") }
		day := w.daily("member", aDay)
		shared := w.subnotebook("House")
		w.all("member", day.makes(at(1), aDay, true, nil)...)
		w.all("member", op("note", day.note, at(2), map[string]any{"subnotebook_id": shared, "unfiled_by": nil, "parent_id": nil}))
		w.all("owner", op("note", day.note, at(3), map[string]any{"subnotebook_id": nil, "unfiled_by": w.users["owner"], "parent_id": nil}))
		making := day.makes(at(4), aDay, false, nil)
		if res := w.push("member", making[0])[0]; res.Status != "rejected" || res.Code != syncer.UsedUpCode || res.Row != nil || strings.Contains(res.Message, "sight") {
			t.Errorf("the day made again: %+v", res)
		}
		if res := w.push("guest", syncer.Op{OpID: uuid.NewString(), Entity: "note", ID: day.note, HLC: at(5), Fields: making[0].Fields})[0]; res.Status != "rejected" || res.Code == syncer.UsedUpCode {
			t.Errorf("made by someone else: %+v", res)
		}
		got := w.mustWrite("member", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"day": aDay, "body": "Again."})})
		if want := syncer.DayNoteID(w.ws, w.users["member"], aDay, 2); got.ID != want {
			t.Errorf("the API made %s, want %s", got.ID, want)
		}
		if left := w.rowFields("note", day.note); left["unfiled_by"] != w.users["owner"] {
			t.Errorf("the one out of sight is %v", left)
		}
	})
}

// A day's ID is its maker's alone, and only for that day.
func TestADayIsNobodyElses(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		at := hlcAt(time.Now(), "a")
		day := w.daily("owner", aDay)
		w.all("owner", day.makes(at, aDay, true, nil)...)
		for what, o := range map[string]syncer.Op{
			"someone else's day":         op("note", w.daily("member", "2026-12-23").note, at, map[string]any{"created_by": w.users["owner"], "day": "2026-12-23", "sort_key": "a0"}),
			"another day under its ID":   op("note", w.daily("owner", "2026-12-24").note, at, map[string]any{"created_by": w.users["owner"], "day": "2026-12-23", "sort_key": "a0"}),
			"an ID that is drawn":        op("note", uuid.NewString(), at, map[string]any{"created_by": w.users["owner"], "day": "2026-12-23", "sort_key": "a0"}),
			"no day":                     op("note", w.daily("owner", "2026-02-30").note, at, map[string]any{"created_by": w.users["owner"], "day": "2026-02-30", "sort_key": "a0"}),
			"its ID without a day":       op("note", w.daily("owner", "2026-12-25").note, at, map[string]any{"created_by": w.users["owner"], "sort_key": "a0"}),
			"someone else's subnotebook": op("subnotebook", w.daily("member", aDay).sub, at, map[string]any{"name": "Mine", "sort_key": "a0"}),
			"a day that is changed":      op("note", day.note, hlcAt(time.Now().Add(time.Second), "a"), map[string]any{"day": "2026-12-23"}),
		} {
			if res := w.push("owner", o)[0]; res.Status != "rejected" {
				t.Errorf("%s: %s", what, res.Status)
			}
		}
		if err := w.svc.HandOver(context.Background(), w.users["owner"], w.ws, day.sub, w.users["member"]); err == nil {
			t.Error("someone's daily notes were handed over")
		}
	})
}

// Where a day's ID can't be written in any more, the device is told to take the next one.
func TestADaysNextID(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		w.joins("owner", "owner")
		at := func(s int) string { return hlcAt(time.Now().Add(time.Duration(s-30)*time.Second), "a") }
		day := w.daily("owner", aDay)
		w.all("owner", day.makes(at(1), aDay, true, nil)...)
		private := false
		must(t, w.svc.MoveSubnotebook(context.Background(), w.users["owner"], w.ws, day.sub, syncer.SubnotebookMove{NotebookID: w.personal("owner"), Private: &private}))
		for _, o := range day.makes(at(2), aDay, true, nil) {
			if o.Fields["name"] == nil && o.Fields["day"] == nil {
				continue
			}
			if res := w.push("owner", o)[0]; res.Status != "rejected" || res.Code != syncer.UsedUpCode {
				t.Errorf("a %s that is in another notebook: %s %q", o.Entity, res.Status, res.Code)
			}
		}
		day.sub, day.note = syncer.DailySubnotebookID(w.ws, w.users["owner"], 2), syncer.DayNoteID(w.ws, w.users["owner"], aDay, 2)
		w.all("owner", day.makes(at(3), aDay, true, nil)...)
		if n := w.count("notes", "day = ? AND notebook_id IN (?, ?)", aDay, w.ws, w.personal("owner")); n != 2 {
			t.Errorf("%d notes for the day in the two notebooks", n)
		}

		// Deleted for good, and still there for the sake of its picture.
		_, shown := w.attach(day.note, "boat.png")
		w.says(day.note, shown)
		w.says(w.mainNote(w.subnotebook("House")), shown)
		w.all("owner", op("note", day.note, at(28), deletedNow()))
		w.after(40)
		w.purge()
		late := hlcAt(time.Now().Add(40*24*time.Hour), "a")
		making := day.makes(late, aDay, false, nil)[0]
		if res := w.push("owner", making)[0]; res.Code != syncer.UsedUpCode {
			t.Errorf("one kept for its picture: %s %q %s", res.Status, res.Code, res.Message)
		}
		// Through the API the next one is found at once.
		got := w.mustWrite("owner", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"day": aDay})})
		if want := syncer.DayNoteID(w.ws, w.users["owner"], aDay, 3); got.ID != want {
			t.Errorf("the API made %s, want %s", got.ID, want)
		}
	})
}

// A day that was deleted for good is never made again under its ID, which devices may have
// the old rows of still. They let go of those, and the next ID is taken.
func TestADayDeletedForGood(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		ctx := context.Background()
		at := func(s int) string { return hlcAt(time.Now().Add(time.Duration(s-30)*time.Second), "a") }
		day, other := w.daily("owner", aDay), w.daily("owner", "2026-12-23")
		w.all("owner", day.makes(at(1), aDay, true, nil)...)
		w.all("owner", other.makes(at(1), "2026-12-23", false, nil)...)
		w.all("owner", op("note", day.note, at(28), deletedNow()))
		w.after(40)
		heard, err := w.svc.Bootstrap(ctx, w.users["owner"], w.ws)
		must(t, err)
		w.purge()
		if n := w.count("notes", "id = ?", day.note); n != 0 {
			t.Fatal("the day is still there")
		}
		// A device that heard of the deletion long ago lets go of it.
		if told := w.pulled("owner", heard.Seq); !strings.Contains(told, `"id":"`+day.note+`","fields":{},"clocks":{},"gone":true`) {
			t.Errorf("a device is told %s", told)
		}
		if told := w.pulled("member", heard.Seq); strings.Contains(told, day.note) {
			t.Errorf("someone else is told %s", told)
		}
		late := func(s int) string { return hlcAt(time.Now().Add(40*24*time.Hour+time.Duration(s)*time.Second), "a") }
		making := day.makes(late(0), aDay, false, nil)
		if res := w.push("owner", making[0])[0]; res.Status != "rejected" || res.Code != syncer.UsedUpCode {
			t.Errorf("made again: %s %q", res.Status, res.Code)
		}
		if res := w.push("owner", op("note", day.note, late(1), map[string]any{"deleted_at": nil}))[0]; res.Status != "rejected" || res.Code != syncer.NotAllowedCode || res.Row != nil {
			t.Errorf("restored: %s %q", res.Status, res.Code)
		}
		got := w.mustWrite("owner", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"day": aDay})})
		if want := syncer.DayNoteID(w.ws, w.users["owner"], aDay, 2); got.ID != want || got.Fields["subnotebook_id"] != day.sub {
			t.Errorf("the API made %s in %v, want %s", got.ID, got.Fields["subnotebook_id"], want)
		}

		// The subnotebook, with the days that are in it. Its person's devices load the notebook
		// afresh, for nothing else tells them.
		w.all("owner", op("subnotebook", day.sub, late(2), deletedNow()))
		w.after(80)
		heard, err = w.svc.Bootstrap(ctx, w.users["owner"], w.ws)
		must(t, err)
		w.purge()
		if told := w.pulled("owner", heard.Seq); told != "reset" {
			t.Errorf("a device is told %s", told)
		}
		w.after(0)
		for _, o := range other.makes(at(29), "2026-12-23", true, nil) {
			if starts := o.Fields["name"] != nil || o.Fields["day"] != nil; !starts {
				continue
			}
			if res := w.push("owner", o)[0]; res.Status != "rejected" || res.Code != syncer.UsedUpCode {
				t.Errorf("a %s made again: %s %q", o.Entity, res.Status, res.Code)
			}
		}
		got = w.mustWrite("owner", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"day": aDay})})
		if want := syncer.DayNoteID(w.ws, w.users["owner"], aDay, 3); got.ID != want || got.Fields["subnotebook_id"] != syncer.DailySubnotebookID(w.ws, w.users["owner"], 2) {
			t.Errorf("the API made %s in %v, want %s", got.ID, got.Fields["subnotebook_id"], want)
		}
	})
}

// "Daily notes" deleted for good while a picture of a day in it is shown elsewhere: both
// rows stay, emptied, and neither is ever brought back. The next IDs are taken.
func TestDaysEmptiedForGood(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		at := func(s int) string { return hlcAt(time.Now().Add(time.Duration(s-30)*time.Second), "a") }
		day := w.daily("owner", aDay)
		w.all("owner", day.makes(at(1), aDay, true, nil)...)
		_, shown := w.attach(day.note, "boat.png")
		w.says(day.note, shown)
		w.says(w.mainNote(w.subnotebook("House")), shown)
		w.all("owner", op("subnotebook", day.sub, at(28), deletedNow()))
		w.after(40)
		w.purge()
		emptied := func() bool {
			return w.count("subnotebooks", "id = ? AND sort_key = '' AND deleted_at IS NOT NULL", day.sub) == 1 &&
				w.count("notes", "id = ? AND sort_key = '' AND deleted_at IS NOT NULL", day.note) == 1
		}
		if !emptied() {
			t.Fatal("the purge didn't leave the two rows, emptied")
		}
		late := hlcAt(time.Now().Add(40*24*time.Hour), "a")
		for _, o := range day.makes(late, aDay, true, nil) {
			// What starts a row says that its ID is used up, and the rest is refused with it.
			res := w.push("owner", o)[0]
			if starts := o.Fields["name"] != nil || o.Fields["day"] != nil; res.Status != "rejected" || starts && res.Code != syncer.UsedUpCode {
				t.Errorf("a %s that was emptied: %s %q %s", o.Entity, res.Status, res.Code, res.Message)
			}
		}
		if !emptied() {
			t.Error("an emptied row was brought back")
		}
		// The API takes the next of both, and says nothing of a trash.
		got := w.mustWrite("owner", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"day": aDay})})
		if want := syncer.DayNoteID(w.ws, w.users["owner"], aDay, 2); got.ID != want {
			t.Errorf("the API made %s, want %s", got.ID, want)
		}
		if want := syncer.DailySubnotebookID(w.ws, w.users["owner"], 2); got.Fields["subnotebook_id"] != want {
			t.Errorf("it is in %v, want %s", got.Fields["subnotebook_id"], want)
		}
		if !emptied() {
			t.Error("an emptied row was brought back by the API")
		}
	})
}

// A day with nothing in it but what its template gave goes without a trace, and one in
// which anyone made anything stays: tags alone, a field filled in, a letter.
func TestAnUntouchedDayLeavesNothing(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		start := time.Now().Add(-50 * time.Second)
		sec := 0
		tick := func(node string) string {
			sec++
			return hlcAt(start.Add(time.Duration(sec)*time.Millisecond), node)
		}
		template := uuid.NewString()
		w.all("owner", op("note_template", template, tick("a"), map[string]any{"name": "Day", "sort_key": "a0", "tags": []any{"journal"}, "body": "## Done\n\n## Next"}))
		seed := edit(t, ydoc.SeedClients+77, "## Done\n\n## Next")
		row := func(id string, u []byte) syncer.Op {
			return op("note_update", uuid.NewString(), tick("a"), noteRow(id, u))
		}
		days := 0
		made := func(fill func(id string) []syncer.Op) string {
			days++
			day := time.Date(2026, 1, days, 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
			one := w.daily("owner", day)
			w.all("owner", one.makes(tick("a"), day, days == 1, map[string]any{"template_id": template, "tags": []any{"journal"}})...)
			if fill != nil {
				w.all("owner", fill(one.note)...)
			}
			return one.note
		}
		field := func(id string, field any, value string) syncer.Op {
			own := uuid.NewString()
			if field != nil {
				own = syncer.NoteFieldID(id, field.(string))
			}
			return op("note_field", own, tick("a"), fieldOn(id, field, "Mood", "short_text", value))
		}
		for what, c := range map[string]struct {
			fill  func(id string) []syncer.Op
			stays bool
		}{
			"nothing":                    {nil, false},
			"its template's text":        {func(id string) []syncer.Op { return []syncer.Op{row(id, seed)} }, false},
			"that text from two devices": {func(id string) []syncer.Op { return []syncer.Op{row(id, seed), row(id, seed)} }, false},
			"an older template's too": {func(id string) []syncer.Op {
				return []syncer.Op{row(id, seed), row(id, edit(t, ydoc.SeedClients+78, "## Done"))}
			}, false},
			"its template's empty field": {func(id string) []syncer.Op { return []syncer.Op{field(id, "mood", "")} }, false},
			"a letter typed and taken out again": {func(id string) []syncer.Op {
				typed := edit(t, 500, "## Done\n\nx\n\n## Next", seed)
				return []syncer.Op{row(id, seed), row(id, typed), row(id, edit(t, 501, "## Done\n\n## Next", seed, typed))}
			}, false},
			// As the app makes them, which puts an empty line under a heading.
			"a letter typed under it in the app, and taken out again": {func(id string) []syncer.Op {
				var rows []syncer.Op
				for _, u := range []string{
					"AQTGzNyF7MEEAAcBB2RlZmF1bHQDB2hlYWRpbmcHAMbM3IXswQQABgQAxszchezBBAEERG9uZSgAxszchezBBAAFbGV2ZWwBfQIA",
					"AQOVs76aDACHxszchezBBAADCXBhcmFncmFwaAcAlbO+mgwABgQAlbO+mgwBAXgA",
					"AAGVs76aDAECAQ==",
				} {
					update, err := base64.StdEncoding.DecodeString(u)
					if err != nil {
						t.Fatal(err)
					}
					rows = append(rows, row(id, update))
				}
				return rows
			}, false},
			"a letter in its template's text": {func(id string) []syncer.Op {
				return []syncer.Op{row(id, seed), row(id, edit(t, 502, "## Done!\n\n## Next", seed))}
			}, true},
			"some of that text taken out":  {func(id string) []syncer.Op { return []syncer.Op{row(id, seed), row(id, edit(t, 503, "## Done", seed))} }, true},
			"the same words typed by hand": {func(id string) []syncer.Op { return []syncer.Op{row(id, edit(t, 504, "## Done\n\n## Next"))} }, true},
			"a tag of its own": {func(id string) []syncer.Op {
				return []syncer.Op{op("note", id, tick("b"), map[string]any{"tags": []any{"journal", "trip"}})}
			}, true},
			"its template's field filled in": {func(id string) []syncer.Op { return []syncer.Op{field(id, "mood", "Good")} }, true},
			"an empty field of its own":      {func(id string) []syncer.Op { return []syncer.Op{field(id, nil, "")} }, true},
			"a title": {func(id string) []syncer.Op {
				return []syncer.Op{op("note", id, tick("b"), map[string]any{"title": "Trip"})}
			}, true},
			"a note under it": {func(id string) []syncer.Op {
				return []syncer.Op{op("note", uuid.NewString(), tick("b"), newNote(w.daily("owner", aDay).sub, id, "Under"))}
			}, true},
		} {
			id := made(c.fill)
			gone := op("note", id, tick("c"), deletedNow())
			gone.IfBlank = true
			w.all("owner", gone)
			if w.rowsHave(id) != c.stays {
				t.Errorf("with %s: it stays is %v, want %v", what, w.rowsHave(id), c.stays)
			}
		}
	})
}

// A daily note is called by its day wherever a note is named, until it has a title, and
// links to it follow.
func TestADayNamesItsNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		start := time.Now().Add(-50 * time.Second)
		at := func(s int) string { return hlcAt(start.Add(time.Duration(s)*time.Second), "a") }
		day := w.daily("owner", aDay)
		w.all("owner", append(day.makes(at(1), aDay, true, nil), op("note_update", uuid.NewString(), at(2), typed(t, day.note, 11, "Snow.")))...)
		read := func() *syncer.Record {
			t.Helper()
			r, err := w.svc.Get(context.Background(), w.users["owner"], w.ws, "note", day.note)
			must(t, err)
			return r
		}
		if name := read().Fields["name"]; name != "Tuesday, December 22, 2026" {
			t.Errorf("it is called %v", name)
		}
		found, err := w.svc.List(context.Background(), w.users["owner"], w.ws, "note", syncer.Query{Find: &syncer.Finding{Query: "december 22"}})
		must(t, err)
		if len(found.Rows) != 1 || found.Rows[0].ID != day.note {
			t.Errorf("a search for its day finds %v", found.Rows)
		}
		page, err := w.svc.List(context.Background(), w.users["owner"], w.ws, "note", syncer.Query{Filters: map[string]string{"day": aDay}})
		must(t, err)
		if len(page.Rows) != 1 || page.Rows[0].ID != day.note {
			t.Errorf("filtered by its day: %v", page.Rows)
		}
		from := w.note(day.sub, "Plans")
		href := "/notes?note=" + day.note
		w.says(from.ID, "["+"Tuesday 22 December 2026]("+href+"), [2026-12-22]("+href+") and [then]("+href+")")
		w.all("owner", op("note", day.note, at(20), map[string]any{"title": "First snow"}))
		if body, _ := w.rowFields("note", from.ID)["body"].(string); !strings.Contains(body, "[First snow]("+href+"), [First snow]("+href+") and [then]("+href+")") {
			t.Errorf("a link to it says %q", body)
		}
		w.all("owner", op("note", day.note, at(21), map[string]any{"title": ""}))
		if body, _ := w.rowFields("note", from.ID)["body"].(string); !strings.Contains(body, "[Tuesday, December 22, 2026]("+href+")") {
			t.Errorf("without a title again, a link to it says %q", body)
		}
	})
}

// A script opens a day's note by its day, and a new one goes with the others.
func TestADayThroughTheAPI(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		create := func(role string, more map[string]any) (*syncer.Record, bool, error) {
			return w.write(role, syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(merge(map[string]any{"day": aDay}, more))})
		}
		one, made, err := create("owner", map[string]any{"body": "Snow."})
		must(t, err)
		day := w.daily("owner", aDay)
		if !made || one.ID != day.note || one.Fields["subnotebook_id"] != day.sub {
			t.Errorf("made %v %s in %v", made, one.ID, one.Fields["subnotebook_id"])
		}
		if w.count("subnotebooks", "id = ? AND private = ?", day.sub, true) != 1 {
			t.Error("the subnotebook made for it is not private")
		}
		again, made, err := create("owner", nil)
		must(t, err)
		if raw, _ := json.Marshal(again.Fields["body"]); made || again.ID != one.ID || !strings.Contains(string(raw), "Snow.") {
			t.Errorf("asked for again: made %v %s %s", made, again.ID, raw)
		}
		guest, _, err := create("guest", nil)
		must(t, err)
		if guest.Fields["unfiled_by"] != w.users["guest"] {
			t.Errorf("a guest's is in %v", guest.Fields)
		}
		house := w.subnotebook("House")
		elsewhere, _, err := w.write("owner", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"day": "2026-12-23", "subnotebook_id": house})})
		must(t, err)
		if elsewhere.Fields["subnotebook_id"] != house {
			t.Errorf("one with a place of its own is in %v", elsewhere.Fields["subnotebook_id"])
		}
		_, _, err = w.write("owner", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"day": "22 December"})})
		wantKind(t, err, apperr.Invalid)
		w.all("owner", op("subnotebook", day.sub, hlcAt(time.Now(), "z"), deletedNow()))
		_, _, err = w.write("owner", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"day": "2026-12-24"})})
		wantKind(t, err, apperr.Conflict)
		if days := w.ids("SELECT id FROM notes WHERE day IS NOT NULL AND notebook_id = ?", w.ws); len(days) != 3 {
			t.Errorf("%d daily notes", len(days))
		}
	})
}

// An app from before daily notes sends none of day, and its edits of one, an empty title
// included, leave the note its day's.
func TestADayOnAnOlderDevice(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		start := time.Now().Add(-50 * time.Second)
		at := func(s int, node string) string { return hlcAt(start.Add(time.Duration(s)*time.Second), node) }
		day := w.daily("owner", aDay)
		w.all("owner", day.makes(at(1, "a"), aDay, true, nil)...)
		w.all("owner", op("note", day.note, at(3, "old"), map[string]any{"title": "Snow"}),
			op("note_update", uuid.NewString(), at(4, "old"), typed(t, day.note, 21, "From the old one.")),
			op("note", day.note, at(5, "old"), map[string]any{"title": ""}))
		// The day's note made late, on a device that was away: its empty title and first
		// place are older than anything anyone did.
		w.all("owner", op("note", day.note, at(6, "old"), map[string]any{"title": "Ice", "sort_key": "a7"}))
		w.all("owner", day.makes(at(9, "b"), aDay, true, nil)...)
		got := w.rowFields("note", day.note)
		if got["day"] != aDay || got["title"] != "Ice" || got["sort_key"] != "a7" || !strings.Contains(got["body"].(string), "From the old one.") {
			t.Errorf("the note is %v", got)
		}
		// The empty note that such an app lets go of is still judged by the server.
		w.all("owner", op("note", day.note, at(10, "old"), map[string]any{"title": ""}))
		gone := op("note", day.note, at(11, "old"), deletedNow())
		gone.IfBlank = true
		w.all("owner", gone)
		if !w.rowsHave(day.note) {
			t.Error("a day with words in it was let go of")
		}
	})
}

// A day let go of with nothing in it comes back when a note was put under it meanwhile, on
// a device that had not heard, so that the note is where it was made.
func TestADayWithANoteUnderItComesBack(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		at := func(s int) string { return hlcAt(time.Now().Add(time.Duration(s-30)*time.Second), "a") }
		early := at(2)
		letGo := func(on string, first bool) daily {
			t.Helper()
			day := w.daily("owner", on)
			w.all("owner", day.makes(at(1), on, first, nil)...)
			gone := op("note", day.note, at(3), deletedNow())
			gone.IfBlank = true
			w.all("owner", gone)
			if w.rowsHave(day.note) {
				t.Error("the day did not go")
			}
			return day
		}
		day := letGo(aDay, true)
		w.all("owner", op("note", uuid.NewString(), early, newNote(day.sub, day.note, "Under")))
		if !w.rowsHave(day.note) {
			t.Error("the note is under a day in the trash")
		}
		// One that is in the trash itself brings nothing back.
		day = letGo("2026-12-23", false)
		binned := newNote(day.sub, day.note, "Not kept")
		binned["deleted_at"] = time.Now().UTC().Format(time.RFC3339)
		w.push("owner", op("note", uuid.NewString(), early, binned))
		if w.rowsHave(day.note) {
			t.Error("a note in the trash brought the day back")
		}
	})
}

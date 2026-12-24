package syncer_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// on gives the live rows that hang off a note, by the field that only their kind has.
func (w *world) on(note, field string) []map[string]any {
	var out []map[string]any
	for id, r := range w.sees("member") {
		if _, has := r[field]; has && r["note_id"] == note && r["deleted_at"] == nil {
			r["id"] = id
			out = append(out, r)
		}
	}
	return out
}

func TestMergeNotes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		member := w.users["member"]
		sub := w.membersSubnotebook()
		into, from, last, under, other := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("member",
			op("note", into, later(1), newNote(sub, nil, "House")),
			op("note", from, later(1), newNote(sub, nil, "Boiler")),
			op("note", last, later(1), newNote(sub, nil, "")),
			op("note", other, later(1), newNote(sub, nil, "Winter")))
		w.all("member", op("note", under, later(1), newNote(sub, from, "Manual")))
		picture, shown := w.attach(from, "boiler.png")
		thread, comment, linked := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("member",
			op("note", into, later(3), map[string]any{"body": "The house.\n\nSee [Boiler](/notes?note=" + from + ")", "tags": []string{"home"}}),
			op("note", from, later(3), map[string]any{"body": "Serviced in May.\n\n" + shown, "tags": []string{"Home", "heat"}, "picture_id": picture}),
			op("note", last, later(3), map[string]any{"body": "Call the roofer"}),
			op("note", other, later(3), map[string]any{"body": "Look at [the boiler](/notes?note=" + from + ")"}),
			op("note_thread", thread, later(4), map[string]any{"note_id": from, "created_by": member, "quote": "in May", "anchor": "somewhere"}),
			op("note_comment", comment, later(4), map[string]any{"note_id": from, "thread_id": thread, "author_id": member, "body": "Or June?"}),
			op("note_field", uuid.NewString(), later(4), map[string]any{"note_id": into, "field_id": nil, "name": "Year", "kind": "short_text", "value": "1932", "sort_key": "a0"}),
			op("note_field", uuid.NewString(), later(4), map[string]any{"note_id": from, "field_id": nil, "name": "Year", "kind": "short_text", "value": "2019", "sort_key": "a0"}),
			op("note_field", linked, later(4), map[string]any{"note_id": other, "field_id": nil, "name": "See", "kind": "link", "value": from, "sort_key": "a0"}),
			op("note_field", uuid.NewString(), later(4), map[string]any{"note_id": from, "field_id": nil, "name": "Maker", "kind": "short_text", "value": "Vaillant", "sort_key": "a1"}),
		)
		before := w.rowFields("note", from)
		must(t, w.svc.MergeNotes(t.Context(), member, w.ws, into, []string{from, last}))

		n := w.rowFields("note", into)
		pictures := w.on(into, "filename")
		if len(pictures) != 1 {
			t.Fatalf("its pictures are %v", pictures)
		}
		own := pictures[0]["id"].(string)
		want := "The house.\n\nSee [Boiler](/notes?note=" + into + ")\n\n# Boiler\n\nYear: 2019\n\nServiced in May.\n\n" + strings.Replace(shown, picture, own, 1) + "\n\n---\n\nCall the roofer"
		if n["body"] != want {
			t.Errorf("it says\n%v\nand not\n%v", n["body"], want)
		}
		if got := string(mustJSON(t, n["tags"])); got != `["home","heat"]` {
			t.Errorf("its tags are %s", got)
		}
		if got := string(mustJSON(t, n["aliases"])); got != `["Boiler"]` || n["picture_id"] != own {
			t.Errorf("its other names are %s, and its picture %v", got, n["picture_id"])
		}
		if fields := w.on(into, "value"); len(fields) != 2 {
			t.Errorf("its fields are %v", fields)
		}
		threads := w.on(into, "quote")
		if len(threads) != 1 || threads[0]["quote"] != "in May" || threads[0]["anchor"] != "" {
			t.Fatalf("its comments are %v", threads)
		}
		if said := w.on(into, "edited_at"); len(said) != 1 || said[0]["thread_id"] != threads[0]["id"] || said[0]["body"] != "Or June?" {
			t.Errorf("the comments say %v", said)
		}
		if got := w.rowFields("note", other)["body"]; got != "Look at [the boiler](/notes?note="+into+")" {
			t.Errorf("the link to it is %v", got)
		}
		if got := w.rowFields("note_field", linked)["value"]; got != into {
			t.Errorf("the field that is a link to it holds %v", got)
		}
		if w.rowFields("note", under)["parent_id"] != into {
			t.Error("the note under it is somewhere else")
		}
		// What went is whole, and in the trash.
		for _, id := range []string{from, last} {
			if w.rowFields("note", id)["deleted_at"] == nil {
				t.Errorf("%s is not in the trash", id)
			}
		}
		if after := w.rowFields("note", from); after["body"] != before["body"] || after["title"] != "Boiler" {
			t.Errorf("what went is %v", after)
		}
	})
}

// A note under one that is merged into it stays, where that one was, and nothing is
// merged that is locked, elsewhere, or not the person's to change.
func TestMergeNotesAround(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		member := w.users["member"]
		sub, elsewhere := w.membersSubnotebook(), w.subnotebook("Trip")
		top, below, locked, away := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("member", op("note", top, later(1), newNote(sub, nil, "Top")), op("note", locked, later(1), newNote(sub, nil, "Locked")), op("note", away, later(1), newNote(elsewhere, nil, "Away")))
		w.all("member", op("note", below, later(1), newNote(sub, top, "Below")), op("note", locked, later(2), map[string]any{"locked_by": member}))
		for what, ids := range map[string][]string{"a locked note": {locked}, "one elsewhere": {away}, "itself": {below}, "one twice": {top, top}, "nothing": nil} {
			if err := w.svc.MergeNotes(t.Context(), member, w.ws, below, ids); err == nil {
				t.Errorf("%s was merged", what)
			}
		}
		if err := w.svc.MergeNotes(t.Context(), w.users["guest"], w.ws, below, []string{top}); err == nil {
			t.Error("a guest merged notes")
		}
		must(t, w.svc.MergeNotes(t.Context(), member, w.ws, below, []string{top}))
		if n := w.rowFields("note", below); n["parent_id"] != nil || n["deleted_at"] != nil || n["body"] != "# Top" {
			t.Errorf("it is %v", n)
		}
	})
}

func TestSplitNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		member := w.users["member"]
		sub := w.membersSubnotebook()
		note, under := uuid.NewString(), uuid.NewString()
		w.all("member", op("note", note, later(1), newNote(sub, nil, "")))
		w.all("member", op("note", under, later(1), newNote(sub, note, "There before")))
		picture, shown := w.attach(note, "beds.png")
		plain := uuid.NewString()
		w.all("member",
			op("note", plain, later(1), newNote(sub, nil, "Plain")),
			op("note", plain, later(2), map[string]any{"body": "No headings."}),
			op("note", note, later(3), map[string]any{"body": "The garden\n\n## Beds\n\nFour of them.\n\n" + shown + "\n\n### Soil\n\nClay.\n\n## See [Plain](/notes?note=" + plain + ")\n\nTools."}))
		threads := map[string]string{"Four of": "", "The garden": "", "": ""}
		for quote := range threads {
			id := uuid.NewString()
			threads[quote] = id
			w.all("member", op("note_thread", id, later(4), map[string]any{"note_id": note, "created_by": member, "quote": quote, "anchor": ""}),
				op("note_comment", uuid.NewString(), later(4), map[string]any{"note_id": note, "thread_id": id, "author_id": member, "body": "On " + quote}))
		}
		if _, err := w.svc.SplitNote(t.Context(), member, w.ws, plain); err == nil {
			t.Error("a note without headings was split")
		}
		ids, err := w.svc.SplitNote(t.Context(), member, w.ws, note)
		must(t, err)
		if len(ids) != 2 {
			t.Fatalf("it became %v", ids)
		}
		if n := w.rowFields("note", note); n["body"] != "The garden" || n["title"] != "The garden" {
			t.Errorf("what stayed is %v", n)
		}
		beds, tools := w.rowFields("note", ids[0]), w.rowFields("note", ids[1])
		pictures := w.on(ids[0], "filename")
		if len(pictures) != 1 || len(w.on(ids[1], "filename")) != 0 || len(w.on(note, "filename")) != 1 {
			t.Fatalf("the pictures are %v", pictures)
		}
		if beds["title"] != "Beds" || beds["parent_id"] != note || beds["body"] != "Four of them.\n\n"+strings.Replace(shown, picture, pictures[0]["id"].(string), 1)+"\n\n### Soil\n\nClay." {
			t.Errorf("the first part is %v", beds)
		}
		// A heading with a link in it is a title, and stays in the text for the link.
		if tools["title"] != "See Plain" || tools["body"] != "## See [Plain](/notes?note="+plain+")\n\nTools." {
			t.Errorf("the second part is %v", tools)
		}
		if tools["sort_key"].(string) <= beds["sort_key"].(string) || beds["sort_key"].(string) <= w.rowFields("note", under)["sort_key"].(string) {
			t.Error("they are out of order")
		}
		went := w.on(ids[0], "quote")
		if len(went) != 1 || went[0]["quote"] != "Four of" || len(w.on(ids[0], "edited_at")) != 1 || len(w.on(note, "quote")) != 2 {
			t.Errorf("the comments that went are %v", went)
		}
		versions, err := w.svc.NoteVersions(t.Context(), member, w.ws, note)
		must(t, err)
		whole := false
		for _, one := range versions {
			whole = whole || strings.Contains(one.Body, "Clay.")
		}
		if !whole {
			t.Error("its history does not have the whole text")
		}
	})
}

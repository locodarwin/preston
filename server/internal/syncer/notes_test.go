package syncer_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func TestNotesKeepTheirShape(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		h, next := hlcAt(now, "a"), hlcAt(now.Add(time.Second), "a")
		subnotebook := w.subnotebook("House")
		a, b, c := uuid.NewString(), uuid.NewString(), uuid.NewString()

		// The top of a subnotebook is a list.
		wantStatus(t, w.push("owner", op("note", a, h, newNote(subnotebook, nil, "Paint")))[0], "applied")
		wantStatus(t, w.push("owner", op("note", c, h, newNote(subnotebook, nil, "Floors")))[0], "applied")
		wantStatus(t, w.push("owner", op("note", b, h, newNote(subnotebook, a, "Colors")))[0], "applied")
		// None goes inside itself.
		wantStatus(t, w.push("owner", op("note", a, next, map[string]any{"parent_id": b}))[0], "rejected")
		wantStatus(t, w.push("owner", op("note", a, next, map[string]any{"parent_id": a}))[0], "rejected")
		// One moves to another parent, to the top, and to the trash.
		wantStatus(t, w.push("owner", op("note", b, next, map[string]any{"parent_id": c}))[0], "applied")
		wantStatus(t, w.push("owner", op("note", b, hlcAt(now.Add(2*time.Second), "a"), map[string]any{"parent_id": nil}))[0], "applied")
		wantStatus(t, w.push("owner", op("note", b, hlcAt(now.Add(2*time.Second), "a"), map[string]any{"deleted_at": now}))[0], "applied")
		// One that says nothing of a place is in its maker's Unfiled, and one
		// that doesn't say who made it isn't made.
		lost := uuid.NewString()
		wantStatus(t, w.push("owner", op("note", lost, h, map[string]any{"title": "Lost", "sort_key": "a0", "created_by": w.users["owner"]}))[0], "applied")
		if got := w.rowFields("note", lost); got["unfiled_by"] != w.users["owner"] || got["subnotebook_id"] != nil {
			t.Errorf("a note with no place: %v", got)
		}
		wantStatus(t, w.push("owner", op("note", uuid.NewString(), h, map[string]any{"title": "Lost", "sort_key": "a0"}))[0], "rejected")
		wantRefused(t, "a note made in another's name", w.push("owner", op("note", uuid.NewString(), h, map[string]any{"title": "Lost", "sort_key": "a0", "created_by": w.users["member"]}))[0], "")
	})
}

func TestANotesBodyIsALiveDocument(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		subnotebook := w.subnotebook("House")
		main := topNote(subnotebook)
		w.push("owner", op("note", main, hlcAt(now, "a"), newNote(subnotebook, nil, "")))
		u := edit(t, 60, "## Hallway\n\nPale Oak, eggshell.")
		wantStatus(t, w.push("owner", op("note_update", uuid.NewString(), hlcAt(now, "a"), map[string]any{"note_id": main, "data": encode(u), "deleted_at": nil}))[0], "applied")
		if body := w.rowFields("note", main)["body"]; body != "## Hallway\n\nPale Oak, eggshell." {
			t.Fatalf("body = %v", body)
		}
		// A body written through REST becomes a row of the document.
		w.mustWrite("owner", syncer.Write{Entity: "note", ID: main, Mode: syncer.Update, Fields: fields(map[string]any{"body": "## Hallway\n\nRepose Gray."})})
		if n := w.count("note_updates", "note_id = ?", main); n != 2 {
			t.Fatalf("%d rows", n)
		}
		// Presence goes by who may see the note.
		_, seen, err := w.svc.SeesDoc(context.Background(), w.users["member"], w.ws, "note:"+main)
		if err != nil || !seen {
			t.Fatalf("a member cannot see the note: %v", err)
		}
	})
}

func TestGuestsSeeTheNotesOfTheirSubnotebooksOnly(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		h := hlcAt(now, "a")
		shared := w.subnotebook("Shared")
		hidden := w.subnotebook("Hidden")
		w.share(shared, true)
		for _, p := range []string{shared, hidden} {
			w.push("owner", op("note", topNote(p), h, newNote(p, nil, "")))
		}
		home := topNote(w.ws)
		w.all("owner", op("note", home, h, newNote(nil, nil, "")))
		snap, err := w.svc.Bootstrap(context.Background(), w.users["guest"], w.ws)
		must(t, err)
		var notes []string
		for _, r := range snap.Rows {
			if r.Entity == "note" {
				notes = append(notes, r.ID)
			}
		}
		if len(notes) != 1 || notes[0] != topNote(shared) {
			t.Fatalf("the guest sees notes %v", notes)
		}
		// The guest writes in the shared subnotebook's notes, and what they write for another is their own.
		wantStatus(t, w.push("guest", op("note", uuid.NewString(), h, newNote(shared, topNote(shared), "Mine")))[0], "applied")
		if got := w.takes("guest", op("note", uuid.NewString(), h, newNote(hidden, topNote(hidden), "Sneaky"))); got["subnotebook_id"] != nil || got["unfiled_by"] != w.users["guest"] {
			t.Errorf("a guest's note for a hidden subnotebook is in %v", got)
		}
		if _, seen, _ := w.svc.SeesDoc(context.Background(), w.users["guest"], w.ws, "note:"+home); seen {
			t.Fatal("the guest can open a note of the owner's own")
		}
	})
}

func TestDeletedNotesAreInTheTrash(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		subnotebook := w.subnotebook("House")
		main := topNote(subnotebook)
		a := uuid.NewString()
		w.push("owner", op("note", main, hlcAt(now, "a"), newNote(subnotebook, nil, "")), op("note", a, hlcAt(now, "a"), newNote(subnotebook, main, "Old plans")))
		w.push("owner", op("note", a, hlcAt(now.Add(time.Second), "a"), map[string]any{"deleted_at": now}))
		trash, err := w.svc.Trash(context.Background(), w.users["owner"], w.ws)
		must(t, err)
		found := false
		for _, r := range trash {
			found = found || (r.Entity == "note" && r.ID == a)
		}
		if !found {
			t.Fatal("the deleted note is not in the trash")
		}
	})
}

// A note says who last changed it: its title, its text or a field of it. Only a change of
// that person is told to devices, and nobody else can set it.
func TestWhoLastChangedANote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newTree(t, d)
		s.gives("member", s.subnotebook, "editor")
		owner, member := s.users["owner"], s.users["member"]
		by := func(what, note, want string) {
			t.Helper()
			if got := s.rowFields("note", note)["changed_by"]; got != want {
				t.Errorf("%s: %v, want %v", what, got, want)
			}
			// What a device was told comes to the same.
			var told any
			for _, c := range s.changes("owner", 0) {
				if v, ok := c.Fields["changed_by"]; ok && c.ID == note {
					told = v
				}
			}
			if told != want {
				t.Errorf("%s: devices were told %v, want %v", what, told, want)
			}
		}
		at := func(note string) any {
			t.Helper()
			var at time.Time
			must(t, d.QueryRow("SELECT updated_at FROM notes WHERE id = '"+note+"'").Scan(&at))
			return at.UTC()
		}
		by("made", s.note, owner)
		s.all("member", op("note", s.note, s.at(5, "b"), map[string]any{"title": "Korrin Vale"}))
		by("a title", s.note, member)
		before := s.seq()
		s.all("member", op("note", s.note, s.at(6, "b"), map[string]any{"title": "Korrin V."}))
		for _, c := range s.changes("owner", before) {
			if _, ok := c.Fields["changed_by"]; ok {
				t.Error("it was told again, though it is the same person")
			}
		}
		s.all("owner", op("note_update", uuid.NewString(), s.at(7, "a"), typed(t, s.note, 77, "More of it.")))
		by("text", s.note, owner)
		was := at(s.note)
		s.all("member", op("note_field", s.field, s.at(60, "b"), map[string]any{"value": "The rock"}))
		by("a field", s.note, member)
		if is := at(s.note); is != was {
			t.Errorf("a field moved the note's time from %v to %v", was, is)
		}
		// An older edit that comes late changes what it is newest on, but is not the last one.
		s.all("owner", op("note", s.note, s.at(8, "a"), map[string]any{"aliases": list{"Kor"}}))
		by("an older edit", s.note, member)
		if res := s.push("member", op("note", s.under, s.at(9, "b"), map[string]any{"changed_by": owner})); res[0].Status != "rejected" {
			t.Errorf("someone says themselves who changed a note: %+v", res)
		}
		by("untouched", s.under, owner)
	})
}

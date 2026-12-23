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

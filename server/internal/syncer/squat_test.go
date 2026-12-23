package syncer_test

import (
	"context"
	"testing"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/ids"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// IDs are one space for every notebook, and some are worked out from
// others. Someone who knows a notebook's IDs (a guest, someone who left)
// cannot take those of its rows to come in a notebook of their own, which
// would keep the real rows from ever being made: a note's field, a file on a
// note, a word in a list.
func TestWorkedOutIDsCannotBeTakenFromElsewhere(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		victim, attacker := newWorld(t, d), newWorld(t, d)
		subnotebook, mine := victim.subnotebook("Garden"), attacker.subnotebook("Mine")
		main := topNote(subnotebook)
		home := syncer.NoteFieldID(main, "home")
		word := syncer.WordID(victim.ws, subnotebook, "Thaw")
		file := func(w *world, key string) string {
			t.Helper()
			up, err := w.svc.CreateFile(ctx, w.users["owner"], w.ws, syncer.NewFile{Name: key + ".pdf", Mime: "application/pdf", StorageKey: key, Size: 1}, syncer.Limits{})
			must(t, err)
			return up.File.ID
		}
		wantStatus(t, attacker.push("owner", op("note", topNote(mine), later(3), newNote(mine, nil, "")))[0], "applied")
		plan := file(victim, "plan")
		pair := syncer.PairID(main, plan)

		taking := map[string]syncer.Op{
			"a field's ID":                  op("note_field", home, later(4), fieldOn(topNote(mine), "home", "Home", "short_text", "")),
			"a field's ID, for real":        op("note_field", home, later(4), fieldOn(main, "home", "Home", "short_text", "")),
			"a field's ID as a note":        op("note", home, later(4), newNote(mine, nil, "Squat")),
			"a field's ID as a subnotebook": op("subnotebook", home, later(4), newSubnotebook("Squat")),
			"a word":                        op("dictionary_word", word, later(4), map[string]any{"word": "Thaw", "subnotebook_id": mine}),
			"a word's ID as a template":     op("note_template", word, later(4), map[string]any{"name": "Squat", "sort_key": "a0"}),
			"a word's ID as a note's field": op("note_field", word, later(4), map[string]any{"note_id": topNote(mine), "name": "Home", "kind": "link", "sort_key": "a0"}),
			"a pair's ID as a note":         op("note", pair, later(4), newNote(mine, nil, "Squat")),
			"a pair's ID as a folder":       op("folder", pair, later(4), attacker.newFolder("owner", mine, "Squat")),
		}
		for what, o := range taking {
			if res := attacker.push("owner", o)[0]; res.Status != "rejected" {
				t.Errorf("taking %s from another notebook: %s", what, res.Status)
			}
		}
		// Nor through REST, which lets a caller choose an ID.
		for what, wr := range map[string]syncer.Write{
			"a field's ID": {Entity: "note", ID: home, Mode: syncer.Create, Fields: fields(map[string]any{"subnotebook_id": mine})},
			"a pair's ID":  {Entity: "note", ID: pair, Mode: syncer.Create, Fields: fields(map[string]any{"subnotebook_id": mine})},
		} {
			_, _, err := attacker.write("owner", wr)
			if apperr.KindOf(err) != apperr.Invalid {
				t.Errorf("taking %s through REST: %v", what, err)
			}
		}
		// A note of the attacker's own whose XOR with a file of theirs is the
		// victim's pair, as pair IDs once were elsewhere: their pair's row is
		// another row.
		ownMain, ownFile := topNote(mine), file(attacker, "own")
		wantStatus(t, attacker.push("owner", op("note_file", pair, later(5), map[string]any{"note_id": ownMain, "file_id": ownFile, "added_by": attacker.users["owner"]}))[0], "rejected")

		// The victim makes every one of them.
		for _, m := range []struct {
			what string
			op   syncer.Op
		}{
			{"a word", op("dictionary_word", word, later(7), map[string]any{"word": "Thaw", "subnotebook_id": subnotebook})},
			{"a note", op("note", main, later(7), newNote(subnotebook, nil, "Garden"))},
			{"its field", op("note_field", home, later(8), fieldOn(main, "home", "Home", "short_text", "Here"))},
			{"a file on the note", op("note_file", pair, later(8), map[string]any{"note_id": main, "file_id": plan, "added_by": victim.users["owner"]})},
		} {
			if res := victim.push("owner", m.op)[0]; res.Status != "applied" {
				t.Errorf("making %s: %s (%s)", m.what, res.Status, res.Message)
			}
		}
	})
}

// Rows made through REST with an Idempotency-Key have hashed IDs, which
// are theirs: they are changed, linked to and put in one another like any.
func TestRowsMadeThroughRESTHaveIDsOfTheirOwn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		create := func(entity, key string, values map[string]any) string {
			t.Helper()
			id := w.mustWrite("owner", syncer.Write{Entity: entity, Mode: syncer.Create, Key: key, Fields: fields(values)}).ID
			if !ids.IsHashed(id) {
				t.Fatalf("the %s made through REST has ID %s, not a hashed one", entity, id)
			}
			return id
		}
		subnotebook := create("subnotebook", "b", map[string]any{"name": "Garden"})
		above := create("note", "c", map[string]any{"subnotebook_id": subnotebook, "title": "One"})
		below := create("note", "d", map[string]any{"subnotebook_id": subnotebook, "parent_id": above, "body": "After [One](/?note=" + above + ")."})
		wantStatus(t, w.push("member", op("note", above, later(5), map[string]any{"title": "Seeds"}))[0], "applied")
		if got := w.rowFields("note", below); got["parent_id"] != above || got["body"] != "After [Seeds](/?note="+above+")." {
			t.Fatalf("the note below: %v", got)
		}
	})
}

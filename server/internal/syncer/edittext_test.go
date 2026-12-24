package syncer_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// An agent changes part of a note while someone types in it, in the same line even, on a
// device that has not sent its words yet: nobody's are lost.
func TestAnAgentAndAPersonWriteInOneNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		sub := w.membersSubnotebook()
		note := w.note(sub, "Boards").ID
		first := edit(t, 11, "Buy cedar boards today.\n\n- screws\n- glue")
		w.all("owner", op("note_update", uuid.NewString(), later(1), noteRow(note, first)))
		change := func(e syncer.TextEdit) string {
			t.Helper()
			rec, err := w.svc.EditText(t.Context(), w.users["member"], w.ws, note, e)
			must(t, err)
			return rec.Fields["body"].(string)
		}
		// Typed before the agent wrote, and sent after.
		typed := edit(t, 11, "Buy cedar boards today. Ask Ann.\n\n- screws (40)\n- glue", first)
		if got := change(syncer.TextEdit{Find: "cedar", Replace: "oak"}); !strings.HasPrefix(got, "Buy oak boards today.") {
			t.Fatalf("the agent wrote %q", got)
		}
		change(syncer.TextEdit{Append: "- nails", Key: "once"})
		change(syncer.TextEdit{Append: "- nails", Key: "once"})
		w.all("owner", op("note_update", uuid.NewString(), later(2), noteRow(note, typed)))
		want := "Buy oak boards today. Ask Ann.\n\n- screws (40)\n- glue\n- nails"
		if got := w.rowFields("note", note)["body"]; got != want {
			t.Errorf("together: %q, want %q", got, want)
		}

		for name, e := range map[string]syncer.TextEdit{"not there": {Find: "cedar"}, "more than one": {Find: "- "}} {
			_, err := w.svc.EditText(t.Context(), w.users["member"], w.ws, note, e)
			if apperr.KindOf(err) != apperr.Conflict {
				t.Errorf("%s: %v", name, err)
			}
		}
		if got := change(syncer.TextEdit{Find: "- ", Replace: "1. ", All: true}); strings.Count(got, "1. ") != 3 {
			t.Errorf("all of them: %q", got)
		}
		if _, err := w.svc.EditText(t.Context(), w.users["guest"], w.ws, note, syncer.TextEdit{Append: "Hi"}); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("a guest wrote in it: %v", err)
		}
	})
}

func TestANoteFromATemplateHasAllOfIt(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		sub := w.membersSubnotebook()
		template := w.mustWrite("owner", syncer.Write{Entity: "note_template", Mode: syncer.Create, Fields: fields(map[string]any{
			"name": "Recipe", "body": "## Steps", "tags": []string{"recipe"},
			"fields": []any{map[string]any{"id": "serves", "name": "Serves", "kind": "number"}, map[string]any{"id": "from", "name": "From", "kind": "short_text"}},
		})}).ID
		rec, made, err := w.svc.NoteFromTemplate(t.Context(), w.users["member"], w.ws, template, fields(map[string]any{"title": "Soup", "subnotebook_id": sub}), "")
		must(t, err)
		if !made || rec.Fields["body"] != "## Steps" || !strings.Contains(w.tagsOn(rec.ID), "recipe") || rec.Fields["template_id"] != template {
			t.Errorf("made %v %v", made, rec.Fields)
		}
		if n := w.count("note_fields", "note_id = ? AND deleted_at IS NULL", rec.ID); n != 2 {
			t.Errorf("it has %d fields", n)
		}
		if f := w.rowFields("note_field", syncer.NoteFieldID(rec.ID, "serves")); f["name"] != "Serves" || f["kind"] != "number" {
			t.Errorf("the field is %v", f)
		}
		if _, _, err := w.svc.NoteFromTemplate(t.Context(), w.users["guest"], w.ws, template, nil, ""); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("a guest made one: %v", err)
		}

		day, made, err := w.svc.DayNote(t.Context(), w.users["owner"], w.ws, aDay, template)
		must(t, err)
		again, more, err := w.svc.DayNote(t.Context(), w.users["owner"], w.ws, aDay, "")
		must(t, err)
		if !made || more || day.ID != again.ID || again.Fields["body"] != "## Steps" {
			t.Errorf("a day: %v %v, %s and %s", made, more, day.ID, again.ID)
		}
		if _, made, err := w.svc.DayNote(t.Context(), w.users["member"], w.ws, aDay, "gone"); err != nil || !made {
			t.Errorf("a day whose template is gone: %v %v", made, err)
		}
	})
}

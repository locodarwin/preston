package syncer_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// A title or a name is one line: it goes into email as it is.
func TestOneLineFieldsHoldNoLineBreaks(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		subnotebook := w.subnotebook("Garden")
		note, template := uuid.NewString(), uuid.NewString()
		for _, res := range w.push("owner", op("note", note, later(0), newNote(subnotebook, nil, "Plan the beds")), op("note_template", template, later(0), map[string]any{"name": "Ship", "sort_key": "a0"})) {
			wantStatus(t, res, "applied")
		}
		for _, text := range []string{"Plan\r.\r\nMAIL FROM:<x@example.net>", "Plan\rthe beds", "Plan\nthe beds"} {
			for _, o := range []syncer.Op{
				op("note", uuid.NewString(), later(1), newNote(subnotebook, nil, text)),
				op("note", note, later(1), map[string]any{"title": text}),
				op("subnotebook", subnotebook, later(1), map[string]any{"name": text}),
				op("note_template", template, later(1), map[string]any{"name": text}),
				op("folder", uuid.NewString(), later(1), w.newFolder("owner", subnotebook, text)),
			} {
				res := w.push("owner", o)[0]
				if res.Status != "rejected" || !strings.Contains(res.Message, "one line") {
					t.Errorf("a %s of %s: %s (%s)", o.Entity, o.Fields, res.Status, res.Message)
				}
			}
		}
		// A description is of as many lines as it likes.
		wantStatus(t, w.push("owner", op("subnotebook", subnotebook, later(2), map[string]any{"description": "One.\nTwo."}))[0], "applied")
	})
}

// Postgres refuses a NUL in text, so sync refuses one in any text field,
// on SQLite too, which would take it, and none gets by in a document's
// text.
func TestTextHoldsNoNULs(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		subnotebook := w.subnotebook("Garden")
		main, drawing := topNote(subnotebook), uuid.NewString()
		note := w.note(subnotebook, "Plan the beds")
		for _, res := range w.push("owner",
			op("note", main, later(0), newNote(subnotebook, nil, "")),
			op("note_drawing", drawing, later(1), map[string]any{"note_id": main, "made_by": w.users["owner"]}),
		) {
			wantStatus(t, res, "applied")
		}
		const nul = "Dig\x00 first"
		whole := newNote(subnotebook, nil, "Whole")
		whole["body"] = nul
		for what, o := range map[string]syncer.Op{
			"a note's title":              op("note", note.ID, later(5), map[string]any{"title": nul}),
			"a note's body":               op("note", note.ID, later(5), map[string]any{"body": nul}),
			"a new note's body":           op("note", uuid.NewString(), later(5), whole),
			"a subnotebook's name":        op("subnotebook", subnotebook, later(5), map[string]any{"name": nul}),
			"a subnotebook's description": op("subnotebook", subnotebook, later(5), map[string]any{"description": nul}),
			"a drawing's words":           op("drawing_shape", uuid.NewString(), later(5), shapeRow(main, drawing, "rect", map[string]any{"text": nul})),
			"a field without a rule":      op("note_thread", uuid.NewString(), later(5), map[string]any{"note_id": main, "created_by": w.users["owner"], "quote": nul}),
		} {
			res := w.push("owner", o)[0]
			if res.Status != "rejected" || !strings.Contains(res.Message, "NUL") {
				t.Errorf("%s: %s (%s)", what, res.Status, res.Message)
			}
		}
		// JSON is kept escaped, where a NUL is six ordinary characters.
		theme := themeBody("Harbor")
		theme["name"] = nul
		wantStatus(t, w.push("owner", op("notebook_theme", uuid.NewString(), later(6), themeRow("Harbor", theme)))[0], "applied")
		// A document's text is written out by the server, without them.
		u, err := ydoc.Replace(nil, &ydoc.Node{Type: "doc", Content: []*ydoc.Node{{Type: "paragraph", Content: []*ydoc.Node{{Type: "text", Text: nul}}}}}, 77)
		must(t, err)
		res := w.push("owner", op("note_update", uuid.NewString(), later(7), noteRow(note.ID, u)))[0]
		if body, _ := w.rowFields("note", note.ID)["body"].(string); strings.Contains(body, "\x00") {
			t.Errorf("a document put a NUL in the body (%s: %s)", res.Status, res.Message)
		}
	})
}

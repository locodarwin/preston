package syncer_test

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func shapeRow(note, drawing, kind string, extra map[string]any) map[string]any {
	row := map[string]any{
		"note_id": note, "drawing_id": drawing, "kind": kind,
		"box": map[string]any{"x": -40, "y": 16.5, "w": 160, "h": 72}, "sort_key": "a0",
	}
	for k, v := range extra {
		row[k] = v
	}
	return row
}

func TestDrawingsKeepToTheirNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		subnotebook, note := uuid.NewString(), uuid.NewString()
		other := uuid.NewString()
		main := topNote(subnotebook)
		for _, r := range w.push("owner", op("subnotebook", subnotebook, later(0), newSubnotebook("Garden")),
			op("note", main, later(1), newNote(subnotebook, nil, "Garden")),
			op("note", note, later(2), newNote(subnotebook, main, "Plan")),
			op("note", other, later(2), newNote(subnotebook, main, "Other"))) {
			wantStatus(t, r, "applied")
		}
		drawing, box, arrow, group := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
		for _, r := range w.push("member",
			op("note_drawing", drawing, later(3), map[string]any{"note_id": note, "name": "Flow", "made_by": w.users["member"]}),
			op("drawing_shape", box, later(4), shapeRow(note, drawing, "rect", map[string]any{"text": "Start"})),
			op("drawing_shape", arrow, later(5), shapeRow(note, drawing, "arrow", map[string]any{
				"from_id": box, "points": []any{[]any{0, 0}, []any{40, -12.5}}, "style": map[string]any{"route": "curved", "end": "arrow"},
			})),
			op("drawing_shape", group, later(5), shapeRow(note, drawing, "group", map[string]any{"style": map[string]any{"name": "Barrel and pump", "hidden": true, "in": uuid.NewString()}})),
			op("drawing_shape", uuid.NewString(), later(5), shapeRow(note, drawing, "path", map[string]any{
				"points": []any{[]any{1}, []any{0, 0}, []any{40, 12.5, 30, 10, 50, 15}},
				"style": map[string]any{
					"in": group, "fill": "#1f6b4c80", "stroke": "3", "turn": -45.5, "opacity": 0.25, "width": 4, "frame": []any{40, 12.5},
					"dashes": []any{2, 0.5}, "cap": "round", "join": "bevel", "rule": "evenodd", "flipX": true, "from a newer app": map[string]any{"a": 1},
				},
			})),
			op("drawing_shape", uuid.NewString(), later(5), shapeRow(note, drawing, "star", map[string]any{
				"style": map[string]any{"px": 28, "font": "mono", "align": "left", "color": "#ffffff", "radius": 3},
			})),
			// As it may have been written before colors were checked, sent back with a change.
			op("drawing_shape", box, later(6), map[string]any{"style": map[string]any{"fill": "Yellow", "bold": true}})) {
			wantStatus(t, r, "applied")
		}
		refused := map[string]map[string]any{
			"a shape on another note":   shapeRow(other, drawing, "rect", nil),
			"a line to another line":    shapeRow(note, drawing, "line", map[string]any{"to_id": arrow}),
			"a line to itself":          nil,
			"a kind no app draws":       shapeRow(note, drawing, "squiggle", nil),
			"a box out of shape":        shapeRow(note, drawing, "rect", map[string]any{"box": map[string]any{"x": 1, "y": 2}}),
			"a box of negative size":    shapeRow(note, drawing, "rect", map[string]any{"box": map[string]any{"x": 1, "y": 2, "w": -1, "h": 3}}),
			"a style out of shape":      shapeRow(note, drawing, "rect", map[string]any{"style": map[string]any{"route": "zigzag"}}),
			"points that are not pairs": shapeRow(note, drawing, "pen", map[string]any{"points": []any{[]any{1, 2, 3}}}),
			"a pen stroke with handles": shapeRow(note, drawing, "pen", map[string]any{"points": []any{[]any{1, 2, 3, 4, 5, 6}}}),
			"a part that is no part":    shapeRow(note, drawing, "path", map[string]any{"points": []any{[]any{2}, []any{1, 2}}}),
			"a point far away":          shapeRow(note, drawing, "path", map[string]any{"points": []any{[]any{0}, []any{1e300, 2}}}),
			"a line to a group":         shapeRow(note, drawing, "line", map[string]any{"to_id": group}),
		}
		// What the app writes into SVG is a name it knows, a number or a color, never more.
		for name, style := range map[string]map[string]any{
			"an address for a color":   {"fill": "url(https://evil.example/a.svg#b)"},
			"markup for a color":       {"stroke": `red"/><script>`},
			"a half color":             {"color": "#12345"},
			"see-through past all":     {"opacity": 1.5},
			"a width without end":      {"width": 1e308},
			"a turn in words":          {"turn": "90deg"},
			"a font of its own":        {"font": "url(x)"},
			"dashes that go backward":  {"dashes": []any{3, -1}},
			"a frame of one number":    {"frame": []any{3}},
			"a name of two lines":      {"name": "a\nb"},
			"a name without end":       {"name": strings.Repeat("a", 81)},
			"a group that is no ID":    {"in": "../up"},
			"hidden in words":          {"hidden": "yes"},
			"a style larger than room": {"later": strings.Repeat("a", 2_000)},
		} {
			refused[name] = shapeRow(note, drawing, "rect", map[string]any{"style": style})
		}
		for name, row := range refused {
			id := uuid.NewString()
			if row == nil {
				row = shapeRow(note, drawing, "line", map[string]any{"from_id": id})
			}
			res := w.push("member", op("drawing_shape", id, later(6), row))[0]
			if res.Status != "rejected" {
				t.Errorf("%s was %s", name, res.Status)
			}
		}
		// A picture is one of its own note's files.
		file := uuid.NewString()
		_, err := w.svc.CreateAttachment(context.Background(), w.users["owner"], w.ws, syncer.NewAttachment{ID: file, NoteID: other, Filename: "a.png", Mime: "image/png", StorageKey: "k", Size: 1})
		must(t, err)
		res := w.push("member", op("drawing_shape", uuid.NewString(), later(7), shapeRow(note, drawing, "image", map[string]any{"image_id": file})))[0]
		if res.Status != "rejected" || !strings.Contains(res.Message, "note's files") {
			t.Errorf("a picture of another note's file: %s %s", res.Status, res.Message)
		}
		// A guest of the subnotebook draws too, as they comment.
		w.share(subnotebook, true)
		wantStatus(t, w.push("guest", op("drawing_shape", uuid.NewString(), later(8), shapeRow(note, drawing, "sticky", map[string]any{"text": "Hello"})))[0], "applied")
	})
}

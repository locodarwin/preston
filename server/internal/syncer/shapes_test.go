package syncer_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// TestJSONShapes: a kJSON field the app could not read is refused, by
// sync and by REST alike, with a reason naming the part.
func TestJSONShapes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		note := w.mainNote(w.subnotebook("Garden"))
		drawing := w.mustWrite("owner", syncer.Write{Entity: "note_drawing", Mode: syncer.Create, Fields: fields(map[string]any{"note_id": note})})
		shape := w.mustWrite("owner", syncer.Write{Entity: "drawing_shape", Mode: syncer.Create,
			Fields: fields(map[string]any{"note_id": note, "drawing_id": drawing.ID, "kind": "line", "box": map[string]any{"x": 0, "y": 0, "w": 1, "h": 1}})})
		theme := w.mustWrite("owner", syncer.Write{Entity: "notebook_theme", Mode: syncer.Create, Fields: fields(themeRow("Harbor", themeBody("Harbor")))})

		for _, c := range []struct{ entity, id, field, raw, want string }{
			{"drawing_shape", shape.ID, "box", `"x"`, "box"},
			{"drawing_shape", shape.ID, "box", `{"x":1,"y":2,"w":3}`, "box"},
			{"drawing_shape", shape.ID, "box", `{"x":1,"y":2,"w":3,"h":"4"}`, "box"},
			{"drawing_shape", shape.ID, "points", `{}`, "points"},
			{"drawing_shape", shape.ID, "points", `[[1]]`, "points"},
			{"drawing_shape", shape.ID, "style", `[]`, "style"},
			{"drawing_shape", shape.ID, "style", `{"size":"xl"}`, "style"},
			{"drawing_shape", shape.ID, "style", `{"bold":"yes"}`, "style"},
			{"notebook_theme", theme.ID, "body", `[]`, "theme"},
			{"notebook_theme", theme.ID, "body", `null`, "body"},
		} {
			_, _, err := w.write("owner", syncer.Write{Entity: c.entity, ID: c.id, Mode: syncer.Update,
				Fields: map[string]json.RawMessage{c.field: json.RawMessage(c.raw)}})
			wantKind(t, err, apperr.Invalid)
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Errorf("%s %s: %v, want %q", c.field, c.raw, err, c.want)
			}
			res := w.push("owner", syncer.Op{OpID: uuid.NewString(), Entity: c.entity, ID: c.id, HLC: later(0),
				Fields: map[string]json.RawMessage{c.field: json.RawMessage(c.raw)}})[0]
			if res.Status != "rejected" || !strings.Contains(res.Message, c.want) {
				t.Errorf("pushed %s %s: %s %s", c.field, c.raw, res.Status, res.Message)
			}
		}
		// What fits goes in and comes out as the JSON it was, not as text.
		style := `{"bold":true,"dash":"dotted","size":"l"}`
		w.mustWrite("owner", syncer.Write{Entity: "drawing_shape", ID: shape.ID, Mode: syncer.Update,
			Fields: map[string]json.RawMessage{"style": json.RawMessage(style), "points": json.RawMessage(`null`)}})
		if got, _ := json.Marshal(w.rowFields("drawing_shape", shape.ID)["style"]); string(got) != style {
			t.Errorf("the style came back as %s", got)
		}
	})
}

// TestJSONLimitIsCompact: the byte limit counts the JSON as stored, so a
// pretty-printed body that fits once compacted is taken.
func TestJSONLimitIsCompact(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		note := w.mainNote(w.subnotebook("Garden"))
		drawing := w.mustWrite("owner", syncer.Write{Entity: "note_drawing", Mode: syncer.Create, Fields: fields(map[string]any{"note_id": note})})
		points := func(n int) [][2]float64 {
			out := make([][2]float64, n)
			for i := range out {
				out[i] = [2]float64{float64(i) + 1.0/3, -float64(i) - 1.0/3}
			}
			return out
		}
		const limit = 200_000
		write := func(raw []byte) error {
			f := fields(map[string]any{"note_id": note, "drawing_id": drawing.ID, "kind": "pen", "box": map[string]any{"x": 0, "y": 0, "w": 1, "h": 1}})
			f["points"] = raw
			_, _, err := w.write("owner", syncer.Write{Entity: "drawing_shape", Mode: syncer.Create, Fields: f})
			return err
		}
		pretty, err := json.MarshalIndent(points(4_000), "", "        ")
		must(t, err)
		compact, err := json.Marshal(points(4_000))
		must(t, err)
		if len(pretty) <= limit || len(compact) > limit {
			t.Fatalf("pretty %d bytes, compact %d: the case does not straddle the limit", len(pretty), len(compact))
		}
		must(t, write(pretty))
		big, err := json.Marshal(points(5_000))
		must(t, err)
		err = write(big)
		wantKind(t, err, apperr.Invalid)
		if !strings.Contains(err.Error(), "bytes as compact JSON") {
			t.Errorf("refused with %v", err)
		}
	})
}

// TestMovingAFolderLeavesWhatItHoldsEditable: a folder moved to another
// subnotebook by REST, the folder in it can still be renamed where it is, and
// then moved after it.
func TestMovingAFolderLeavesWhatItHoldsEditable(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		home, work, third := w.subnotebook("Home"), w.subnotebook("Work"), w.subnotebook("Third")
		folder := func(name, subnotebook string, parent any) *syncer.Record {
			return w.mustWrite("owner", syncer.Write{Entity: "folder", Mode: syncer.Create,
				Fields: fields(map[string]any{"name": name, "subnotebook_id": subnotebook, "parent_id": parent})})
		}
		parent := folder("Research", home, nil)
		sub := folder("Maps", home, parent.ID)
		w.mustWrite("owner", syncer.Write{Entity: "folder", ID: parent.ID, Mode: syncer.Update, Fields: fields(map[string]any{"subnotebook_id": work})})
		// The app renames the folder in it where it is.
		wantStatus(t, w.push("member", op("folder", sub.ID, later(10), map[string]any{"name": "Old maps"}))[0], "applied")
		// Moving it elsewhere than its parent is still refused...
		_, _, err := w.write("owner", syncer.Write{Entity: "folder", ID: sub.ID, Mode: syncer.Update, Fields: fields(map[string]any{"subnotebook_id": third})})
		wantKind(t, err, apperr.Invalid)
		// ...and moving it after its parent is taken.
		w.mustWrite("owner", syncer.Write{Entity: "folder", ID: sub.ID, Mode: syncer.Update, Fields: fields(map[string]any{"subnotebook_id": work})})
		// A new parent in another subnotebook is refused.
		_, _, err = w.write("owner", syncer.Write{Entity: "folder", ID: sub.ID, Mode: syncer.Update, Fields: fields(map[string]any{"parent_id": folder("Elsewhere", home, nil).ID})})
		wantKind(t, err, apperr.Invalid)
	})
}

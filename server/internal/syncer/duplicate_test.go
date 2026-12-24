package syncer_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func TestDuplicateNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		ctx := t.Context()
		sub := w.membersSubnotebook()
		top, below, away := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("member", op("note", top, later(1), newNote(sub, nil, "Trip")))
		w.all("member", op("note", below, later(1), newNote(sub, top, "Packing")), op("note", away, later(1), newNote(sub, top, "Old list")))
		file, err := w.svc.CreateAttachment(ctx, w.users["member"], w.ws, syncer.NewAttachment{ID: uuid.NewString(), NoteID: top, Filename: "map.png", Mime: "image/png", Size: 3, StorageKey: "ab/cd"})
		must(t, err)
		drawing, shape, field := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("member",
			op("note_drawing", drawing, later(2), map[string]any{"note_id": top, "name": "Route", "made_by": w.users["member"]}),
			op("drawing_shape", shape, later(2), map[string]any{"note_id": top, "drawing_id": drawing, "kind": "rect", "box": map[string]any{"x": 1, "y": 1, "w": 5, "h": 5}, "sort_key": "a0", "text": "Here"}),
			op("note_field", field, later(2), map[string]any{"note_id": top, "field_id": nil, "name": "Budget", "kind": "short_text", "value": "200", "sort_key": "a0"}),
			op("note", away, later(2), map[string]any{"archived_at": "2026-12-01T00:00:00Z"}),
		)
		body := "See ![map.png](/api/v1/notebooks/" + w.ws + "/attachments/" + file.ID + "/file) and [Packing](/notes?note=" + below + ").\n\n<!-- preston:drawing " + drawing + " -->"
		w.all("member", op("note", top, later(3), map[string]any{"body": body, "tags": []string{"travel"}, "picture_id": file.ID, "icon": "plane", "pinned_at": "2026-12-01T00:00:00Z", "locked_by": w.users["member"]}))

		id, err := w.svc.DuplicateNote(ctx, w.users["member"], w.ws, top, "a5")
		must(t, err)
		n := w.rowFields("note", id)
		if n["title"] != "Trip copy" || n["sort_key"] != "a5" || n["icon"] != "plane" || n["pinned_at"] != nil || n["locked_by"] != nil || !strings.Contains(string(mustJSON(t, n["tags"])), "travel") {
			t.Errorf("the copy is %v", n)
		}
		got := map[string]map[string]any{}
		for rid, r := range w.sees("member") {
			if r["note_id"] == id || r["parent_id"] == id {
				kind := "note"
				for _, k := range []string{"filename", "box", "snap", "value", "data"} {
					if _, ok := r[k]; ok {
						kind = k
					}
				}
				r["id"] = rid
				got[kind] = r
			}
		}
		if got["note"]["title"] != "Packing" || got["filename"]["storage_key"] != "ab/cd" || got["value"]["value"] != "200" || got["box"]["drawing_id"] != got["snap"]["id"] || got["box"]["text"] != "Here" {
			t.Fatalf("on the copy: %v", got)
		}
		text, _ := n["body"].(string)
		for _, was := range []string{file.ID, below, drawing} {
			if strings.Contains(text, was) {
				t.Errorf("the copy's text still names %s: %s", was, text)
			}
		}
		for _, is := range []any{got["filename"]["id"], got["note"]["id"], got["snap"]["id"]} {
			if !strings.Contains(text, is.(string)) {
				t.Errorf("the copy's text does not name %s: %s", is, text)
			}
		}
		if n["picture_id"] != got["filename"]["id"] {
			t.Errorf("its picture is %v", n["picture_id"])
		}
		if was := w.rowFields("note", top); was["title"] != "Trip" || was["body"] != body {
			t.Errorf("the note itself became %v", was)
		}
		for role, note := range map[string]string{"guest": top, "member": uuid.NewString()} {
			if _, err := w.svc.DuplicateNote(ctx, w.users[role], w.ws, note, ""); err == nil {
				t.Errorf("%s copied %s", role, note)
			}
		}
	})
}

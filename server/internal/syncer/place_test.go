package syncer_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func deletedNow() map[string]any {
	return map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}
}

// takes pushes an op a device made and pulls, merging as a device does, and
// returns the row as the device then has it.
func (w *world) takes(role string, o syncer.Op) map[string]any {
	w.t.Helper()
	ctx := context.Background()
	mine, clocks := map[string]any{}, map[string]string{}
	if row, ok := w.snapshotOf(role, o.Entity, o.ID); ok {
		mine, clocks = row.Fields, row.Clocks
	}
	for name, raw := range o.Fields {
		var val any
		must(w.t, json.Unmarshal(raw, &val))
		mine[name], clocks[name] = val, o.HLC
	}
	seq, err := w.st.GetChangeSeq(ctx, w.ws)
	must(w.t, err)
	wantStatus(w.t, w.push(role, o)[0], "applied")
	changes, err := w.svc.Pull(ctx, w.users[role], w.ws, seq)
	must(w.t, err)
	for _, c := range changes.Changes {
		for name, val := range c.Fields {
			if c.ID == o.ID && c.Clocks[name] > clocks[name] {
				mine[name], clocks[name] = val, c.Clocks[name]
			}
		}
	}
	return mine
}

func (w *world) snapshotOf(role, entity, id string) (syncer.Row, bool) {
	w.t.Helper()
	snap, err := w.svc.Bootstrap(context.Background(), w.users[role], w.ws)
	must(w.t, err)
	for _, r := range snap.Rows {
		if r.Entity == entity && r.ID == id {
			return r, true
		}
	}
	return syncer.Row{}, false
}

// A note added offline under one that has moved deeper, or is gone, is
// made with its text, as deep as there is room above it, or at the top. The
// device takes the place it was given.
func TestANoteMadeOfflineUnderOneThatMovedFindsRoom(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.subnotebook("House")
		chain := w.chain(p, 64)
		wantStatus(t, w.push("owner", op("note", chain[0], later(6), map[string]any{"parent_id": w.note(p, "Volume").ID}))[0], "applied")
		under := func(what, parent string, want any) {
			t.Helper()
			s := uuid.NewString()
			if got := w.takes("member", op("note", s, later(7), newNote(p, parent, "Late"))); got["parent_id"] != want {
				t.Errorf("%s: the device has it in %v, want %v", what, got["parent_id"], want)
			}
			wantStatus(t, w.push("member", op("note_update", uuid.NewString(), later(8), noteRow(s, edit(t, 11, "A week of writing."))))[0], "applied")
			if got := w.rowFields("note", s); got["parent_id"] != want || got["body"] != "A week of writing." {
				t.Errorf("%s: %v, want it in %v", what, got, want)
			}
		}
		// The volume and 63 of the chain are above the deepest it can be.
		under("under a note now too deep", chain[63], chain[62])
		under("under a note that is gone", uuid.NewString(), nil)
		checkTree(t, w)

		_, _, err := w.write("member", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(newNote(p, chain[63], "By script"))})
		wantKind(t, err, apperr.Invalid)
	})
}

// The same for a note and a folder: a note goes to the top of its subnotebook, and
// a folder to the top of its subnotebook's files.
func TestANoteAndAFolderMadeOfflineFindRoom(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p, other := w.subnotebook("House"), w.subnotebook("Other")
		main := w.mainNote(p)
		note := uuid.NewString()
		if got := w.takes("member", op("note", note, later(1), newNote(p, uuid.NewString(), "Notes"))); got["parent_id"] != nil {
			t.Errorf("a note under one that is gone: the device has it in %v, want the top", got["parent_id"])
		}
		wantStatus(t, w.push("member", op("note_update", uuid.NewString(), later(2), noteRow(note, edit(t, 11, "A week of notes."))))[0], "applied")
		if got := w.rowFields("note", note); got["parent_id"] != nil || got["subnotebook_id"] != p || got["body"] != "A week of notes." {
			t.Errorf("a note under one that is gone: %v", got)
		}
		// As deep as notes go, and one more.
		deep := []string{main}
		for range 64 {
			id := uuid.NewString()
			wantStatus(t, w.push("owner", op("note", id, later(1), newNote(p, deep[len(deep)-1], "Deep")))[0], "applied")
			deep = append(deep, id)
		}
		if got := w.takes("member", op("note", uuid.NewString(), later(3), newNote(p, deep[64], "Deeper"))); got["parent_id"] != deep[63] {
			t.Errorf("a note past the depth is in %v, want %v", got["parent_id"], deep[63])
		}

		folder := func(what, parent string, want any) {
			t.Helper()
			if got := w.takes("member", op("folder", uuid.NewString(), later(3), merge(w.newFolder("member", p, "Maps"), map[string]any{"parent_id": parent}))); got["parent_id"] != want {
				t.Errorf("%s: the device has it in %v, want %v", what, got["parent_id"], want)
			}
		}
		moved := uuid.NewString()
		wantStatus(t, w.push("owner", op("folder", moved, later(0), w.newFolder("owner", p, "Research")))[0], "applied")
		wantStatus(t, w.push("owner", op("folder", moved, later(1), map[string]any{"subnotebook_id": other}))[0], "applied")
		folder("in a folder that is gone", uuid.NewString(), nil)
		folder("in a folder now in another subnotebook's files", moved, nil)
		at := ""
		var folders []string
		for range 33 {
			id := uuid.NewString()
			f := w.newFolder("owner", p, "Deep")
			if at != "" {
				f["parent_id"] = at
			}
			wantStatus(t, w.push("owner", op("folder", id, later(1), f))[0], "applied")
			at, folders = id, append(folders, id)
		}
		folder("in a folder too deep", folders[32], folders[31])
	})
}

// A move made offline that can no longer be made leaves the row where it
// was, on the device too, and what was written with it is kept. A move that
// is only that is refused, so whoever made it hears.
func TestAMoveThatCannotBeMadeLeavesTheRestOfTheEdit(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.subnotebook("House")
		w.mainNote(p)
		for entity, row := range map[string]func(parent any) map[string]any{
			"note": func(parent any) map[string]any {
				return newNote(p, parent, "Old")
			},
			"folder": func(parent any) map[string]any {
				return merge(w.newFolder("owner", p, "Old"), map[string]any{"parent_id": parent})
			},
		} {
			title := "title"
			if entity == "folder" {
				title = "name"
			}
			top, id := uuid.NewString(), uuid.NewString()
			for _, res := range w.push("owner", op(entity, top, later(0), row(nil)), op(entity, id, later(0), row(top))) {
				wantStatus(t, res, "applied")
			}
			gone := uuid.NewString()
			got := w.takes("member", op(entity, id, later(1), map[string]any{"parent_id": gone, title: "New"}))
			if got["parent_id"] != top || w.rowFields(entity, id)["parent_id"] != top || w.rowFields(entity, id)[title] != "New" {
				t.Errorf("a %s moved into one that is gone: the device has it in %v, the server %v; want it still in %s, renamed", entity, got["parent_id"], w.rowFields(entity, id), top)
			}
			got = w.takes("member", op(entity, top, later(2), map[string]any{"parent_id": id, title: "Newer"}))
			if was := row(nil)["parent_id"]; got["parent_id"] != was || w.rowFields(entity, top)["parent_id"] != was || w.rowFields(entity, top)[title] != "Newer" {
				t.Errorf("a %s moved into one inside it: the device has it in %v, the server %v; want it still in %v, renamed", entity, got["parent_id"], w.rowFields(entity, top), was)
			}
			wantRefused(t, "a move alone", w.push("member", op(entity, id, later(3), map[string]any{"parent_id": gone}))[0], "does not exist")
		}
		checkTree(t, w)
	})
}

// Typing for a note that is gone cannot be placed; its refusal
// is one the app offers the text back for.
func TestTypingForWhatIsGoneIsOfferedBack(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		for entity, row := range map[string]map[string]any{
			"note_update": noteRow(uuid.NewString(), edit(t, 11, "Words.")),
			"note_field":  fieldOn(uuid.NewString(), nil, "Home", "short_text", "Words."),
		} {
			res := w.push("member", op(entity, uuid.NewString(), later(1), row))[0]
			wantRefused(t, "a "+entity, res, "What this belongs to is gone")
			if res.Code != syncer.NotAllowedCode {
				t.Errorf("a %s for what is gone has the code %q", entity, res.Code)
			}
		}
	})
}

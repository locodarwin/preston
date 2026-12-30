package syncer_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Notes may have IDs that are ordinary words. Merging two of those changes nobody's words,
// and links to a real one still follow, where the one who merges can't see them too.
func TestAMergeChangesOnlyLinks(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		h := newHouse(t, d)
		h.private("co")
		said, linked := syncer.NoteFieldID(h.note, "said"), syncer.NoteFieldID(h.note, "linked")
		thread, comment := uuid.NewString(), uuid.NewString()
		from, into := uuid.NewString(), uuid.NewString()
		first := from[:1]
		text := "Keep [this](/notes?note=" + from + ") note=" + first + ", everyone agreed: yes."
		open := h.membersSubnotebook()
		h.all("member", op("note", from, later(5), newNote(open, nil, "From")), op("note", into, later(5), newNote(open, nil, "Into")))
		h.all("author", op("note_field", said, later(6), fieldOn(h.note, "said", "Approved", "short_text", "yes")),
			op("note_field", linked, later(6), fieldOn(h.note, "linked", "See", "link", from)))
		h.all("co", threadOn(h.users["co"], h.note, thread, comment, text, later(6))...)
		for _, id := range []string{"yes", "no", first, strings.Repeat("X", 64)} {
			h.all("guest", op("note", id, later(8), newNote(nil, nil, "mine "+id)))
		}
		for to, was := range map[string]string{"no": "yes", strings.Repeat("X", 64): first} {
			must(t, h.svc.MergeNotes(t.Context(), h.users["guest"], h.ws, to, []string{was}))
		}
		must(t, h.svc.MergeNotes(t.Context(), h.users["member"], h.ws, into, []string{from}))
		if got := h.rowFields("note_field", said)["value"]; got != "yes" {
			t.Errorf("the field says %q", got)
		}
		if got := h.rowFields("note_field", linked)["value"]; got != into {
			t.Errorf("the link leads to %q", got)
		}
		if got := h.rowFields("note_comment", comment)["body"]; got != strings.ReplaceAll(text, from, into) {
			t.Errorf("the comment says %q", got)
		}
	})
}

// What it would come to is counted before it is made.
func TestReplacingAllHoldsToTheLimit(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		id := uuid.NewString()
		w.all("member", op("note", id, later(1), newNote(w.membersSubnotebook(), nil, "Long")))
		w.all("member", op("note", id, later(2), map[string]any{"body": strings.Repeat("a", 900_000)}))
		if _, err := w.svc.EditText(t.Context(), w.users["member"], w.ws, id, syncer.TextEdit{Find: "a", Replace: strings.Repeat("b", 500_000), All: true}); err == nil || !strings.Contains(err.Error(), "longer than") {
			t.Errorf("replacing all: %v", err)
		}
		if _, err := w.svc.EditText(t.Context(), w.users["member"], w.ws, id, syncer.TextEdit{Find: "aaa", Replace: "é", All: true}); err != nil {
			t.Errorf("a shorter text: %v", err)
		}
	})
}

// Whether someone wrote on a day is not told to those who work out the ID of that day's note.
func TestADaysNoteIsNotToldElsewhere(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		w.joins("keeper", "member")
		w.joins("asker", "member")
		_, _, err := w.svc.DayNote(t.Context(), w.users["keeper"], w.ws, "2026-12-01", "")
		must(t, err)
		own := w.in(w.personal("asker"))
		var said [2][2]string
		for i, day := range []string{"2026-12-01", "2026-12-02"} {
			id := syncer.DayNoteID(w.ws, w.users["keeper"], day, 1)
			said[i][0] = own.push("asker", op("note", id, later(1), newNote(nil, nil, "x")))[0].Message
			_, _, err := own.write("asker", syncer.Write{Entity: "note", ID: id, Mode: syncer.Create, Fields: fields(map[string]any{"title": "x"})})
			if err == nil {
				t.Fatal("it took the ID")
			}
			said[i][1] = err.Error()
		}
		if said[0] != said[1] {
			t.Errorf("a day with a note: %q, one without: %q", said[0], said[1])
		}
	})
}

// Someone who may only read by now takes nothing back, and a note that someone else locked
// since stays.
func TestTakingAnImportBackNeedsTheRight(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		blobs, err := files.New(t.TempDir())
		must(t, err)
		sub := w.subnotebook("Plans")
		w.all("owner", op("note", uuid.NewString(), later(1), newNote(sub, nil, "Budget")))
		w.share(sub, true)
		did := w.imports("guest", blobs, w.packed("guest", blobs, syncer.ExportOf{Subnotebook: sub}), syncer.ImportInto{Subnotebook: sub})
		w.gives("guest", sub, "reader")
		if err := w.svc.UndoImport(t.Context(), w.users["guest"], did); err == nil {
			t.Error("a reader took an import back")
		}
		w.gives("guest", sub, "editor")
		w.all("owner", op("note", did.First, later(20), map[string]any{"locked_by": w.users["owner"]}))
		must(t, w.svc.UndoImport(t.Context(), w.users["guest"], did))
		if w.rowFieldsAs("owner", "note", did.First)["deleted_at"] != nil {
			t.Error("a locked note went to the trash")
		}
		w.all("owner", op("note", did.First, later(30), map[string]any{"locked_by": nil}))
		must(t, w.svc.UndoImport(t.Context(), w.users["guest"], did))
		if w.rowFieldsAs("owner", "note", did.First)["deleted_at"] == nil {
			t.Error("the import stayed")
		}
	})
}

// An import adds no version to a file that someone else has checked out.
func TestAnImportLeavesACheckedOutFile(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		e := withEverything(t, d)
		zipped := changedIn(t, e.packed("member", e.blobs, syncer.ExportOf{Subnotebook: e.house}), map[string]func(string) *string{"preston.json": func(s string) *string {
			// The versions are others than those here.
			var head struct {
				Rows map[string][]struct {
					ID string `json:"id"`
				} `json:"rows"`
			}
			must(t, json.Unmarshal([]byte(s), &head))
			for _, r := range head.Rows["file_version"] {
				s = strings.ReplaceAll(s, r.ID, uuid.NewString())
			}
			return &s
		}})
		wantStatus(t, e.push("owner", checkOutOp(e.manual, e.users["owner"], 1))[0], "applied")
		before := e.count("file_versions", "file_id = ?", e.manual)
		e.imports("member", e.blobs, zipped, syncer.ImportInto{Subnotebook: e.house, Update: true})
		if n := e.count("file_versions", "file_id = ?", e.manual); n != before {
			t.Errorf("a checked-out file has %d versions, had %d", n, before)
		}
		wantStatus(t, e.push("owner", op("file", e.manual, later(50), map[string]any{"checked_out_by": nil}))[0], "applied")
		e.imports("member", e.blobs, zipped, syncer.ImportInto{Subnotebook: e.house, Update: true})
		if n := e.count("file_versions", "file_id = ?", e.manual); n == before {
			t.Error("checked in, it got no version either")
		}
	})
}

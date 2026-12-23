package syncer_test

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// A note's files are found by their ID alone, which someone who saw the
// address knows: another notebook's answers as one that is not there, a
// guest's subnotebook decides what they get, and an ID in use is not taken.
func TestANotesFileIsItsNotebooksOwn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w, elsewhere := newWorld(t, d), newWorld(t, d)
		owner := w.users["owner"]
		subnotebook := w.subnotebook("House")
		main := topNote(subnotebook)
		wantStatus(t, w.push("owner", op("note", main, later(0), newNote(subnotebook, nil, "")))[0], "applied")
		id := uuid.NewString()
		file := syncer.NewAttachment{ID: id, NoteID: main, Filename: "plan.pdf", Mime: "application/pdf", StorageKey: "k", Size: 1}
		_, err := w.svc.CreateAttachment(ctx, owner, w.ws, file)
		must(t, err)

		got, err := w.svc.Attachment(ctx, owner, w.ws, id)
		must(t, err)
		if got.Entity != "note_attachment" || got.Fields["filename"] != "plan.pdf" {
			t.Fatalf("the note's file = %+v", got)
		}
		if _, err := elsewhere.svc.Attachment(ctx, elsewhere.users["owner"], elsewhere.ws, id); apperr.KindOf(err) != apperr.NotFound {
			t.Fatalf("another notebook's note file = %v, want not found", err)
		}
		if _, err := w.svc.Attachment(ctx, w.users["guest"], w.ws, id); apperr.KindOf(err) != apperr.NotFound {
			t.Fatalf("a guest without the subnotebook = %v, want not found", err)
		}
		w.share(subnotebook, true)
		if _, err := w.svc.Attachment(ctx, w.users["guest"], w.ws, id); err != nil {
			t.Fatalf("a guest with the subnotebook: %v", err)
		}

		// Another notebook cannot take the ID for a file of its own.
		there := topNote(elsewhere.ws)
		wantStatus(t, elsewhere.push("owner", op("note", there, later(0), newNote(elsewhere.membersSubnotebook(), nil, "")))[0], "applied")
		file.NoteID, file.Filename = there, "squat.pdf"
		if _, err := elsewhere.svc.CreateAttachment(ctx, elsewhere.users["owner"], elsewhere.ws, file); err == nil {
			t.Fatal("another notebook took the ID of this one's file")
		}
		if got, err := w.svc.Attachment(ctx, owner, w.ws, id); err != nil || got.Fields["filename"] != "plan.pdf" {
			t.Fatalf("after another notebook tried its ID: %+v, %v", got, err)
		}
	})
}

// A note that comes before its picture is made without it, and so is a
// picture field: the device takes that, and sets each once the file is there.
// Setting it alone before then is refused, and so is a file of another note.
func TestANoteComesBeforeItsPicture(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.subnotebook("House")
		note, other, picture := uuid.NewString(), uuid.NewString(), uuid.NewString()
		field := syncer.NoteFieldID(note, "map")
		if got := w.takes("member", op("note", note, later(0), merge(newNote(p, nil, "Korrin"), map[string]any{"picture_id": picture}))); got["picture_id"] != nil || got["title"] != "Korrin" {
			t.Errorf("the device has the note as %v", got)
		}
		if got := w.takes("member", op("note_field", field, later(0), fieldOn(note, "map", "Map", "picture", picture))); got["value"] != "" {
			t.Errorf("the device has the field as %v", got)
		}
		w.all("member", op("note", other, later(0), newNote(p, nil, "Tides")))
		wantRefused(t, "a picture not there yet", w.push("member", op("note", note, later(1), map[string]any{"picture_id": picture}))[0], "does not exist")
		file := syncer.NewAttachment{ID: picture, NoteID: note, Filename: "k.png", Mime: "image/png", StorageKey: "k", Size: 1}
		_, err := w.svc.CreateAttachment(context.Background(), w.users["member"], w.ws, file)
		must(t, err)
		// Its row made twice, as by two uploads at once, stays the first's.
		file.StorageKey, file.Filename = "k2", "k2.png"
		row, err := w.svc.CreateAttachment(context.Background(), w.users["member"], w.ws, file)
		must(t, err)
		if row.Fields["storage_key"] != "k" || row.Fields["filename"] != "k.png" {
			t.Errorf("made again it is %v", row.Fields)
		}
		file.NoteID = other
		_, err = w.svc.CreateAttachment(context.Background(), w.users["member"], w.ws, file)
		wantKind(t, err, apperr.Conflict)
		w.all("member", op("note", note, later(2), map[string]any{"picture_id": picture}), op("note_field", field, later(2), map[string]any{"value": picture}))
		if w.rowFields("note", note)["picture_id"] != picture || w.rowFields("note_field", field)["value"] != picture {
			t.Errorf("after the upload: %v, %v", w.rowFields("note", note), w.rowFields("note_field", field))
		}
		wantRefused(t, "another note's file", w.push("member", op("note", other, later(3), map[string]any{"picture_id": picture}))[0], "one of its own files")
	})
}

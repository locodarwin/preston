package syncer_test

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// attach puts a picture on a note, and returns its ID and what a text shows it with.
func (w *world) attach(note, name string) (id, shown string) {
	w.t.Helper()
	id = uuid.NewString()
	_, err := w.svc.CreateAttachment(context.Background(), w.users["owner"], w.ws,
		syncer.NewAttachment{ID: id, NoteID: note, Filename: name + ".png", Mime: "image/png", StorageKey: "key-" + name, Size: 1})
	must(w.t, err)
	return id, "![" + name + "](/api/v1/notebooks/" + w.ws + "/attachments/" + id + "/file)"
}

// says writes a note's text.
func (w *world) says(note, body string) {
	w.t.Helper()
	w.mustWrite("owner", syncer.Write{Entity: "note", ID: note, Mode: syncer.Update, Fields: fields(map[string]any{"body": body})})
}

// mayFetch is who of the notebook's people gets a picture's file.
func (w *world) mayFetch(picture string) []string {
	w.t.Helper()
	var out []string
	for role, id := range w.users {
		_, err := w.svc.Attachment(context.Background(), id, w.ws, picture)
		if err == nil {
			out = append(out, role)
		} else if apperr.KindOf(err) != apperr.NotFound {
			w.t.Fatal(err)
		}
	}
	slices.Sort(out)
	return out
}

// later days of the server's own clock.
func (w *world) after(days int) {
	w.svc.SetNow(func() time.Time { return time.Now().UTC().Add(time.Duration(days) * 24 * time.Hour) })
}

func (w *world) purge() int64 {
	w.t.Helper()
	n, err := w.svc.Purge(context.Background())
	must(w.t, err)
	return n
}

func (w *world) wantFetch(when, picture string, want ...string) {
	w.t.Helper()
	if got := w.mayFetch(picture); !slices.Equal(got, want) {
		w.t.Errorf("%s: %v get the picture, want %v", when, got, want)
	}
}

// A picture stays while a copy of its note's text shows it in another note, though the
// note it came with has gone for good. All else of that note goes, and who gets the
// picture is who did before.
func TestAPictureOutlivesItsNoteWhileAnotherShowsIt(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		home, yard := w.subnotebook("Home"), w.subnotebook("Yard")
		w.share(yard, true) // the guest reads what is there, and nothing of Home
		from, to, under := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("owner",
			op("note", from, later(1), newNote(home, nil, "Harbor secrets")),
			op("note", to, later(1), newNote(yard, nil, "Copy")),
			op("note", under, later(2), newNote(home, from, "Under it")))
		boat, showsBoat := w.attach(from, "boat")
		quay, showsQuay := w.attach(from, "quay")
		w.says(from, "Harbor words "+showsBoat+showsQuay)
		w.says(to, "Copied "+showsBoat)
		w.all("owner", threadOn(w.users["owner"], from, uuid.NewString(), uuid.NewString(), "Harbor comment", later(3))...)
		w.all("owner", op("note_field", uuid.NewString(), later(3), fieldOn(from, nil, "Place", "short_text", "Harbor field")))
		w.wantFetch("before", boat, "member", "owner")
		seq := w.seq()
		w.all("owner", op("note", under, later(4), deletedNow()), op("note", from, later(4), deletedNow()))
		w.wantFetch("in the trash", boat, "member", "owner")

		w.after(syncer.TrashDays + 1)
		w.purge()
		w.wantFetch("gone for good", boat, "member", "owner")
		w.wantFetch("the one that nothing shows", quay)
		for _, table := range []string{"note_threads", "note_comments", "note_fields", "note_versions", "note_updates"} {
			if n := w.count(table, "note_id = ?", from); n != 0 {
				t.Errorf("%d rows of %s are left", n, table)
			}
		}
		if n := w.count("notes", "id = ?", under); n != 0 {
			t.Error("the note under it is left")
		}
		if trash, err := w.svc.Trash(ctx, w.users["owner"], w.ws); err != nil || len(trash) != 0 {
			t.Errorf("the trash lists %+v (%v)", trash, err)
		}
		// A device that loads the notebook has the picture's row, and no word of the note.
		sees := w.sees("member")
		if sees[boat] == nil || sees[quay] != nil {
			t.Errorf("a device has the pictures %v and %v, want the first alone", sees[boat], sees[quay])
		}
		if all := string(mustJSON(t, sees)); strings.Contains(all, "Harbor") {
			t.Errorf("a device still gets words of the note: %s", all)
		}
		if got := w.sees("guest"); got[boat] != nil || got[from] != nil {
			t.Error("the guest is told of the note or its picture")
		}
		// One that had the note is told that its words are gone.
		if told := w.pulled("member", seq); told == "reset" || !strings.Contains(told, `"title":""`) {
			t.Errorf("a device that had it is told %s", told)
		}
		keys, err := w.svc.StorageKeys(ctx)
		must(t, err)
		if !keys["key-boat"] || keys["key-quay"] {
			t.Errorf("files kept: %v", keys)
		}

		// To a device that was away all the while the note is gone, as any other: what
		// it wrote there is refused, and it keeps it.
		for what, late := range map[string]syncer.Op{
			"text":        op("note_update", uuid.NewString(), later(9), typed(t, from, 7, "late words")),
			"a comment":   threadOn(w.users["member"], from, uuid.NewString(), uuid.NewString(), "late", later(9))[0],
			"its title":   op("note", from, later(9), map[string]any{"title": "Late"}),
			"its return":  op("note", from, later(9), map[string]any{"deleted_at": nil}),
			"a new field": op("note_field", uuid.NewString(), later(9), fieldOn(from, nil, "Late", "short_text", "x")),
		} {
			res := w.push("member", late)[0]
			if res.Status != "rejected" || !strings.Contains(res.Message, "is gone") {
				t.Errorf("%s from a device that was away: %+v", what, res)
			}
		}
		_, err = w.svc.Get(ctx, w.users["member"], w.ws, "note", from)
		wantKind(t, err, apperr.NotFound)

		// Each day after that nothing more is to be done, or said.
		seq = w.seq()
		if n := w.purge(); n != 0 || w.seq() != seq {
			t.Errorf("another purge took %d rows and made changes %d to %d", n, seq, w.seq())
		}
		w.wantFetch("a day later", boat, "member", "owner")

		// Taken out of the copy, it goes, and what was left of its note with it.
		w.says(to, "No picture")
		w.purge()
		w.wantFetch("shown nowhere", boat)
		if n := w.count("notes", "id = ?", from); n != 0 {
			t.Error("the emptied note is left when nothing shows its picture")
		}
	})
}

// So it is with a subnotebook that goes for good, and those who were in it.
func TestAPictureOutlivesItsSubnotebook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		cellar, yard := w.subnotebook("Cellar"), w.subnotebook("Yard")
		w.share(cellar, true)
		from, other, to := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("owner",
			op("note", from, later(1), newNote(cellar, nil, "Cellar words")),
			op("note", other, later(1), newNote(cellar, nil, "Cellar too")),
			op("note", to, later(1), newNote(yard, nil, "Copy")))
		boat, showsBoat := w.attach(from, "boat")
		w.says(from, "Cellar text "+showsBoat)
		w.says(to, "Copied "+showsBoat)
		w.all("owner", op("folder", uuid.NewString(), later(2), w.newFolder("owner", cellar, "Cellar papers")))
		must(t, w.svc.SetPrivate(ctx, w.users["owner"], w.ws, cellar, true, nil))
		w.wantFetch("before", boat, "guest", "owner")
		w.all("owner", op("subnotebook", cellar, later(3), deletedNow()))

		w.after(syncer.TrashDays + 1)
		w.purge()
		w.wantFetch("gone for good", boat, "guest", "owner")
		if n := w.count("notes", "id = ?", other) + w.count("folders", "subnotebook_id = ?", cellar); n != 0 {
			t.Errorf("%d rows of the subnotebook are left", n)
		}
		if trash, err := w.svc.Trash(ctx, w.users["owner"], w.ws); err != nil || len(trash) != 0 {
			t.Errorf("the trash lists %+v (%v)", trash, err)
		}
		if all := string(mustJSON(t, w.sees("owner"))); strings.Contains(all, "Cellar") {
			t.Errorf("a device still gets words of it: %s", all)
		}
		if got := w.sees("member"); got[boat] != nil || got[cellar] != nil || got[from] != nil {
			t.Error("a member who was not in it is told of it")
		}
		seq := w.seq()
		if n := w.purge(); n != 0 || w.seq() != seq {
			t.Errorf("another purge took %d rows and made changes %d to %d", n, seq, w.seq())
		}
		if res := w.push("owner", op("subnotebook", cellar, later(9), map[string]any{"deleted_at": nil}))[0]; res.Status != "rejected" {
			t.Errorf("the emptied subnotebook brought back: %+v", res)
		}

		w.says(to, "No picture")
		w.purge()
		if n := w.count("subnotebooks", "id = ?", cellar) + w.count("notes", "id = ?", from); n != 0 {
			t.Error("the subnotebook is left when nothing shows its picture")
		}
	})
}

// What counts as showing it: any note that stays, in the trash or in another
// notebook too, and the text of a template; not one that goes as well.
func TestWhatKeepsAPicture(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for name, keeps := range map[string]bool{"in the trash": true, "another notebook": true, "a template": true, "goes too": false} {
			t.Run(name, func(t *testing.T) {
				w := newWorld(t, d)
				home := w.subnotebook("Home")
				from, to := uuid.NewString(), uuid.NewString()
				w.all("owner", op("note", from, later(1), newNote(home, nil, "From")), op("note", to, later(1), newNote(home, nil, "To")))
				boat, shows := w.attach(from, "boat")
				other := newWorld(t, d)
				switch name {
				case "another notebook":
					there := uuid.NewString()
					other.all("owner", op("note", there, later(1), newNote(other.subnotebook("Else"), nil, "There")))
					other.says(there, shows)
				case "a template":
					w.all("owner", op("note_template", uuid.NewString(), later(1), map[string]any{
						"name": "Trip", "color": "blue", "fields": []any{}, "body": shows, "sort_key": "a0", "deleted_at": nil}))
				default:
					w.says(to, shows)
				}
				w.all("owner", op("note", from, later(2), deletedNow()))
				if name == "goes too" {
					w.all("owner", op("note", to, later(2), deletedNow()))
				}
				if name == "in the trash" {
					w.after(5)
					w.all("owner", op("note", to, later(2), deletedNow()))
				}
				w.after(syncer.TrashDays + 1)
				w.purge()
				var want []string
				if keeps {
					want = []string{"member", "owner"}
				}
				w.wantFetch("after the purge", boat, want...)
				if n := w.count("notes", "id = ?", from); (n == 1) != keeps {
					t.Errorf("%d rows of the note are left", n)
				}
			})
		}
	})
}

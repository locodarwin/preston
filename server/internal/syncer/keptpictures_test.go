package syncer_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/access"
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// attach puts a picture on a note, and returns its ID and what a text shows it with.
func (w *world) attach(note, name string) (id, shown string) {
	w.t.Helper()
	return w.attachAs("owner", note, name)
}

func (w *world) attachAs(role, note, name string) (id, shown string) {
	w.t.Helper()
	id = uuid.NewString()
	_, err := w.svc.CreateAttachment(context.Background(), w.users[role], w.ws,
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

// quiet holds one more purge to taking nothing and telling nobody.
func (w *world) quiet() {
	w.t.Helper()
	seq := w.seq()
	if n := w.purge(); n != 0 || w.seq() != seq {
		w.t.Errorf("another purge took %d rows and made changes %d to %d", n, seq, w.seq())
	}
}

// gone holds rows to being gone for everyone who asks: REST, a list of the trash too,
// the trash and a device that loads the notebook.
func (w *world) gone(role string, rows map[string]string) {
	w.t.Helper()
	ctx, user := context.Background(), w.users[role]
	trash, err := w.svc.Trash(ctx, user, w.ws)
	must(w.t, err)
	sees := w.sees(role)
	for id, entity := range rows {
		if _, err := w.svc.Get(ctx, user, w.ws, entity, id); apperr.KindOf(err) != apperr.NotFound {
			w.t.Errorf("%s: REST answers with it (%v)", entity, err)
		}
		list, err := w.svc.List(ctx, user, w.ws, entity, syncer.Query{IncludeDeleted: true})
		must(w.t, err)
		if slices.ContainsFunc(list.Rows, func(r syncer.Record) bool { return r.ID == id }) {
			w.t.Errorf("%s: a REST list has it", entity)
		}
		if slices.ContainsFunc(trash, func(r syncer.Row) bool { return r.ID == id }) {
			w.t.Errorf("%s: it is in the trash", entity)
		}
		if sees[id] != nil {
			w.t.Errorf("%s: a device is given it", entity)
		}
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
		// One that was away is told that the note is gone, and none of its words.
		if told := w.pulled("member", seq); told == "reset" || !strings.Contains(told, `"gone":true`) || strings.Contains(told, "Harbor") {
			t.Errorf("a device that was away is told %s", told)
		}
		w.gone("owner", map[string]string{from: "note"})
		keys, err := w.svc.StorageKeys(ctx)
		must(t, err)
		if !keys["key-boat"] || keys["key-quay"] {
			t.Errorf("files kept: %v", keys)
		}

		// To a device that was away all the while the note is gone, as any other: what
		// it wrote there is refused, and it keeps it.
		for what, late := range map[string]syncer.Op{
			"text":              op("note_update", uuid.NewString(), later(9), typed(t, from, 7, "late words")),
			"a comment":         threadOn(w.users["member"], from, uuid.NewString(), uuid.NewString(), "late", later(9))[0],
			"its title":         op("note", from, later(9), map[string]any{"title": "Late"}),
			"its return":        op("note", from, later(9), map[string]any{"deleted_at": nil}),
			"a new field":       op("note_field", uuid.NewString(), later(9), fieldOn(from, nil, "Late", "short_text", "x")),
			"all of it":         op("note", from, later(9), newNote(home, nil, "Late")),
			"the picture's end": op("note_attachment", boat, later(9), deletedNow()),
		} {
			if res := w.push("member", w.signed("member", late)...)[0]; res.Status != "rejected" {
				t.Errorf("%s from a device that was away: %+v", what, res)
			}
		}
		// A note made under it is not lost: it goes to the top.
		late := uuid.NewString()
		w.all("member", op("note", late, later(9), newNote(home, from, "Made late")))
		if got := w.sees("member")[late]; got == nil || got["parent_id"] != nil {
			t.Errorf("a note made under it is %v", got)
		}

		// Each day after that nothing more is to be done, or said.
		w.quiet()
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
		for _, role := range []string{"owner", "guest", "member"} {
			w.gone(role, map[string]string{from: "note", cellar: "subnotebook"})
		}
		// Those who run the notebook are told how many private ones it holds.
		if n, _, err := w.svc.PrivateUse(ctx, w.users["owner"], w.ws); err != nil || n != 0 {
			t.Errorf("%d private subnotebooks (%v), want none", n, err)
		}
		w.quiet()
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

// Every field of what is left is as if nobody had written it, one that is added later too,
// but for what says who sees the picture.
func TestNothingANoteSaidIsLeftWithItsPicture(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		cellar, yard, from, to, template := w.subnotebook("Cellar"), w.subnotebook("Yard"), uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("owner", op("note_template", template, later(0), map[string]any{"name": "Trip", "color": "blue", "fields": []any{}, "body": "", "sort_key": "a0", "deleted_at": nil}),
			op("note", from, later(1), newNote(cellar, nil, "From")), op("note", to, later(1), newNote(yard, nil, "Copy")))
		boat, shows := w.attach(from, "boat")
		w.says(from, "Words "+shows)
		w.says(to, shows)
		w.all("owner",
			op("note", from, later(3), map[string]any{"aliases": []string{"Other"}, "tags": []string{"sea"}, "icon": "anchor", "picture_id": boat, "template_id": template,
				"pinned_at": time.Now().UTC(), "archived_at": time.Now().UTC(), "locked_by": w.users["owner"]}),
			op("subnotebook", cellar, later(3), merge(map[string]any{"description": "What is there", "icon": "anchor", "color": "green"}, deletedNow())))
		// The only two that no device writes, or not after the note is made.
		_, err := d.ExecContext(ctx, rebind(d, "UPDATE notes SET day = '2026-12-01', changed_by = ? WHERE id = ?"), w.users["owner"], from)
		must(t, err)
		w.after(syncer.TrashDays + 1)
		w.purge()
		w.wantFetch("gone for good", boat, "member", "owner")
		for _, left := range []struct {
			table, id string
			keeps     []string
		}{
			{"notes", from, []string{"id", "notebook_id", "subnotebook_id", "created_by", "clocks", "created_at", "updated_at", "deleted_at"}},
			{"subnotebooks", cellar, []string{"id", "notebook_id", "owner_id", "clocks", "created_at", "updated_at", "deleted_at", "color", "sort_by", "language"}},
		} {
			rows, err := d.QueryContext(ctx, rebind(d, "SELECT * FROM "+left.table+" WHERE id = ?"), left.id)
			must(t, err)
			defer func() { _ = rows.Close() }()
			names, err := rows.Columns()
			must(t, err)
			if !rows.Next() {
				t.Fatalf("nothing is left in %s: %v", left.table, rows.Err())
			}
			vals, into := make([]any, len(names)), make([]any, len(names))
			for i := range vals {
				into[i] = &vals[i]
			}
			must(t, rows.Scan(into...))
			must(t, rows.Close())
			for i, name := range names {
				if v := fmt.Sprint(vals[i]); !slices.Contains(left.keeps, name) && !slices.Contains([]string{"<nil>", "", "[]", "false", "0"}, v) {
					t.Errorf("%s.%s is left as %s", left.table, name, v)
				}
			}
			if v := vals[slices.Index(names, "deleted_at")]; v == nil {
				t.Errorf("what is left in %s is live", left.table)
			}
		}
	})
}

// What is left of a private subnotebook whose owner leaves the notebook is an editor's there,
// or goes, and nobody is told that they were given one.
func TestWhatIsLeftOfASubnotebookWhoseOwnerLeaves(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, editor := range []bool{true, false} {
			ctx := context.Background()
			w := newWorld(t, d)
			w.joins("author", "member")
			told := 0
			w.svc.SetHandOverNotice(func(context.Context, store.Queries, syncer.HandedOver) error { told++; return nil })
			cellar, yard, from, to := uuid.NewString(), w.subnotebook("Yard"), uuid.NewString(), uuid.NewString()
			w.all("author", op("subnotebook", cellar, later(0), newSubnotebook("Cellar")), op("note", from, later(2), newNote(cellar, nil, "Words")))
			w.all("owner", op("note", to, later(1), newNote(yard, nil, "Copy")))
			boat, shows := w.attach(from, "boat")
			w.says(to, shows)
			var keep []string
			want := []string{"author"}
			if editor {
				keep, want = []string{w.users["member"]}, []string{"author", "member"}
			}
			must(t, w.svc.SetPrivate(ctx, w.users["author"], w.ws, cellar, true, keep))
			w.all("author", op("subnotebook", cellar, later(3), deletedNow()))
			w.after(syncer.TrashDays + 1)
			w.purge()
			w.wantFetch("gone for good", boat, want...)

			(&house{world: w}).leaves("author")
			must(t, w.svc.SettleSubnotebooks(ctx, w.ws))
			if told != 0 {
				t.Error("someone is told of a subnotebook that is gone")
			}
			if own := w.in(w.personal("author")); own.count("subnotebooks", "notebook_id = ?", own.ws) != 0 {
				t.Error("what was left of it went along")
			}
			if editor {
				w.wantFetch("the author has left", boat, "member")
			} else if n := w.count("subnotebooks", "id = ?", cellar); n != 0 {
				t.Error("it is left with nobody in it")
			}
			w.quiet()
		}
	})
}

// A guest is told only of the people of their own subnotebooks, and one that is gone is
// nobody's, whatever picture is left of it.
func TestASubnotebookLeftForAPictureIsNoMeetingPlace(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		cellar, yard, from, to := w.subnotebook("Cellar"), w.subnotebook("Yard"), uuid.NewString(), uuid.NewString()
		w.share(cellar, true)
		w.all("owner", op("note", from, later(1), newNote(cellar, nil, "From")), op("note", to, later(1), newNote(yard, nil, "To")))
		_, shows := w.attach(from, "boat")
		w.says(to, shows)
		w.all("owner", op("subnotebook", cellar, later(3), deletedNow()))
		w.after(syncer.TrashDays + 1)
		w.purge()
		if n := w.count("subnotebooks", "id = ?", cellar); n != 1 {
			t.Fatalf("%d rows of it are left, want the one", n)
		}
		met, err := access.Meet(ctx, w.st, w.ws, w.users["guest"])
		must(t, err)
		if len(met.Subnotebooks) != 0 || !met.Hidden(w.users["owner"]) {
			t.Errorf("the guest is in %v, and may be told of the owner", met.Subnotebooks)
		}
	})
}

// Where someone's unfiled notes go to their own notebook, what a purge left of one goes
// along, as they are who gets its picture. No device is told of it, which has no such note
// and would make an empty one of the change.
func TestWhatIsLeftOfANoteGoesAlongUntold(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		w.joins("author", "member")
		from, other := uuid.NewString(), uuid.NewString()
		note := func(title string) map[string]any {
			return merge(newNote(nil, nil, title), map[string]any{"unfiled_by": w.users["author"]})
		}
		w.all("author", w.signed("author", op("note", from, later(1), note("Gone")), op("note", other, later(1), note("Stays")))...)
		boat, shows := w.attachAs("author", from, "boat")
		w.mustWrite("author", syncer.Write{Entity: "note", ID: other, Mode: syncer.Update, Fields: fields(map[string]any{"body": shows})})
		w.all("author", op("note", from, later(3), deletedNow()))
		w.after(syncer.TrashDays + 1)
		w.purge()
		w.wantFetch("gone for good", boat, "author")

		own := w.in(w.personal("author"))
		seq := own.seq()
		(&house{world: w}).leaves("author")
		must(t, w.svc.SettleUnfiled(ctx, w.ws, w.users["author"]))
		told := own.pulled("author", seq)
		if strings.Contains(told, from) || !strings.Contains(told, other) {
			t.Errorf("their device is told %s", told)
		}
		own.wantFetch("at home", boat, "author")
		own.gone("author", map[string]string{from: "note"})
		own.quiet()
	})
}

// What the change log says of a private subnotebook goes as it is emptied, as for one that
// goes whole: a member who was not in it is told none of its words, then or once the last
// of it goes too.
func TestNoWordOfAPrivateSubnotebookIsToldOnceItIsEmptied(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, end := range []string{"its owner leaves", "nothing shows the picture"} {
			t.Run(end, func(t *testing.T) {
				ctx := context.Background()
				w := newWorld(t, d)
				w.joins("author", "member")
				cellar, yard, from, to := uuid.NewString(), w.subnotebook("Yard"), uuid.NewString(), uuid.NewString()
				w.all("author", op("subnotebook", cellar, later(0), newSubnotebook("Lanternfish")), op("note", from, later(2), newNote(cellar, nil, "Lanternfish")))
				w.all("owner", op("note", to, later(1), newNote(yard, nil, "Copy")))
				boat, shows := w.attach(from, "boat")
				w.says(to, shows)
				must(t, w.svc.SetPrivate(ctx, w.users["author"], w.ws, cellar, true, nil))
				seq := w.seq()
				w.all("author", threadOn(w.users["author"], from, uuid.NewString(), uuid.NewString(), "Lanternfish", later(3))...)
				w.all("author", op("subnotebook", cellar, later(4), merge(map[string]any{"name": "Lanternfish too"}, deletedNow())))
				told := func(when string) {
					t.Helper()
					for _, role := range []string{"member", "owner"} {
						if got := w.pulled(role, seq); strings.Contains(got, "Lanternfish") || got == "reset" {
							t.Errorf("%s: the %s, who was not in it, is told %s", when, role, got)
						}
					}
				}
				w.after(syncer.TrashDays + 1)
				w.purge()
				w.wantFetch("emptied", boat, "author")
				if n := w.count("change_log", "scope = ?", cellar); n != 0 {
					t.Errorf("%d changes in the log are of it", n)
				}
				told("emptied")
				if got := w.pulled("author", seq); got != "reset" {
					t.Errorf("the author, who was in it, is told %s", got)
				}
				w.quiet()
				if end == "its owner leaves" {
					(&house{world: w}).leaves("author")
				} else {
					w.says(to, "No picture")
					w.purge()
				}
				must(t, w.svc.SettleSubnotebooks(ctx, w.ws))
				told("at the end")
				if n := w.count("subnotebooks", "id = ?", cellar); n != 0 {
					t.Error("some of it is left")
				}
				w.quiet()
			})
		}
	})
}

// A day, and the subnotebook of them, that is left for its picture's sake is as gone as any:
// a device that writes that day again is told to take the next ID.
func TestADayLeftForItsPictureIsNotMadeAgain(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		me, day := w.users["owner"], "2026-12-01"
		home, note, to := syncer.DailySubnotebookID(w.ws, me, 1), syncer.DayNoteID(w.ws, me, day, 1), uuid.NewString()
		sub := op("subnotebook", home, later(0), newSubnotebook(syncer.DailyName))
		written := func(second int) syncer.Op {
			return op("note", note, later(second), merge(newNote(home, nil, ""), map[string]any{"day": day}))
		}
		w.all("owner", append([]syncer.Op{sub}, w.signed("owner", written(1), op("note", to, later(1), newNote(w.subnotebook("Yard"), nil, "Copy")))...)...)
		boat, shows := w.attach(note, "boat")
		w.says(to, shows)
		w.all("owner", op("subnotebook", home, later(3), deletedNow()))
		w.after(syncer.TrashDays + 1)
		w.purge()
		w.wantFetch("gone for good", boat, "owner")
		w.quiet()
		again := op("subnotebook", home, later(9), newSubnotebook(syncer.DailyName))
		for _, late := range []syncer.Op{again, w.signed("owner", written(9))[0]} {
			if res := w.push("owner", late)[0]; res.Code != syncer.UsedUpCode {
				t.Errorf("a %s made again: %+v", late.Entity, res)
			}
		}
	})
}

// A subnotebook that goes to another notebook takes its files along, while its texts name the
// notebook that they were in.
func TestAPictureStaysThoughItsSubnotebookMoved(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		w.joins("author", "member")
		sub, from, to := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("author", op("subnotebook", sub, later(0), newSubnotebook("Cellar")), op("note", from, later(1), newNote(sub, nil, "From")), op("note", to, later(1), newNote(sub, nil, "Copy")))
		boat, shows := w.attach(from, "boat")
		w.says(to, shows)
		w.all("author", op("note", from, later(2), deletedNow()))
		w.after(syncer.TrashDays + 1)
		w.purge()
		must(t, w.svc.MoveSubnotebook(context.Background(), w.users["author"], w.ws, sub, syncer.SubnotebookMove{NotebookID: w.personal("author")}))
		own := w.in(w.personal("author"))
		own.wantFetch("moved", boat, "author")
		own.quiet()
		own.wantFetch("a day later", boat, "author")
		own.gone("author", map[string]string{from: "note"})
		w.wantFetch("where it was", boat)
	})
}

// One run of the purge reads the texts of each notebook once, and again only where one may
// have changed meanwhile.
func TestThePurgeReadsAgainWhatChanged(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w, there := newWorld(t, d), newWorld(t, d)
		from, to := uuid.NewString(), uuid.NewString()
		w.all("owner", op("note", from, later(1), newNote(w.subnotebook("Home"), nil, "From")))
		there.all("owner", op("note", to, later(1), newNote(there.subnotebook("Yard"), nil, "Copy")))
		boat, shows := w.attach(from, "boat")
		named := w.svc.NamedElsewhere()
		for _, now := range []struct {
			text string
			want bool
		}{{"Nothing", false}, {shows, true}, {"Nothing", false}} {
			there.says(to, now.text)
			got, err := named(ctx, w.ws, boat)
			must(t, err)
			if got != now.want {
				t.Errorf("the text is %q, and names the picture: %v", now.text, got)
			}
		}
		there.says(to, shows)
		if got, err := named(ctx, there.ws, boat); err != nil || got {
			t.Errorf("a notebook's own text counts as one elsewhere: %v %v", got, err)
		}
	})
}

package syncer_test

import (
	"context"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// untidy is what a person is told, a day from now.
func (w *world) untidy(role string) *syncer.Untidy {
	w.t.Helper()
	w.after(1)
	defer w.after(0)
	u, err := w.svc.Untidy(context.Background(), w.users[role], w.ws)
	must(w.t, err)
	return u
}

func linkTo(note string) string { return "[A note](/notes?note=" + note + ")" }

// Tidy names what leads nowhere, and says nothing of what is there and out of sight.
func TestUntidyLinksAndFiles(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		home, yard := w.subnotebook("Home"), w.subnotebook("Yard")
		w.share(yard, true)
		file := func(in, name string) (string, string) {
			return fileOf(t)(w.svc.CreateFile(ctx, w.users["owner"], w.ws, syncer.NewFile{SubnotebookID: in, Name: name, Mime: "text/plain", StorageKey: "k-" + name, Size: 1}, syncer.Limits{}))
		}
		from, there, binned, hidden, gone := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("owner",
			op("note", from, later(1), newNote(yard, nil, "From")),
			op("note", there, later(1), newNote(yard, nil, "There")),
			op("note", binned, later(1), newNote(yard, nil, "Binned")),
			op("note", hidden, later(1), newNote(home, nil, "Hidden")))
		_, shows := w.attach(from, "boat")
		lost := uuid.NewString()
		kept, _ := file(yard, "kept.txt")
		dropped, _ := file(yard, "dropped.txt")
		w.says(from, linkTo(there)+linkTo(binned)+linkTo(hidden)+linkTo(gone)+linkTo(gone)+shows+
			"![x](/api/v1/notebooks/"+w.ws+"/attachments/"+lost+"/file) [f](/files?file="+dropped+")")
		w.all("owner",
			op("note_file", pairID(from, kept), later(2), map[string]any{"note_id": from, "file_id": kept, "added_by": w.users["owner"], "deleted_at": nil}),
			op("note_field", uuid.NewString(), later(2), fieldOn(there, nil, "See", "link", binned)),
			op("note", binned, later(3), deletedNow()), op("note", hidden, later(3), deletedNow()),
			op("file", dropped, later(3), deletedNow()))

		wantLinks := func(role string, want ...syncer.LostLink) {
			t.Helper()
			got := w.untidy(role).Links
			order := func(a, b syncer.LostLink) int {
				return slices.Compare([]string{a.Note, a.Target}, []string{b.Note, b.Target})
			}
			slices.SortFunc(got, order)
			slices.SortFunc(want, order)
			if !slices.Equal(got, want) {
				t.Errorf("%s: links %+v, want %+v", role, got, want)
			}
		}
		both := []syncer.LostLink{{Note: from, Target: binned, InTrash: true}, {Note: from, Target: gone}, {Note: there, Target: binned, InTrash: true}}
		// The guest isn't told that a note they can't see is in the trash.
		wantLinks("guest", both...)
		wantLinks("owner", append(both, syncer.LostLink{Note: from, Target: hidden, InTrash: true})...)
		files := w.untidy("guest").Files
		if want := []syncer.LostFile{{Note: from, Kind: "picture", ID: lost}, {Note: from, Kind: "file", ID: dropped, InTrash: true}}; !slices.Equal(files, want) {
			t.Errorf("files %+v, want %+v", files, want)
		}
		// Of a note that is in the trash itself nothing is said.
		w.all("owner", op("note", from, later(4), deletedNow()))
		wantLinks("owner", syncer.LostLink{Note: there, Target: binned, InTrash: true})
	})
}

func TestUntidyEmptyNotes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		home := w.subnotebook("Home")
		made := map[string]string{}
		note := func(name string, more map[string]any) string {
			id := uuid.NewString()
			made[id] = name
			w.all("owner", op("note", id, later(1), merge(newNote(home, nil, ""), more)))
			return id
		}
		note("empty", nil)
		note("titled", map[string]any{"title": "Boats"})
		note("tagged", map[string]any{"tags": []any{"boats"}})
		day := w.daily("owner", aDay)
		made[day.note] = "a day"
		w.all("owner", day.makes(later(1), aDay, true, nil)...)
		w.all("owner", op("note", uuid.NewString(), later(2), newNote(home, note("above another", nil), "Under")))
		w.all("owner", op("note_field", uuid.NewString(), later(2), fieldOn(note("with a field", nil), nil, "Place", "short_text", "")))
		w.attach(note("with a picture", nil), "boat")
		w.says(note("with words", nil), "Words")
		emptied := note("emptied", nil)
		w.says(emptied, "Words that were")
		w.says(emptied, "")
		var got []string
		for _, id := range w.untidy("owner").EmptyNotes {
			got = append(got, made[id])
		}
		if !slices.Equal(got, []string{"empty"}) {
			t.Errorf("called empty: %v", got)
		}
		// One made just now may be about to be written in.
		u, err := w.svc.Untidy(context.Background(), w.users["owner"], w.ws)
		must(t, err)
		if len(u.EmptyNotes) != 0 {
			t.Errorf("a note is called empty as soon as it is made: %v", u.EmptyNotes)
		}
		// A guest who may only read it isn't offered it.
		w.gives("guest", home, "viewer")
		if ids := w.untidy("guest").EmptyNotes; len(ids) != 0 {
			t.Errorf("a reader may tidy away %v", ids)
		}
	})
}

// A note that Tidy puts in the trash keeps its history, and stays where it is when there
// is something in it after all.
func TestTidyingAnEmptyNoteLosesNothing(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		home := w.subnotebook("Home")
		filled, emptied := uuid.NewString(), uuid.NewString()
		w.all("owner", op("note", filled, later(1), newNote(home, nil, "")), op("note", emptied, later(1), newNote(home, nil, "")))
		w.says(filled, "Words")
		w.says(emptied, "Words that were")
		w.says(emptied, "")
		kept := w.count("note_versions", "note_id = ?", emptied)
		for _, id := range []string{filled, emptied} {
			o := op("note", id, later(5), deletedNow())
			o.IfBlank, o.KeepHistory = true, true
			w.push("owner", o)
		}
		if n := w.count("notes", "id = ? AND deleted_at IS NULL", filled); n != 1 {
			t.Error("a note with words went to the trash as an empty one")
		}
		if n := w.count("notes", "id = ? AND deleted_at IS NOT NULL", emptied); n != 1 {
			t.Error("an empty note stayed")
		}
		if n := w.count("note_versions", "note_id = ?", emptied); n != kept || n == 0 {
			t.Errorf("%d versions are left of %d", n, kept)
		}
		w.all("owner", op("note", emptied, later(6), map[string]any{"deleted_at": nil}))
	})
}

// A file is used by any note that uses it in any way, seen or not, in the trash or not, and
// by what can be put back.
func TestFileUses(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		home, yard := w.subnotebook("Home"), w.subnotebook("Yard")
		w.share(yard, true)
		names, versions := map[string]string{}, map[string]string{}
		file := func(in, name string) string {
			id, version := fileOf(t)(w.svc.CreateFile(ctx, w.users["owner"], w.ws, syncer.NewFile{SubnotebookID: in, Name: name, Mime: "text/plain", StorageKey: "k-" + name, Size: 1}, syncer.Limits{}))
			names[id], versions[id] = name, version
			return id
		}
		note := func(in any) string {
			id := uuid.NewString()
			w.all("owner", op("note", id, later(1), newNote(in, nil, "Note")))
			return id
		}
		uses := func(note, file string) syncer.Op {
			return op("note_file", pairID(note, file), later(2), map[string]any{"note_id": note, "file_id": file, "added_by": w.users["owner"], "deleted_at": nil})
		}
		link := func(file string) string { return "[f](/files?file=" + file + ")" }
		file(home, "unused in Home")
		file(yard, "unused in Yard")
		attached, binned, cut, said, copied := note(yard), note(yard), note(yard), note(home), note(home)
		w.all("owner", uses(attached, file(yard, "attached")), uses(binned, file(yard, "attached to one in the trash")))
		wasOn := file(yard, "taken off a note")
		w.all("owner", uses(cut, wasOn))
		w.all("owner", op("note_file", pairID(cut, wasOn), later(3), deletedNow()), op("note", binned, later(3), deletedNow()))
		w.says(said, link(file(yard, "linked in a note out of sight")))
		shown := file(yard, "shown by its version")
		w.says(copied, "![f](/api/v1/notebooks/"+w.ws+"/file-versions/"+versions[shown]+"/file)")
		w.all("owner", threadOn(w.users["owner"], said, uuid.NewString(), uuid.NewString(), "See /files?file="+file(yard, "named in a comment"), later(3))...)
		field := syncer.NoteFieldID(said, "plan")
		w.all("owner", op("note_field", field, later(3), fieldOn(said, "plan", "Plan", "long_text", link(file(yard, "in a field taken off")))))
		w.all("owner", op("note_field", field, later(4), deletedNow()))
		w.all("owner", op("note_template", uuid.NewString(), later(3), map[string]any{"name": "Day", "color": "blue", "body": link(file(yard, "in a template")), "sort_key": "a0"}))
		w.all("owner", op("subnotebook", home, later(3), map[string]any{"description": link(file(yard, "in a description"))}))
		_, err := d.Exec(rebind(d, "INSERT INTO note_versions (id, notebook_id, note_id, actor_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
			uuid.NewString(), w.ws, said, w.users["owner"], link(file(yard, "in an older version")), "2026-12-01 10:00:00+00:00", "2026-12-01 10:00:00+00:00")
		must(t, err)
		want := func(role string, want ...string) {
			t.Helper()
			u, err := w.svc.FileUses(ctx, w.users[role], w.ws)
			must(t, err)
			used := map[string]bool{}
			for _, id := range u.Files {
				used[id] = true
			}
			var got []string
			for id, name := range names {
				if !used[id] {
					got = append(got, name)
				}
			}
			slices.Sort(got)
			if !slices.Equal(got, want) {
				t.Errorf("%s: unused are %v, want %v", role, got, want)
			}
			if !slices.Equal(u.Versions, []string{versions[shown]}) {
				t.Errorf("%s: the versions used are %v", role, u.Versions)
			}
		}
		want("owner", "taken off a note", "unused in Home", "unused in Yard")
		hidden := file(home, "linked in Home")
		w.says(attached, link(hidden))
		// A guest hears of no file that is out of their sight.
		u, err := w.svc.FileUses(ctx, w.users["guest"], w.ws)
		must(t, err)
		if slices.Contains(u.Files, hidden) || !slices.Contains(u.Files, shown) {
			t.Errorf("a guest hears of %v", u.Files)
		}
	})
}

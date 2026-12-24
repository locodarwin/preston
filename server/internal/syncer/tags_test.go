package syncer_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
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

func TestTagVectors(t *testing.T) {
	raw, err := os.ReadFile("../../../shared/tag-vectors.json")
	must(t, err)
	var v struct {
		Same, Differ     [][2]string
		Allowed, Refused []string
		Change           []struct {
			What, From, To string
			Tags, Want     []string
		}
	}
	must(t, json.Unmarshal(raw, &v))
	if len(v.Same) == 0 || len(v.Allowed) == 0 || len(v.Refused) == 0 || len(v.Change) == 0 {
		t.Fatal("no examples")
	}
	for _, c := range v.Same {
		if syncer.SameCase(c[0]) != syncer.SameCase(c[1]) {
			t.Errorf("%q and %q are two tags", c[0], c[1])
		}
	}
	for _, c := range v.Differ {
		if syncer.SameCase(c[0]) == syncer.SameCase(c[1]) {
			t.Errorf("%q and %q are one tag", c[0], c[1])
		}
	}
	for _, tag := range append(v.Allowed, strings.Repeat("é", 100)) {
		if err := syncer.CheckTag(tag); err != nil {
			t.Errorf("%q: %v", tag, err)
		}
	}
	for _, tag := range append(v.Refused, strings.Repeat("a", 101)) {
		if syncer.CheckTag(tag) == nil {
			t.Errorf("%q is allowed", tag)
		}
	}
	for _, c := range v.Change {
		got, changes := syncer.TagsChangedTo(c.Tags, c.From, c.To)
		if !slices.Equal(got, c.Want) || changes == slices.Equal(c.Tags, c.Want) {
			t.Errorf("%s: %v (%v), want %v", c.What, got, changes, c.Want)
		}
	}
}

func tagged(tags ...any) map[string]any { return map[string]any{"tags": append(list{}, tags...)} }

func (w *world) taggedNote(role, subnotebook string, tags ...any) string {
	w.t.Helper()
	f := tagged(tags...)
	if subnotebook != "" {
		f["subnotebook_id"] = subnotebook
	}
	return w.mustWrite(role, syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(f)}).ID
}

func (w *world) tagsOn(id string) string {
	w.t.Helper()
	return string(mustJSON(w.t, w.rowFields("note", id)["tags"]))
}

// tagList is what someone is told of the tags there are.
func (w *world) tagList(role string) string {
	w.t.Helper()
	tags, err := w.svc.Tags(context.Background(), w.users[role], w.ws)
	must(w.t, err)
	var out []string
	for _, t := range tags {
		out = append(out, fmt.Sprintf("%s %d %d", t.Tag, t.Notes, t.Own))
	}
	return strings.Join(out, ", ")
}

func (w *world) changeTag(role, tag, to string) (syncer.TagChanged, error) {
	w.t.Helper()
	return w.svc.ChangeTag(context.Background(), w.users[role], w.ws, syncer.TagChange{Tag: tag, To: to}, func(int) error { return nil })
}

// A note's tags are refused unless each is one, and none is there twice.
func TestTagsOfANote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		id := w.taggedNote("owner", w.subnotebook("Home"))
		if got := w.tagsOn(id); got != "[]" {
			t.Errorf("a new note's tags are %s", got)
		}
		many := list{}
		for i := range 51 {
			many = append(many, fmt.Sprint("t", i))
		}
		for what, c := range map[string]struct {
			tags    any
			message string
		}{
			"no list":              {"house", "must be a list"},
			"nothing":              {nil, "must not be empty"},
			"a number":             {list{2027}, "must be a string"},
			"two words":            {list{"a", "to do"}, "tag 2 may hold only"},
			"twice":                {list{"House", "house"}, "is there already"},
			"too many":             {many, "50 tags at most"},
			"too long":             {list{strings.Repeat("a", 101)}, "at most 100 characters"},
			"nothing at the slash": {list{"house/"}, "before and after"},
		} {
			wantRefused(t, what, w.push("owner", op("note", id, later(0), map[string]any{"tags": c.tags}))[0], c.message)
		}
		w.all("owner", op("note", id, later(1), tagged(many[:50]...)))
		w.all("owner", op("note", id, later(2), tagged("House/Roof", "2027")))
		if got := w.tagsOn(id); got != `["House/Roof","2027"]` {
			t.Errorf("the tags are %s", got)
		}
		// Nothing of the note but its tags says that they changed, and neither do words.
		w.all("owner", op("note_update", uuid.NewString(), later(3), typed(t, id, 7, "Buy #paint.")))
		if got := w.tagList("owner"); got != "2027 1 1, House 1 0, House/Roof 1 1" {
			t.Errorf("the tags there are: %s", got)
		}
		// Notes made since write it otherwise, and it is shown as the oldest has it.
		for range 5 {
			w.taggedNote("owner", "", "HOUSE/roof")
		}
		if got := w.tagList("owner"); got != "2027 1 1, House 6 0, House/Roof 6 6" {
			t.Errorf("the tags there are: %s", got)
		}
	})
}

// A device whose app is from before there were tags sends a note without them, changes
// it, and takes that back: the tags others gave it stay.
func TestAnOlderDeviceLeavesTagsAlone(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		id := uuid.NewString()
		old := newNote(w.subnotebook("Home"), nil, "Rose")
		if _, has := old["tags"]; has {
			t.Fatal("an older device names no tags")
		}
		w.all("owner", w.signed("owner", op("note", id, later(-50), old))...)
		w.all("member", op("note", id, later(-40), tagged("plan")))
		w.all("owner", op("note", id, later(0), map[string]any{"title": "Roses", "aliases": list{"R"}}))
		w.all("owner", op("note", id, later(1), map[string]any{"title": "Rose", "deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}))
		w.all("owner", op("note", id, later(2), map[string]any{"deleted_at": nil, "subnotebook_id": w.subnotebook("Away")}))
		if got := w.tagsOn(id); got != `["plan"]` {
			t.Errorf("the tags are %s", got)
		}
	})
}

// What tags there are, and on how many notes, is what each person sees of the notes: a
// tag that is only in someone's Unfiled or in a private subnotebook is nobody else's to
// learn of, and changing it changes and tells of nothing.
func TestTagsAreOfTheNotesOneSees(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		w.joins("reader", "guest")
		w.joins("editor", "guest")
		w.joins("commenter", "guest")
		home, read, private := w.subnotebook("Home"), w.subnotebook("Read"), w.subnotebook("Private")
		w.gives("guest", home, "editor")
		w.gives("reader", read, "reader")
		w.gives("commenter", read, "commenter")
		w.gives("editor", private, "editor")
		w.taggedNote("owner", home, "house/roof", "plan")
		w.taggedNote("owner", home, "House")
		w.taggedNote("owner", read, "house", "read-only")
		hidden := w.taggedNote("owner", private, "house", "secret/plot")
		must(t, w.private(private))
		unfiled := w.taggedNote("member", "", "house", "diary")
		gone := w.taggedNote("owner", home, "binned")
		w.all("owner", op("note", gone, later(0), deletedNow()))
		shut := w.subnotebook("Shut")
		w.taggedNote("owner", shut, "house", "shut")
		w.all("owner", op("subnotebook", shut, later(0), deletedNow()))

		for role, want := range map[string]string{
			"owner":     "house 4 3, house/roof 1 1, plan 1 1, read-only 1 1, secret 1 0, secret/plot 1 1",
			"member":    "diary 1 1, house 4 3, house/roof 1 1, plan 1 1, read-only 1 1",
			"guest":     "house 2 1, house/roof 1 1, plan 1 1",
			"reader":    "house 1 1, read-only 1 1",
			"commenter": "house 1 1, read-only 1 1",
			"editor":    "house 1 1, secret 1 0, secret/plot 1 1",
		} {
			if got := strings.ToLower(w.tagList(role)); got != want {
				t.Errorf("%s: %s\nwant %s", role, got, want)
			}
		}
		// Someone who is in the notebook no more, or never was, is told nothing.
		if _, err := w.svc.Tags(context.Background(), uuid.NewString(), w.ws); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("a stranger: %v", err)
		}
		for _, role := range []string{"member", "guest", "reader", "commenter"} {
			seq := w.seq()
			for _, tag := range []string{"secret", "secret/plot", "never-was"} {
				if got, err := w.changeTag(role, tag, "found"); err != nil || got != (syncer.TagChanged{}) {
					t.Errorf("%s changes %s: %+v, %v", role, tag, got, err)
				}
			}
			if w.seq() != seq {
				t.Errorf("%s changed something", role)
			}
		}
		// Only what one may edit changes, and what one sees but may not is counted.
		for _, c := range []struct {
			role string
			want syncer.TagChanged
		}{
			{"reader", syncer.TagChanged{CannotChange: 1}},
			{"commenter", syncer.TagChanged{CannotChange: 1}},
			{"guest", syncer.TagChanged{Changed: 2}},
			{"editor", syncer.TagChanged{Changed: 1}},
			{"member", syncer.TagChanged{Changed: 2}},
			{"owner", syncer.TagChanged{}},
		} {
			if got, err := w.changeTag(c.role, "house", "home"); err != nil || got != c.want {
				t.Errorf("%s: %+v, %v, want %+v", c.role, got, err, c.want)
			}
		}
		if got := w.tagsOn(hidden); got != `["home","secret/plot"]` {
			t.Errorf("the hidden note has %s", got)
		}
		if got := string(mustJSON(t, w.rowFieldsAs("member", "note", unfiled)["tags"])); got != `["home","diary"]` {
			t.Errorf("the unfiled note has %s", got)
		}
	})
}

// private makes a subnotebook private.
func (w *world) private(id string) error {
	_, err := w.st.DB().ExecContext(context.Background(), rebind(w.st.DB(), "UPDATE subnotebooks SET private = TRUE WHERE id = ?"), id)
	return err
}

// Renaming, merging and taking off: on every live note that is not locked, with the tags
// inside, leaving titles and texts, and with a line in each note's history.
func TestChangingATagEverywhere(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		home := w.subnotebook("Home")
		a := w.taggedNote("owner", home, "house/roof", "plan")
		b := w.taggedNote("owner", home, "home", "House", "x")
		locked := w.taggedNote("owner", home, "house")
		gone := w.taggedNote("owner", home, "house")
		w.all("owner", op("note_update", uuid.NewString(), later(0), typed(t, a, 7, "A #house on a hill.")))
		w.all("owner", op("note", locked, later(1), map[string]any{"locked_by": w.users["owner"]}))
		w.all("owner", op("note", gone, later(1), deletedNow()))
		body := w.rowFields("note", a)["body"]

		long := strings.Repeat("h", 99)
		for _, c := range []struct{ tag, to, field string }{
			{"", "home", "tag"}, {"a b", "home", "tag"}, {"house", "a b", "to"}, {"house", "house/old", "to"}, {"House", "house/old/x", "to"}, {"house", long, "to"},
		} {
			_, err := w.changeTag("owner", c.tag, c.to)
			if e, ok := err.(*apperr.Error); !ok || e.Kind != apperr.Invalid || e.Field != c.field {
				t.Errorf("%q to %q: %v, want it refused for %s", c.tag, c.to, err, c.field)
			}
		}
		if got := w.tagsOn(a) + w.tagsOn(b); got != `["house/roof","plan"]["home","House","x"]` {
			t.Fatalf("a refused change changed %s", got)
		}

		got, err := w.changeTag("member", "HOUSE", "Home")
		if err != nil || got != (syncer.TagChanged{Changed: 2, CannotChange: 1}) {
			t.Fatalf("a merge: %+v, %v", got, err)
		}
		if w.tagsOn(a) != `["Home/roof","plan"]` || w.tagsOn(b) != `["home","x"]` || w.tagsOn(locked) != `["house"]` {
			t.Errorf("merged: %s %s %s", w.tagsOn(a), w.tagsOn(b), w.tagsOn(locked))
		}
		if now := w.rowFields("note", a)["body"]; now != body || w.rowFields("note", a)["title"] != "" {
			t.Errorf("the text is %q, and was %q", now, body)
		}
		if got, err = w.changeTag("owner", "home", ""); err != nil || got.Changed != 2 || w.tagsOn(a) != `["plan"]` || w.tagsOn(b) != `["x"]` {
			t.Errorf("taken off: %+v, %v: %s %s", got, err, w.tagsOn(a), w.tagsOn(b))
		}

		// The history says what became of them, by whom.
		versions, err := w.svc.NoteVersions(context.Background(), w.users["owner"], w.ws, a)
		must(t, err)
		var said []string
		for _, v := range versions {
			if v.Event != "" {
				said = append(said, fmt.Sprint(v.ActorName, " ", v.Event, " ", v.Added, v.Removed, v.Body))
			}
		}
		if want := []string{"owner tagged [] [Home/roof]", "member tagged [Home/roof] [house/roof]"}; !slices.Equal(said, want) {
			t.Errorf("the history says %q, want %q", said, want)
		}
		// The note in the trash comes back with the tag it had.
		w.all("owner", op("note", gone, later(5), map[string]any{"deleted_at": nil}))
		if w.tagsOn(gone) != `["house"]` {
			t.Errorf("out of the trash with %s", w.tagsOn(gone))
		}
	})
}

// More notes than one request changes are changed by asking again, and a request that is
// over someone's limit changes none.
func TestChangingATagOnManyNotes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		home := w.subnotebook("Home")
		var ops []syncer.Op
		for range syncer.MaxTagNotes + 5 {
			ops = append(ops, op("note", uuid.NewString(), later(0), merge(newNote(home, nil, "N"), tagged("house"))))
		}
		w.all("owner", w.signed("owner", ops...)...)
		over := &apperr.Error{Kind: apperr.TooMany, Message: "wait"}
		asked := 0
		_, err := w.svc.ChangeTag(context.Background(), w.users["owner"], w.ws, syncer.TagChange{Tag: "house"}, func(n int) error { asked = n; return over })
		if err != over || asked != syncer.MaxTagNotes || w.tagList("owner") != fmt.Sprintf("house %d %[1]d", syncer.MaxTagNotes+5) {
			t.Errorf("over the limit for %d: %v, and the tags are %s", asked, err, w.tagList("owner"))
		}
		for _, want := range []syncer.TagChanged{{Changed: syncer.MaxTagNotes, Left: 5}, {Changed: 5}, {}} {
			if got, err := w.changeTag("owner", "house", "home"); err != nil || got != want {
				t.Errorf("%+v, %v, want %+v", got, err, want)
			}
		}
	})
}

// Two devices that were offline each give a note a tag, and one renames another on it.
func TestARenameAndATagAddedOffline(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		id := w.taggedNote("owner", w.subnotebook("Home"), "house")
		add := op("note", id, later(-5000), tagged("house", "offline"))
		add.Was = fields(tagged("house"))
		_, err := w.changeTag("owner", "house", "home")
		must(t, err)
		w.all("member", add)
		if got := w.tagsOn(id); got != `["home","offline"]` {
			t.Errorf("the tags are %s", got)
		}
	})
}

// A template chosen offline brings as many of its tags as the note has room for by then,
// and whoever chose it is told. What others put on the note stays.
func TestATemplateBringsTheTagsThatFit(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		home := w.subnotebook("Home")
		var many list
		for i := range 48 {
			many = append(many, fmt.Sprint("t", i))
		}
		template := w.template("owner", "Repair", many...)
		choose := func(id string) syncer.Op {
			o := op("note", id, later(-5000), merge(tagged(append(list{"mine"}, many...)...), map[string]any{"template_id": template}))
			o.Was = fields(tagged("mine"))
			return o
		}
		for _, c := range []struct {
			elsewhere list
			has       int
			said      string
		}{
			{list{"mine", "a"}, 50, ""},
			{list{"mine", "a", "b"}, 50, "1 of the template's tags was left out"},
			{list{"a", "b", "c", "d", "e"}, 50, "3 of the template's tags were left out"},
		} {
			id := uuid.NewString()
			w.all("owner", w.signed("owner", op("note", id, later(-60000), merge(newNote(home, nil, "Gutter"), tagged("mine"))))...)
			w.all("owner", op("note", id, later(-1000), tagged(c.elsewhere...)))
			res := w.push("member", choose(id))[0]
			var tags []string
			must(t, json.Unmarshal([]byte(w.tagsOn(id)), &tags))
			if res.Status != "applied" || len(tags) != c.has || !strings.Contains(res.Message, c.said) || (c.said == "") != (res.Message == "") {
				t.Errorf("%v: %s %q, and %d tags", c.elsewhere, res.Status, res.Message, len(tags))
			}
			for _, tag := range c.elsewhere {
				if !slices.Contains(tags, tag.(string)) {
					t.Errorf("%v: #%s is gone", c.elsewhere, tag)
				}
			}
			if got := w.rowFields("note", id)["template_id"]; got != template {
				t.Errorf("%v: the template is %v", c.elsewhere, got)
			}
		}
		// A tag by itself is refused, as there is nothing else to take.
		full := w.taggedNote("owner", home, append(list{"mine", "a"}, many...)...)
		add := op("note", full, later(0), tagged("mine", "more"))
		add.Was = fields(tagged("mine"))
		wantRefused(t, "one more", w.push("member", add)[0], "50")
	})
}

// A note keeps its tags wherever it goes: to another subnotebook, to someone's Unfiled,
// with a subnotebook to another notebook, and in a copy of one.
func TestTagsGoWithANote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		w.joins("else", "member")
		a, b := w.subnotebook("A"), w.subnotebook("B")
		id := w.taggedNote("owner", a, "house/roof")
		for _, to := range []string{b, "", a} {
			_, err := w.svc.MoveNotes(context.Background(), w.users["owner"], w.ws, syncer.NoteMove{NoteIDs: []string{id}, SubnotebookID: to})
			must(t, err)
			if got := w.tagsOn(id); got != `["house/roof"]` {
				t.Errorf("moved to %q with %s", to, got)
			}
		}
		if got := w.tagList("else"); got != "house 1 0, house/roof 1 1" {
			t.Errorf("another member is told %s", got)
		}
		ctx, private := context.Background(), true
		mine := func(name, tag string) string {
			p := uuid.NewString()
			w.all("else", op("subnotebook", p, later(0), newSubnotebook(name)))
			w.taggedNote("else", p, tag)
			return p
		}
		must(t, w.svc.MoveSubnotebook(ctx, w.users["else"], w.ws, mine("C", "taken"), syncer.SubnotebookMove{NotebookID: w.personal("else"), Private: &private}))
		must(t, w.private(mine("D", "copied")))
		must(t, w.svc.ReturnPrivateSubnotebooks(ctx, w.ws, w.users["owner"]))
		if got := w.in(w.personal("else")).tagList("else"); got != "copied 1 1, taken 1 1" {
			t.Errorf("in their own notebook: %s", got)
		}
	})
}

func (w *world) template(role, name string, tags ...any) string {
	w.t.Helper()
	return w.mustWrite(role, syncer.Write{Entity: "note_template", Mode: syncer.Create, Fields: fields(merge(tagged(tags...), map[string]any{"name": name}))}).ID
}

func (w *world) templateTags(id string) string {
	w.t.Helper()
	return string(mustJSON(w.t, w.rowFields("note_template", id)["tags"]))
}

// The tags of templates are there for those who see templates, are no notes, and change
// with a tag that is changed everywhere. A guest is told nothing of them.
func TestTagsOfTemplates(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		home := w.subnotebook("Home")
		w.gives("guest", home, "editor")
		note := w.taggedNote("owner", home, "house")
		repair := w.template("owner", "Repair", "House/roof", "plan")
		gone := w.template("owner", "Gone", "house", "binned")
		w.all("owner", op("note_template", gone, later(0), deletedNow()))
		wantRefused(t, "no tag", w.push("owner", op("note_template", repair, later(0), tagged("to do")))[0], "may hold only")

		for role, want := range map[string]string{
			"owner":  "house 1 1, house/roof 0 0, plan 0 0",
			"member": "house 1 1, house/roof 0 0, plan 0 0",
			"guest":  "house 1 1",
		} {
			if got := strings.ToLower(w.tagList(role)); got != want {
				t.Errorf("%s: %s\nwant %s", role, got, want)
			}
		}
		for _, c := range []struct {
			role, tag, to string
			want          syncer.TagChanged
			template      string
		}{
			{"guest", "plan", "found", syncer.TagChanged{}, `["House/roof","plan"]`},
			{"guest", "house", "home", syncer.TagChanged{Changed: 1}, `["House/roof","plan"]`},
			{"member", "house", "home", syncer.TagChanged{Templates: 1}, `["home/roof","plan"]`},
			{"member", "plan", "home/roof", syncer.TagChanged{Templates: 1}, `["home/roof"]`},
			{"owner", "home", "", syncer.TagChanged{Changed: 1, Templates: 1}, `[]`},
		} {
			if got, err := w.changeTag(c.role, c.tag, c.to); err != nil || got != c.want || w.templateTags(repair) != c.template {
				t.Errorf("%s calls %s %q: %+v, %v, and the template has %s", c.role, c.tag, c.to, got, err, w.templateTags(repair))
			}
		}
		if got := w.tagsOn(note); got != "[]" {
			t.Errorf("the note has %s", got)
		}
		w.all("owner", op("note_template", gone, later(5), map[string]any{"deleted_at": nil}))
		if got := w.templateTags(gone); got != `["house","binned"]` {
			t.Errorf("out of the trash with %s", got)
		}
	})
}

// A note made from a template over the API starts with its tags, and later changes of the
// template change no note. Someone who sees no templates is told nothing of one.
func TestANoteStartsWithItsTemplatesTags(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		home := w.subnotebook("Home")
		w.gives("guest", home, "editor")
		template := w.template("owner", "Repair", "house", "plan")
		create := func(role string, more map[string]any) (string, error) {
			rec, _, err := w.write(role, syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(merge(map[string]any{"subnotebook_id": home, "template_id": template}, more))})
			if err != nil {
				return "", err
			}
			return rec.ID, nil
		}
		from, err := create("member", nil)
		must(t, err)
		own, err := create("member", tagged("mine"))
		must(t, err)
		w.all("owner", op("note_template", template, later(1), tagged("other")))
		if w.tagsOn(from) != `["house","plan"]` || w.tagsOn(own) != `["mine"]` {
			t.Errorf("the notes have %s and %s", w.tagsOn(from), w.tagsOn(own))
		}
		if id, err := create("guest", nil); err == nil && w.tagsOn(id) != "[]" {
			t.Errorf("a guest learns of a template's tags: %s", w.tagsOn(id))
		}
		// One in the trash is taken for a note as any other is, so it gives its tags too.
		w.all("owner", op("note_template", template, later(2), deletedNow()))
		binned, err := create("member", nil)
		must(t, err)
		if w.tagsOn(binned) != `["other"]` || w.rowFields("note", binned)["template_id"] != template {
			t.Errorf("of a template in the trash the note has %s", w.tagsOn(binned))
		}
		if id, err := create("guest", nil); err == nil && w.tagsOn(id) != "[]" {
			t.Errorf("a guest learns of the tags of a template in the trash: %s", w.tagsOn(id))
		}
		if _, err := create("member", map[string]any{"template_id": uuid.NewString()}); err == nil {
			t.Error("a note is made from a template there is none of")
		}
	})
}

// Two devices that were offline each give a template a tag, and one from before there were
// tags changes its name: both tags are there after.
func TestTagsOfATemplateMerge(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		id := w.template("owner", "Repair", "house")
		add := func(tag string, at int) syncer.Op {
			o := op("note_template", id, later(at), tagged("house", tag))
			o.Was = fields(tagged("house"))
			return o
		}
		w.all("owner", add("late", 10))
		w.all("member", add("early", -10))
		w.all("member", op("note_template", id, later(20), map[string]any{"name": "Repairs", "fields": list{}}))
		got := w.templateTags(id)
		for _, tag := range []string{"house", "late", "early"} {
			if !strings.Contains(got, `"`+tag+`"`) {
				t.Errorf("the tags are %s, without %s", got, tag)
			}
		}
	})
}

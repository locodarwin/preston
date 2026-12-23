package syncer_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

func hashOf(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// novel is a book with a chapter of two scenes and a dedication before it.
type novel struct {
	*world
	book, matter, chapter, one, two string
	// rows are the updates to each section's document that its devices have.
	rows map[string][][]byte
}

func newNovel(t *testing.T, d *db.DB) *novel {
	t.Helper()
	n := &novel{world: newWorld(t, d), rows: map[string][][]byte{}}
	n.book = n.project("The Lantern")
	for _, id := range []*string{&n.matter, &n.chapter, &n.one, &n.two} {
		*id = uuid.NewString()
	}
	n.all("owner",
		op("project", n.book, later(0), map[string]any{"subtitle": "A tide story", "author_name": "Ada Vale"}),
		op("section", n.matter, later(0), merge(newSection(n.book, "Dedication"), map[string]any{"kind": "matter", "role": "dedication", "sort_key": "a0"})),
		op("section", n.chapter, later(0), merge(newSection(n.book, "One"), map[string]any{"kind": "chapter", "sort_key": "a1"})),
		op("section", n.one, later(1), merge(sectionIn(n.book, n.chapter, "Arrival"), map[string]any{"sort_key": "a0", "synopsis": "She lands."})),
		op("section", n.two, later(1), merge(sectionIn(n.book, n.chapter, "The gate"), map[string]any{"sort_key": "a1"})),
	)
	n.types("owner", n.matter, "For Tam")
	n.types("owner", n.one, "She came ashore.\n\nNobody saw her.")
	n.types("owner", n.two, "The gate was *shut*.")
	return n
}

// types makes a section's text md, as an edit of the document its devices
// have, and returns the op without sending it with unsent.
func (n *novel) typing(role, id, md string) syncer.Op {
	n.t.Helper()
	u := edit(n.t, map[string]uint64{"owner": 21, "member": 22}[role], md, n.rows[id]...)
	n.rows[id] = append(n.rows[id], u)
	return op("section_update", uuid.NewString(), later(0), sectionRow(id, u))
}

func (n *novel) types(role, id, md string) {
	n.t.Helper()
	n.all(role, n.typing(role, id, md))
}

func (n *novel) make(role string, d syncer.NewDraft) (*syncer.Record, error) {
	d.ProjectID = n.book
	rec, _, err := n.svc.MakeDraft(context.Background(), n.users[role], n.ws, d)
	return rec, err
}

func (n *novel) freeze(name string) string {
	n.t.Helper()
	rec, err := n.make("owner", syncer.NewDraft{Name: name})
	must(n.t, err)
	return rec.ID
}

// contents is all that is in a draft, as text to compare.
func (w *world) contents(draft string) string {
	w.t.Helper()
	ctx := context.Background()
	sections, err := w.svc.DraftSections(ctx, w.users["owner"], w.ws, draft)
	must(w.t, err)
	texts, err := w.svc.DraftTexts(ctx, w.users["owner"], w.ws, draft, nil)
	must(w.t, err)
	of := map[string]string{}
	for _, t := range texts {
		of[t.Hash] = t.Text
	}
	var out strings.Builder
	for _, x := range sections {
		text, ok := of[x.Hash]
		if !ok {
			w.t.Errorf("the draft lacks the text of %q", x.Title)
		}
		_, _ = fmt.Fprintf(&out, "%+v %q\n", x, text)
	}
	return out.String()
}

// text is a book as it is now: its live sections in reading order, each with
// its place, details and text.
func (w *world) text(project string) string {
	w.t.Helper()
	inside := map[string][]map[string]any{}
	for id, f := range w.sees("owner") {
		if f["project_id"] == project && f["kind"] != nil && f["synopsis"] != nil && f["deleted_at"] == nil {
			parent, _ := f["parent_id"].(string)
			f["id"] = id
			inside[parent] = append(inside[parent], f)
		}
	}
	var out strings.Builder
	var walk func(parent string, depth int)
	walk = func(parent string, depth int) {
		list := inside[parent]
		slices.SortFunc(list, func(a, b map[string]any) int { return strings.Compare(a["sort_key"].(string), b["sort_key"].(string)) })
		for _, f := range list {
			_, _ = fmt.Fprintf(&out, "%d %v %v/%v %q %q %v %v %v %q\n", depth, f["id"], f["kind"], f["role"], f["title"], f["synopsis"], f["numbered"], f["included"], f["sort_key"], f["body"])
			walk(f["id"].(string), depth+1)
		}
	}
	walk("", 1)
	return out.String()
}

func (n *novel) restore(draft string) string {
	n.t.Helper()
	before, err := n.svc.RestoreDraft(context.Background(), n.users["owner"], n.ws, draft, "", nil)
	must(n.t, err)
	return before.ID
}

// A draft holds the whole book in reading order, and reaches devices as a row.
func TestADraftHoldsTheBook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		gone := uuid.NewString()
		n.all("owner", op("section", gone, later(2), sectionIn(n.book, n.chapter, "Cut")), op("section", gone, later(3), deletedNow()))
		start := n.seq()
		rec, err := n.make("member", syncer.NewDraft{Name: "Draft 1", Note: "For Tam to read"})
		must(t, err)
		f := rec.Fields
		if f["name"] != "Draft 1" || f["note"] != "For Tam to read" || f["words"] != int64(10) || f["sections"] != int64(4) || f["automatic"] != false || f["created_by"] != n.users["member"] {
			t.Errorf("the draft is %v", f)
		}
		if got := string(mustJSON(t, f["book"])); got != `{"title":"The Lantern","subtitle":"A tide story","author":"Ada Vale"}` {
			t.Errorf("its title page says %s", got)
		}
		if got := n.pulled("owner", start); !strings.Contains(got, `"Draft 1"`) || !strings.Contains(got, `"words":10`) {
			t.Errorf("another device hears %s", got)
		}
		sections, err := n.svc.DraftSections(ctx, n.users["owner"], n.ws, rec.ID)
		must(t, err)
		want := []syncer.DraftSection{
			{ID: n.matter, Kind: "matter", Role: "dedication", Title: "Dedication", Numbered: true, Included: true, SortKey: "a0", Hash: hashOf("For Tam"), Words: 2},
			{ID: n.chapter, Kind: "chapter", Title: "One", Numbered: true, Included: true, SortKey: "a1", Hash: hashOf("")},
			{ID: n.one, ParentID: n.chapter, Kind: "scene", Title: "Arrival", Synopsis: "She lands.", Numbered: true, Included: true, SortKey: "a0", Hash: hashOf("She came ashore.\n\nNobody saw her."), Words: 6},
			{ID: n.two, ParentID: n.chapter, Kind: "scene", Title: "The gate", Numbered: true, Included: true, SortKey: "a1", Hash: hashOf("The gate was *shut*."), Words: 4},
		}
		if !reflect.DeepEqual(sections, want) {
			t.Errorf("it holds\n%+v, want\n%+v", sections, want)
		}
		asked, err := n.svc.DraftTexts(ctx, n.users["owner"], n.ws, rec.ID, []string{hashOf("For Tam"), hashOf("nowhere")})
		must(t, err)
		if !slices.Equal(asked, []syncer.DraftText{{Hash: hashOf("For Tam"), Text: "For Tam"}}) {
			t.Errorf("asked for one text and one it lacks, it gives %v", asked)
		}

		// A second draft of the same text keeps nothing twice.
		texts := n.count("draft_texts", "1 = 1")
		n.freeze("Draft 2")
		if got := n.count("draft_texts", "1 = 1"); got != texts || texts != 5 { // a synopsis is one
			t.Errorf("a draft with nothing changed has %d texts beside %d", got, texts)
		}
		if _, err := n.make("owner", syncer.NewDraft{Name: ""}); apperr.KindOf(err) != apperr.Invalid {
			t.Errorf("a draft without a name: %v", err)
		}
		empty := &novel{world: n.world, book: n.project("Empty")}
		if _, err := empty.make("owner", syncer.NewDraft{Name: "Draft 1"}); apperr.KindOf(err) != apperr.Invalid {
			t.Errorf("a draft of nothing: %v", err)
		}
	})
}

// Whatever happens to the book, to the draft's row, or is tried through the
// calls that change rows, what is in a draft stays as it was made.
func TestNothingChangesWhatIsInADraft(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		draft := n.freeze("Draft 1")
		was := n.contents(draft)
		row := n.rowFields("draft", draft)

		n.types("owner", n.one, "All of it written over.")
		n.all("owner", op("section", n.one, later(5), map[string]any{"title": "Changed", "sort_key": "a5", "synopsis": "Changed"}),
			op("section", n.two, later(5), deletedNow()), op("project", n.book, later(5), map[string]any{"name": "Changed"}))
		for name, val := range map[string]any{
			"project_id": n.project("Other"), "created_by": n.users["member"], "made_at": "2020-01-01T00:00:00Z", "words": 1, "sections": 1,
			"book": map[string]any{"title": "x", "subtitle": "", "author": ""}, "automatic": true, "texts": "x",
		} {
			for _, role := range []string{"owner", "member"} {
				if res := n.push(role, op("draft", draft, later(9), map[string]any{name: val})); res[0].Status != "rejected" {
					t.Errorf("%s sets %s of a draft: %+v", role, name, res[0])
				}
				if _, _, err := n.write(role, syncer.Write{Entity: "draft", ID: draft, Mode: syncer.Update, Fields: fields(map[string]any{name: val})}); err == nil {
					t.Errorf("%s sets %s of a draft through the API", role, name)
				}
			}
		}
		made := op("draft", uuid.NewString(), later(9), row)
		if res := n.push("owner", made); res[0].Status != "rejected" || n.count("drafts", "id = ?", made.ID) != 0 {
			t.Errorf("a device makes a draft's row itself: %+v", res[0])
		}
		for _, entity := range []string{"draft_section", "draft_sections", "draft_text"} {
			if res := n.push("owner", op(entity, draft, later(9), map[string]any{"title": "x"})); res[0].Status != "rejected" {
				t.Errorf("%s through sync: %+v", entity, res[0])
			}
		}
		// Sent again with other sections, a draft is still the one it was.
		again, err := n.make("owner", syncer.NewDraft{ID: draft, Name: "Other", Sections: []syncer.DraftSection{{ID: uuid.NewString(), Kind: "scene", SortKey: "a0", Hash: hashOf("For Tam")}}})
		must(t, err)
		if again.Fields["name"] != "Draft 1" {
			t.Errorf("sent again it is %v", again.Fields)
		}
		// Texts sent for another draft do not touch it either.
		must(t, n.svc.AddDraftTexts(ctx, n.users["owner"], n.ws, n.book, []syncer.DraftText{{Hash: hashOf("For Tam"), Text: "For Tam"}, {Hash: hashOf("new"), Text: "new"}}))

		// Its name, note and stay in the trash can change, and nothing else does.
		n.all("member", op("draft", draft, later(10), map[string]any{"name": "First", "note": "Sent out"}))
		n.all("owner", op("draft", draft, later(11), deletedNow()), op("draft", draft, later(12), map[string]any{"deleted_at": nil}))
		n.restore(draft)
		if got := n.contents(draft); got != was {
			t.Errorf("it holds\n%s\nand held\n%s", got, was)
		}
		now := n.rowFields("draft", draft)
		row["name"], row["note"] = "First", "Sent out"
		if !reflect.DeepEqual(now, row) {
			t.Errorf("its row is\n%v, want\n%v", now, row)
		}
	})
}

// What each role may do with drafts, and that someone who may not see one
// hears the same as of one that is not there.
func TestWhoMayDoWhatWithDrafts(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		draft := n.freeze("Draft 1")
		clock := 0
		tick := func() string { clock++; return later(100 + clock) }
		for _, c := range []struct {
			who, role                 string
			read, make, delete, knows bool
		}{
			{"owner", "", true, true, true, true},
			{"member", "", true, true, false, true},
			{"guest", "co_author", true, true, false, true},
			{"guest", "editor", true, false, false, true},
			{"guest", "commenter", false, false, false, true},
			{"guest", "reader", false, false, false, true},
			{"guest", "", false, false, false, false},
		} {
			if c.role != "" {
				must(t, n.st.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: n.book, UserID: n.users["guest"], Role: c.role, Now: store.Now()}))
			} else {
				_, err := n.st.DeleteProjectPerson(ctx, sqlitedb.DeleteProjectPersonParams{ProjectID: n.book, UserID: n.users["guest"]})
				must(t, err)
			}
			name, user := c.who+" "+c.role, n.users[c.who]
			// For each call, how it answers for the draft or book and for one that never was.
			calls := map[string]func(book, draft string) error{
				"sections": func(_, draft string) error { _, err := n.svc.DraftSections(ctx, user, n.ws, draft); return err },
				"texts":    func(_, draft string) error { _, err := n.svc.DraftTexts(ctx, user, n.ws, draft, nil); return err },
				"restore":  func(_, draft string) error { _, err := n.svc.RestoreDraft(ctx, user, n.ws, draft, "", nil); return err },
				"make": func(book, _ string) error {
					_, _, err := n.svc.MakeDraft(ctx, user, n.ws, syncer.NewDraft{ProjectID: book, Name: "Another"})
					return err
				},
				"send texts": func(book, _ string) error {
					return n.svc.AddDraftTexts(ctx, user, n.ws, book, []syncer.DraftText{{Hash: hashOf("x"), Text: "x"}})
				},
			}
			for what, call := range calls {
				may := c.make
				if what == "sections" || what == "texts" {
					may = c.read
				}
				err := call(n.book, draft)
				switch never := call(uuid.NewString(), uuid.NewString()); {
				case may && err != nil:
					t.Errorf("%s may %s, and hears %v", name, what, err)
				case !may && err == nil:
					t.Errorf("%s may not %s, and did", name, what)
				case !may && (!c.knows || !c.read && what != "make" && what != "send texts") && (never == nil || err.Error() != never.Error() || apperr.KindOf(err) != apperr.NotFound):
					t.Errorf("%s: %s of a hidden one answers %v, of one that never was %v", name, what, err, never)
				case !may && c.read && apperr.KindOf(err) != apperr.Forbidden:
					t.Errorf("%s: %s answers %v, want that the role does not allow it", name, what, err)
				}
			}
			if _, sees := n.sees(c.who)[draft]; sees != c.read {
				t.Errorf("%s has the draft's row: %v", name, sees)
			}
			if got := n.push(c.who, op("draft", draft, tick(), map[string]any{"note": name}))[0].Status == "applied"; got != c.make {
				t.Errorf("%s changes its note: %v", name, got)
			}
			if got := n.push(c.who, op("draft", draft, tick(), deletedNow()))[0].Status == "applied"; got != c.delete {
				t.Errorf("%s deletes it: %v", name, got)
			}
			n.all("owner", op("draft", draft, tick(), deletedNow()))
			if got := n.push(c.who, op("draft", draft, tick(), map[string]any{"deleted_at": nil}))[0].Status == "applied"; got != c.delete {
				t.Errorf("%s brings it back: %v", name, got)
			}
			n.all("owner", op("draft", draft, tick(), map[string]any{"deleted_at": nil}))
		}
	})
}

// A device that froze its own copy sends the list, is asked for the texts the
// server lacks, and the draft appears whole or not at all.
func TestADraftFrozenOnADevice(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		id, unsynced := uuid.NewString(), uuid.NewString()
		at := time.Now().Add(-3 * time.Hour).UTC().Truncate(time.Millisecond)
		mine := func() syncer.NewDraft {
			return syncer.NewDraft{ID: id, Name: "On the train", MadeAt: at, Book: &syncer.DraftBook{Title: "The Lantern, earlier"}, Sections: []syncer.DraftSection{
				{ID: unsynced, ParentID: n.chapter, Kind: "scene", Title: "Never sent", SortKey: "a5", Numbered: true, Included: true, Hash: hashOf("Only on the device.")},
				{ID: n.one, ParentID: n.chapter, Kind: "scene", Title: "Arrival", SortKey: "a0", Numbered: true, Included: true, Hash: hashOf("She came ashore.\n\nNobody saw her.")},
				{ID: n.chapter, Kind: "chapter", Title: "One", SortKey: "a1", Numbered: true, Included: true, Hash: hashOf("")},
				{ID: n.two, ParentID: n.chapter, Kind: "scene", Title: "The gate", SortKey: "a1", Numbered: true, Hash: hashOf("Shut, it was.")},
			}}
		}
		start := n.seq()
		_, err := n.make("owner", mine())
		var missing *syncer.TextsMissing
		if !errors.As(err, &missing) || !slices.Equal(missing.Hashes, []string{hashOf("Shut, it was."), hashOf("Only on the device.")}) {
			t.Fatalf("the server asks for %v (%v)", missing, err)
		}
		if n.count("drafts", "1 = 1")+n.count("draft_sections", "1 = 1")+n.count("draft_texts", "1 = 1") != 0 || n.seq() != start {
			t.Errorf("part of a draft was kept")
		}
		send := func(texts ...syncer.DraftText) error {
			return n.svc.AddDraftTexts(ctx, n.users["owner"], n.ws, n.book, texts)
		}
		for what, bad := range map[string]syncer.DraftText{
			"another hash": {Hash: hashOf("x"), Text: "Shut, it was."}, "a NUL": {Hash: hashOf("a\x00"), Text: "a\x00"},
			"too long": {Hash: hashOf(strings.Repeat("a", 1_000_001)), Text: strings.Repeat("a", 1_000_001)},
		} {
			if err := send(bad); apperr.KindOf(err) != apperr.Invalid {
				t.Errorf("a text with %s: %v", what, err)
			}
		}
		// One of the two, and then the answer to the other was lost: it is
		// sent twice.
		first, second := syncer.DraftText{Hash: hashOf("Shut, it was."), Text: "Shut, it was."}, syncer.DraftText{Hash: hashOf("Only on the device."), Text: "Only on the device."}
		must(t, send(first))
		if _, err := n.make("owner", mine()); !errors.As(err, &missing) || len(missing.Hashes) != 1 || n.count("drafts", "1 = 1") != 0 {
			t.Fatalf("with one of two texts: %v", err)
		}
		must(t, send(second, second))
		must(t, send(second))
		rec, err := n.make("owner", mine())
		must(t, err)
		if f := rec.Fields; f["words"] != int64(10) || f["made_at"] != at.Format(time.RFC3339Nano) || f["sections"] != int64(4) {
			t.Errorf("the draft is %v", f)
		}
		got := n.contents(id)
		for i, want := range []string{`Title:One`, `Title:Arrival`, `Title:The gate`, `Title:Never sent`} {
			if line := strings.Split(got, "\n")[i]; !strings.Contains(line, want) {
				t.Errorf("line %d is %s, want %s", i, line, want)
			}
		}
		// Its answer was lost, so it goes again; someone else's with that ID does not.
		if again, err := n.make("owner", mine()); err != nil || again.ID != id || n.count("drafts", "1 = 1") != 1 {
			t.Errorf("sent again: %v", err)
		}
		if _, err := n.make("member", mine()); apperr.KindOf(err) != apperr.Conflict {
			t.Errorf("another person's draft under its ID: %v", err)
		}

		// A clock that is ahead makes nothing in the future.
		ahead := mine()
		ahead.ID, ahead.MadeAt = uuid.NewString(), time.Now().Add(72*time.Hour)
		rec, err = n.make("owner", ahead)
		must(t, err)
		if made, _ := time.Parse(time.RFC3339Nano, rec.Fields["made_at"].(string)); made.After(time.Now().Add(time.Second)) {
			t.Errorf("it was made at %s", made)
		}

		for what, spoil := range map[string]func(d *syncer.NewDraft){
			"a section twice":         func(d *syncer.NewDraft) { d.Sections[1].ID = d.Sections[0].ID },
			"a parent that is not in": func(d *syncer.NewDraft) { d.Sections[1].ParentID = n.matter },
			"a ring":                  func(d *syncer.NewDraft) { d.Sections[2].ParentID = n.one },
			"a bad ID":                func(d *syncer.NewDraft) { d.Sections[1].ID = "a b" },
			"an ID that is worked out": func(d *syncer.NewDraft) {
				d.Sections[1].ID = syncer.SpaceID(n.book, "bible")
			},
			"no such kind":     func(d *syncer.NewDraft) { d.Sections[1].Kind = "verse" },
			"a title too long": func(d *syncer.NewDraft) { d.Sections[1].Title = strings.Repeat("a", 301) },
			"a bad sort key":   func(d *syncer.NewDraft) { d.Sections[1].SortKey = "" },
			"a bad hash":       func(d *syncer.NewDraft) { d.Sections[1].Hash = "ABC" },
			"a bad book":       func(d *syncer.NewDraft) { d.Book.Title = "" },
			"too deep": func(d *syncer.NewDraft) {
				d.Sections = nil
				parent := ""
				for range 7 {
					id := uuid.NewString()
					d.Sections = append(d.Sections, syncer.DraftSection{ID: id, ParentID: parent, Kind: "part", SortKey: "a0", Hash: hashOf("")})
					parent = id
				}
			},
			"no sections": func(d *syncer.NewDraft) { d.Sections = []syncer.DraftSection{} },
		} {
			bad := mine()
			bad.ID = uuid.NewString()
			spoil(&bad)
			if _, err := n.make("owner", bad); apperr.KindOf(err) != apperr.Invalid || n.count("drafts", "id = ?", bad.ID) != 0 {
				t.Errorf("%s: %v", what, err)
			}
		}
	})
}

// A hash never says what another book holds.
func TestADraftOnlyFindsTextsOfItsOwnBook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		n.freeze("Draft 1")
		other := &novel{world: n.world, book: n.project("Another")}
		_, err := other.make("owner", syncer.NewDraft{Name: "Guess", Sections: []syncer.DraftSection{{ID: uuid.NewString(), Kind: "scene", SortKey: "a0", Hash: hashOf("For Tam")}}})
		var missing *syncer.TextsMissing
		if !errors.As(err, &missing) || len(missing.Hashes) != 1 {
			t.Errorf("a text that another book has is answered with %v", err)
		}
	})
}

// Two devices freezing at once, one of them twice over, each get their draft.
func TestTwoDevicesFreezeAtOnce(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		ids := []string{uuid.NewString(), uuid.NewString()}
		var wg sync.WaitGroup
		errs := make([]error, 12)
		for i := range errs {
			wg.Go(func() {
				who := []string{"owner", "member"}[i%2]
				_, _, errs[i] = n.svc.MakeDraft(context.Background(), n.users[who], n.ws, syncer.NewDraft{ID: ids[i%2], ProjectID: n.book, Name: "By " + who})
			})
		}
		wg.Wait()
		must(t, errors.Join(errs...))
		if got := n.count("drafts", "1 = 1"); got != 2 {
			t.Fatalf("there are %d drafts", got)
		}
		if a, b := n.contents(ids[0]), n.contents(ids[1]); a != b || a == "" {
			t.Errorf("the two hold\n%s\n%s", a, b)
		}
	})
}

// A restore puts back every place, detail and text, sends what is newer to
// the trash, and is itself taken back by restoring the draft it made.
func TestRestoringABook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		draft, was := n.freeze("Draft 1"), n.text(n.book)

		part, later1, later2 := uuid.NewString(), uuid.NewString(), uuid.NewString()
		n.types("member", n.one, "She came ashore at dawn.\n\nNobody saw her.")
		n.all("member",
			op("section", part, later(2), merge(newSection(n.book, "Part one"), map[string]any{"kind": "part", "sort_key": "a2"})),
			op("section", n.chapter, later(3), map[string]any{"parent_id": part, "title": "The landing", "numbered": false}),
			op("section", n.one, later(3), map[string]any{"parent_id": nil, "sort_key": "a9", "synopsis": "Changed", "included": false}),
			op("section", n.two, later(3), deletedNow()),
			op("section", later1, later(3), merge(sectionIn(n.book, n.chapter, "New"), map[string]any{"body": "Written since."})),
			op("section", later2, later(4), merge(sectionIn(n.book, later1, "Newer"), map[string]any{"body": "And this."})),
			op("project", n.book, later(5), map[string]any{"name": "The Lantern Keeper"}),
		)
		changed := n.text(n.book)
		start := n.seq()
		beforeID := uuid.NewString()
		before, err := n.svc.RestoreDraft(ctx, n.users["member"], n.ws, draft, beforeID, nil)
		must(t, err)
		if got := n.text(n.book); got != was {
			t.Errorf("restored, the book is\n%s\nand was\n%s", got, was)
		}
		if got := n.pulled("owner", start); got == "reset" || !strings.Contains(got, n.two) {
			t.Errorf("devices hear %.200s", got)
		}
		if f := before.Fields; before.ID != beforeID || f["automatic"] != true || f["name"] != "Before restoring “Draft 1”" || f["created_by"] != n.users["member"] {
			t.Errorf("the draft of what it was is %v", f)
		}
		if got := n.contents(beforeID); !strings.Contains(got, "Written since.") || !strings.Contains(got, "ashore at dawn") {
			t.Errorf("it lacks what was written since: %s", got)
		}
		if n.rowFields("project", n.book)["name"] != "The Lantern Keeper" {
			t.Errorf("the book's own title went back too")
		}
		// What the draft lacks is in the trash, with one time.
		trash, err := n.svc.Trash(ctx, n.users["owner"], n.ws)
		must(t, err)
		times := map[any]int{}
		for _, r := range trash {
			if slices.Contains([]string{part, later1, later2}, r.ID) {
				times[r.Fields["deleted_at"]]++
			}
		}
		if len(times) != 1 || !slices.Contains(slices.Collect(func(yield func(int) bool) {
			for _, c := range times {
				yield(c)
			}
		}), 3) {
			t.Errorf("the trash has %v", times)
		}
		// The documents say the same as their bodies.
		doc, _ := n.docOf(n.one)
		if got := ydoc.Markdown(doc); got != "She came ashore.\n\nNobody saw her." {
			t.Errorf("the live document says %q", got)
		}
		// What was typed is a version of its own, under the restored one.
		versions, err := n.svc.SectionVersions(ctx, n.users["owner"], n.ws, n.one)
		must(t, err)
		if len(versions) < 2 || versions[0].Body != "She came ashore.\n\nNobody saw her." || versions[1].Body != "She came ashore at dawn.\n\nNobody saw her." {
			t.Errorf("the scene's history is %+v", versions)
		}

		// The answer was lost, and something was written since: sent again it
		// restores nothing.
		n.all("owner", op("section", n.two, later(20), map[string]any{"title": "Kept"}))
		drafts := n.count("drafts", "1 = 1")
		again, err := n.svc.RestoreDraft(ctx, n.users["member"], n.ws, draft, beforeID, nil)
		must(t, err)
		if again.ID != beforeID || n.count("drafts", "1 = 1") != drafts || n.rowFields("section", n.two)["title"] != "Kept" {
			t.Errorf("a restore sent again was made again")
		}
		n.all("owner", op("section", n.two, later(21), map[string]any{"title": "The gate"}))

		// Undone, it is all as it was, and the undo keeps what it replaced.
		third := n.restore(beforeID)
		if got := n.text(n.book); got != changed {
			t.Errorf("undone, the book is\n%s\nand was\n%s", got, changed)
		}
		if name := n.rowFields("draft", third)["name"]; name != "Before undoing a restore" {
			t.Errorf("the undo's own draft is named %q", name)
		}
		n.restore(draft)
		if got := n.text(n.book); got != was {
			t.Errorf("restored once more, the book is\n%s\nand was\n%s", got, was)
		}

		n.all("owner", op("draft", draft, later(30), deletedNow()))
		if _, err := n.svc.RestoreDraft(ctx, n.users["owner"], n.ws, draft, "", nil); apperr.KindOf(err) != apperr.Conflict {
			t.Errorf("restoring one in the trash: %v", err)
		}
		n.all("owner", op("project", n.book, later(31), deletedNow()))
		if _, err := n.svc.RestoreDraft(ctx, n.users["owner"], n.ws, beforeID, "", nil); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("restoring a book in the trash: %v", err)
		}
	})
}

// Someone types while another restores: what they typed that had not come
// merges into the restored text, in the scenes that are there and those that
// went to the trash alike.
func TestTypingThatComesAfterARestoreIsKept(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		draft := n.freeze("Draft 1")
		since := uuid.NewString()
		n.all("owner", op("section", since, later(1), sectionIn(n.book, n.chapter, "New")))
		n.types("owner", since, "Begun.")
		n.types("owner", n.one, "She came ashore at dawn.\n\nNobody saw her.")
		// Made on what the device has, and not sent yet.
		late := []syncer.Op{
			n.typing("member", n.one, "She came ashore at dawn.\n\nNobody saw her. Nobody but Tam."),
			n.typing("member", since, "Begun. And gone on with."),
		}
		n.restore(draft)
		n.all("member", late...)
		if got := n.rowFields("section", n.one)["body"]; got != "She came ashore.\n\nNobody saw her. Nobody but Tam." {
			t.Errorf("the scene says %q", got)
		}
		f := n.rowFields("section", since)
		if f["body"] != "Begun. And gone on with." || f["deleted_at"] == nil {
			t.Errorf("the new scene, in the trash, says %q (deleted %v)", f["body"], f["deleted_at"])
		}
	})
}

// A scene that has left the trash for good comes back as the same scene, and
// every device loads the library afresh, since one may still hold its text.
func TestRestoringASceneThatIsGoneForGood(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		draft, was := n.freeze("Draft 1"), n.text(n.book)
		n.all("owner", op("section", n.chapter, later(1), deletedNow()), op("section", n.one, later(1), deletedNow()), op("section", n.two, later(1), deletedNow()))
		n.svc.SetNow(func() time.Time { return time.Now().Add(31 * 24 * time.Hour).UTC().Truncate(time.Microsecond) })
		_, err := n.svc.Purge(ctx)
		must(t, err)
		if n.count("sections", "project_id = ?", n.book) != 1 {
			t.Fatal("they are not gone")
		}
		start := n.seq()
		n.restore(draft)
		if got := n.text(n.book); got != was {
			t.Errorf("restored, the book is\n%s\nand was\n%s", got, was)
		}
		if got := n.pulled("member", start); got != "reset" {
			t.Errorf("devices keep their copies: %.200s", got)
		}
	})
}

// A book with nothing left in it can still be restored, and undone to nothing.
func TestRestoringAnEmptiedBook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		draft, was := n.freeze("Draft 1"), n.text(n.book)
		for _, id := range []string{n.one, n.two, n.chapter, n.matter} {
			n.all("owner", op("section", id, later(1), deletedNow()))
		}
		before := n.restore(draft)
		if got := n.text(n.book); got != was {
			t.Errorf("restored, the book is\n%s\nand was\n%s", got, was)
		}
		n.restore(before)
		if got := n.text(n.book); got != "" {
			t.Errorf("undone, the book is\n%s", got)
		}
	})
}

// A draft from a device may name a section that is in another book, by a copy
// or by malice. Restoring it makes a new section and leaves the other alone.
func TestRestoringNeverTouchesAnotherBook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		other := n.project("Another")
		theirs, inside := uuid.NewString(), uuid.NewString()
		n.all("owner", op("section", theirs, later(0), merge(newSection(other, "Theirs"), map[string]any{"kind": "chapter", "body": "Their words."})),
			op("section", inside, later(1), merge(sectionIn(other, theirs, "Inside"), map[string]any{"body": "More of theirs."})))
		was := n.text(other)
		must(t, n.svc.AddDraftTexts(context.Background(), n.users["owner"], n.ws, n.book, []syncer.DraftText{{Hash: hashOf("Mine."), Text: "Mine."}}))
		rec, err := n.make("owner", syncer.NewDraft{Name: "Mixed", Sections: []syncer.DraftSection{
			{ID: theirs, Kind: "chapter", Title: "Taken", SortKey: "a0", Numbered: true, Included: true, Hash: hashOf("Mine.")},
			{ID: n.one, ParentID: theirs, Kind: "scene", Title: "Arrival", SortKey: "a0", Numbered: true, Included: true, Hash: hashOf("Mine.")},
		}})
		must(t, err)
		n.restore(rec.ID)
		if got := n.text(other); got != was {
			t.Errorf("the other book is\n%s\nand was\n%s", got, was)
		}
		got := n.text(n.book)
		if strings.Count(got, "Mine.") != 2 || strings.Contains(got, theirs) || !strings.HasPrefix(strings.Split(got, "\n")[1], "2 "+n.one) {
			t.Errorf("the book is\n%s", got)
		}
	})
}

// A library that is deleted for good takes its drafts with it.
func TestDeletingALibraryTakesItsDrafts(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		n.freeze("Draft 1")
		_, err := n.st.DB().ExecContext(context.Background(), rebind(d, "DELETE FROM libraries WHERE id = ?"), n.ws)
		must(t, err)
		for _, table := range []string{"drafts", "draft_sections", "draft_texts", "draft_pictures"} {
			if got := n.count(table, "1 = 1"); got != 0 {
				t.Errorf("%d rows of %s are left", got, table)
			}
		}
	})
}

// A draft stays in the trash for its full time, and goes with its texts; those
// that another draft has stay. Texts sent for a draft that never comes go
// after a day.
func TestPurgingDrafts(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		first := n.freeze("Draft 1")
		n.types("owner", n.one, "Another text.")
		second := n.freeze("Draft 2")
		must(t, n.svc.AddDraftTexts(ctx, n.users["owner"], n.ws, n.book, []syncer.DraftText{{Hash: hashOf("Never asked for"), Text: "Never asked for"}}))
		n.all("owner", op("draft", first, later(1), deletedNow()))
		on := func(days float64) {
			t.Helper()
			n.svc.SetNow(func() time.Time {
				return time.Now().Add(time.Duration(days * 24 * float64(time.Hour))).UTC().Truncate(time.Microsecond)
			})
			_, err := n.svc.Purge(ctx)
			must(t, err)
		}
		texts := func(body string) int { return n.count("draft_texts", "body = ?", body) }
		on(0.5)
		if texts("Never asked for") != 1 {
			t.Error("a text that waits for its draft is gone within the day")
		}
		on(29.9)
		if texts("Never asked for") != 0 || texts("She came ashore.\n\nNobody saw her.") != 1 || n.count("drafts", "1 = 1") != 2 {
			t.Error("after 29 days the trash does not hold the draft whole, or holds a text nobody has")
		}
		was := n.contents(second)
		on(30.1)
		if n.count("drafts", "id = ?", first) != 0 || n.count("draft_sections", "draft_id = ?", first) != 0 || texts("She came ashore.\n\nNobody saw her.") != 0 {
			t.Error("after 30 days something of the draft is left")
		}
		if got := n.contents(second); got != was {
			t.Errorf("the other draft holds\n%s\nand held\n%s", got, was)
		}
		// A book takes its drafts with it.
		n.svc.SetNow(store.Now)
		n.all("owner", op("project", n.book, later(5), deletedNow()))
		on(62)
		for _, table := range []string{"drafts", "draft_sections", "draft_texts", "projects"} {
			if got := n.count(table, "1 = 1"); got != 0 {
				t.Errorf("%d rows of %s are left", got, table)
			}
		}
	})
}

// A picture that a draft shows can be seen in it, and stays for as long as the
// draft does, though its file went to the trash; a restore brings it back.
func TestADraftKeepsItsPictures(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		folder := uuid.NewString()
		n.all("owner", op("folder", folder, later(0), n.newFolder("owner", n.book, "Maps")))
		file, version := fileOf(t)(n.svc.CreateFile(ctx, n.users["owner"], n.ws,
			syncer.NewFile{ProjectID: n.book, FolderID: folder, Name: "coast.png", Mime: "image/png", StorageKey: "coast-bytes", Size: 40}, syncer.Limits{}))
		loose, looseVersion := fileOf(t)(n.svc.CreateFile(ctx, n.users["owner"], n.ws,
			syncer.NewFile{ProjectID: n.book, Name: "other.png", Mime: "image/png", StorageKey: "other-bytes", Size: 40}, syncer.Limits{}))
		n.types("owner", n.one, "She came ashore.\n\n![Coast](/api/v1/libraries/"+n.ws+"/file-versions/"+version+"/file)")
		draft := n.freeze("Draft 1")
		must(t, n.st.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: n.book, UserID: n.users["guest"], Role: "editor", Now: store.Now()}))
		n.types("owner", n.one, "She came ashore.")
		n.all("owner", op("file_version", version, later(1), deletedNow()))
		n.all("owner", op("file", file, later(1), deletedNow()), op("folder", folder, later(1), deletedNow()), op("file", loose, later(1), deletedNow()))

		drawn := func(role, version string) error {
			_, _, err := n.svc.FileVersion(ctx, n.users[role], n.ws, version)
			return err
		}
		for _, role := range []string{"owner", "member", "guest"} {
			must(t, drawn(role, version))
			if err := drawn(role, looseVersion); apperr.KindOf(err) != apperr.NotFound {
				t.Errorf("%s sees a file in the trash that no draft shows: %v", role, err)
			}
		}
		must(t, n.st.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: n.book, UserID: n.users["guest"], Role: "reader", Now: store.Now()}))
		if err := drawn("guest", version); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("a reader, who sees no drafts, sees it: %v", err)
		}

		on := func(days int) {
			t.Helper()
			n.svc.SetNow(func() time.Time {
				return time.Now().Add(time.Duration(days) * 24 * time.Hour).UTC().Truncate(time.Microsecond)
			})
			_, err := n.svc.Purge(ctx)
			must(t, err)
		}
		on(40)
		if n.count("files", "id = ?", file) != 1 || n.count("file_versions", "id = ?", version) != 1 || n.count("files", "id = ?", loose) != 0 {
			t.Fatal("the purge took the picture of a draft, or left a file that nothing holds")
		}
		must(t, drawn("owner", version))
		n.restore(draft)
		if f := n.rowFields("file", file); f["deleted_at"] == nil || f["in_text"] != true || n.rowFields("file_version", version)["deleted_at"] == nil {
			t.Errorf("a restore took the picture out of the trash: %v", f)
		}
		must(t, drawn("owner", version))

		// Without a draft that shows it, it goes like any other.
		rows, err := n.svc.List(ctx, n.users["owner"], n.ws, "draft", syncer.Query{})
		must(t, err)
		for _, r := range rows.Rows {
			_, _, err := n.write("owner", syncer.Write{Entity: "draft", ID: r.ID, Mode: syncer.Delete})
			must(t, err)
		}
		_, _, err = n.write("owner", syncer.Write{Entity: "file", ID: file, Mode: syncer.Delete})
		must(t, err)
		on(80)
		if n.count("files", "id = ?", file) != 0 {
			t.Error("the picture is held by drafts that are gone")
		}
	})
}

// An owner who leaves takes the drafts along: with the book where it goes with
// them, and in their copy where it stays with a co-author, whose drafts they
// stay too.
func TestDraftsGoWithTheirBook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		for _, stays := range []bool{false, true} {
			h := newHouse(t, d)
			gone := uuid.NewString()
			h.all("author", op("section", gone, later(6), merge(sectionIn(h.book, h.chapter, "Since cut"), map[string]any{"sort_key": "a7",
				"body": "[Arrival](/projects/" + h.book + "?section=" + h.scene + ")"})))
			made, _, err := h.svc.MakeDraft(ctx, h.users["author"], h.ws, syncer.NewDraft{ProjectID: h.book, Name: "Draft 1"})
			must(t, err)
			h.all("author", op("section", gone, later(7), deletedNow()), op("file", h.picture, later(7), deletedNow()))
			if stays {
				h.private("co")
			} else {
				h.private()
			}
			h.leaves("author")
			must(t, h.svc.SettleBooks(ctx, h.ws))
			own := h.in(h.personal("author"))
			page, err := own.svc.List(ctx, own.users["author"], own.ws, "draft", syncer.Query{})
			must(t, err)
			if len(page.Rows) != 1 || page.Rows[0].Fields["name"] != "Draft 1" || page.Rows[0].Fields["created_by"] != h.users["author"] {
				t.Fatalf("stays %v: the author has the drafts %+v", stays, page.Rows)
			}
			draft := page.Rows[0]
			if (draft.ID == made.ID) == stays {
				t.Errorf("stays %v: their draft is %s, and the book's was %s", stays, draft.ID, made.ID)
			}
			if stays {
				if _, err := h.svc.DraftSections(ctx, h.users["co"], h.ws, made.ID); err != nil {
					t.Errorf("the co-author lost the draft: %v", err)
				}
			}
			sections, err := own.svc.DraftSections(ctx, own.users["author"], own.ws, draft.ID)
			must(t, err)
			texts, err := own.svc.DraftTexts(ctx, own.users["author"], own.ws, draft.ID, nil)
			must(t, err)
			all := fmt.Sprintf("%v %v", sections, texts)
			if len(sections) != 3 || !strings.Contains(all, "The "+secret+" sank.") {
				t.Errorf("stays %v: it holds %s", stays, all)
			}
			if stays {
				for _, id := range []string{h.book, h.scene, h.chapter, gone, h.version, h.ws} {
					if strings.Contains(all, id) {
						t.Errorf("the copy's draft names %s of the book it was copied from: %s", id, all)
					}
				}
			}
			// It restores there, with its picture.
			_, err = own.svc.RestoreDraft(ctx, own.users["author"], own.ws, draft.ID, "", nil)
			must(t, err)
			titles := map[string]string{}
			for _, f := range own.sees("author") {
				if f["kind"] == "scene" && f["deleted_at"] == nil {
					titles[f["title"].(string)], _ = f["body"].(string)
				}
			}
			if len(titles) != 2 || titles["Since cut"] == "" {
				t.Errorf("stays %v: restored there, the scenes are %v", stays, titles)
			}
			at := strings.Index(titles["Arrival"], "/file-versions/")
			if at < 0 {
				t.Fatalf("no picture in %q", titles["Arrival"])
			}
			version, _, _ := strings.Cut(titles["Arrival"][at+len("/file-versions/"):], "/")
			if _, _, err := own.svc.FileVersion(ctx, own.users["author"], own.ws, version); err != nil {
				t.Errorf("stays %v: the picture of the draft is not there: %v", stays, err)
			}
		}
	})
}

// A project holds so many drafts, and a restore is never refused for it.
func TestAProjectHoldsSoManyDrafts(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		var last string
		for i := range syncer.MaxDrafts {
			last = n.freeze(fmt.Sprintf("Draft %d", i+1))
		}
		if _, err := n.make("owner", syncer.NewDraft{Name: "One more"}); apperr.KindOf(err) != apperr.Invalid {
			t.Errorf("one more than it holds: %v", err)
		}
		n.restore(last)
		n.all("owner", op("draft", last, later(5), deletedNow()))
		n.freeze("In its place")
		if res := n.push("owner", op("draft", last, later(6), map[string]any{"deleted_at": nil})); res[0].Status != "rejected" {
			t.Errorf("one brought back past what it holds: %+v", res[0])
		}
	})
}

// longBook is a book of 400 scenes and 200,000 words.
func longBook(t *testing.T, n *novel) {
	t.Helper()
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Microsecond)
	paragraph := strings.TrimSpace(strings.Repeat("The harbor lay quiet under rain. ", 9)) // 54 words
	chapter := ""
	for i := range 400 {
		if i%20 == 0 {
			chapter = uuid.NewString()
			n.all("owner", op("section", chapter, later(i), merge(newSection(n.book, fmt.Sprintf("Chapter %d", i/20)), map[string]any{"kind": "chapter", "sort_key": fmt.Sprintf("b%02dV", i/20)})))
		}
		var body strings.Builder
		for p := range 9 {
			_, _ = fmt.Fprintf(&body, "%d %d %s\n\n", i, p, paragraph)
		}
		id := uuid.NewString()
		_, err := n.st.DB().ExecContext(ctx, rebind(n.st.DB(), `INSERT INTO sections (id, library_id, project_id, parent_id, kind, title, body, sort_key, clocks, created_at, updated_at)
			VALUES (?, ?, ?, ?, 'scene', ?, ?, ?, '{}', ?, ?)`), id, n.ws, n.book, chapter, fmt.Sprintf("Scene %d", i), strings.TrimSpace(body.String()), fmt.Sprintf("a0%02dV", i%20), now, now)
		must(t, err)
	}
}

// Freezing a long book takes no time that a writer would notice, and neither
// does the second draft of it.
func TestFreezingALongBookIsQuick(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		longBook(t, n)
		for _, name := range []string{"Draft 1", "Draft 2"} {
			start := time.Now()
			draft := n.freeze(name)
			took := time.Since(start)
			t.Logf("%s took %s", name, took)
			if took > time.Second {
				t.Errorf("%s took %s", name, took)
			}
			f := n.rowFields("draft", draft)
			if f["sections"].(int64) != 424 || f["words"].(int64) < 200_000 {
				t.Fatalf("the book has %v sections and %v words", f["sections"], f["words"])
			}
			if name == "Draft 1" {
				continue
			}
			// Restoring it with every scene changed since takes longer, and not long.
			_, err := n.st.DB().ExecContext(context.Background(), rebind(d, "UPDATE sections SET body = 'Gone.' WHERE project_id = ? AND kind = 'scene'"), n.book)
			must(t, err)
			start = time.Now()
			n.restore(draft)
			took = time.Since(start)
			t.Logf("restoring took %s", took)
			if took > 20*time.Second {
				t.Errorf("restoring took %s", took)
			}
			if got := n.count("sections", "body = 'Gone.'"); got != 0 {
				t.Errorf("%d scenes were not restored", got)
			}
		}
	})
}

package syncer_test

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// What is in Unfiled is its maker's alone: nothing tells anyone else, an owner
// included, what it says or that it is there.
func TestUnfiledIsPrivate(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newTree(t, d)
		note, guests, after := uuid.NewString(), uuid.NewString(), s.seq()
		before := map[string]map[string]map[string]any{"owner": s.sees("owner"), "guest": s.sees("guest")}
		s.all("member", op("note", note, s.at(1, "b"), newNote(nil, nil, "Ansel")), op("note_update", uuid.NewString(), s.at(1, "b"), typed(t, note, 7, "Ansel did it.")))
		field := syncer.NoteFieldID(note, "home")
		s.all("member", op("note_field", field, s.at(1, "b"), fieldOn(note, "home", "Home", "short_text", "Ansel's")))
		s.all("member", threadOn(s.users["member"], note, uuid.NewString(), uuid.NewString(), "Ansel?", s.at(1, "b"))...)
		s.all("guest", op("note", guests, s.at(1, "g"), newNote(nil, nil, "Too slow here")))
		s.all("member", op("note", note, s.at(2, "b"), map[string]any{"title": "Ansel in part two"}))
		if got := s.sees("member")[note]; got["title"] != "Ansel in part two" || got["unfiled_by"] != s.users["member"] {
			t.Fatalf("its maker reads %v", got)
		}
		if told := s.pulled("member", after); !strings.Contains(told, "Ansel") || strings.Contains(told, "Too slow") {
			t.Error("the maker's other device is told wrong")
		}
		for round, deleted := range []any{nil, s.now} {
			s.all("member", op("note", note, s.at(3+round, "b"), map[string]any{"deleted_at": deleted}))
			for role, had := range before {
				sees := s.sees(role)
				delete(sees, guests)
				if !reflect.DeepEqual(plain(asAny(sees)), plain(asAny(had))) || strings.Contains(s.pulled(role, after), "Ansel") || strings.Contains(s.pulled(role, after), note) {
					t.Errorf("the %s is sent the note", role)
				}
				list, err := s.svc.List(ctx, s.users[role], s.ws, "note", syncer.Query{IncludeDeleted: true})
				must(t, err)
				trash, err := s.svc.Trash(ctx, s.users[role], s.ws)
				must(t, err)
				if strings.Contains(string(mustJSON(t, list)), "Ansel") || strings.Contains(string(mustJSON(t, trash)), "Ansel") {
					t.Errorf("the %s is listed it", role)
				}
				// To write to it is to write to a row there is not.
				var said []string
				for _, id := range []string{note, uuid.NewString()} {
					res := s.push(role, op("note", id, s.at(5, "x"), map[string]any{"title": "Mine"}))[0]
					_, _, err := s.write(role, syncer.Write{Entity: "note", ID: id, Mode: syncer.Update, Fields: fields(map[string]any{"title": "Mine"})})
					_, _, gone := s.write(role, syncer.Write{Entity: "note", ID: id, Mode: syncer.Delete})
					_, got := s.svc.Get(ctx, s.users[role], s.ws, "note", id)
					_, versions := s.svc.NoteVersions(ctx, s.users[role], s.ws, id)
					said = append(said, fmt.Sprint(res.Status, res.Message, res.Code, res.Row, err, gone, got, versions))
				}
				if said[0] != said[1] {
					t.Errorf("the %s can tell it is there:\n %s\n %s", role, said[0], said[1])
				}
			}
		}
		trash, err := s.svc.Trash(ctx, s.users["member"], s.ws)
		must(t, err)
		if !strings.Contains(string(mustJSON(t, trash)), "Ansel") {
			t.Error("its maker cannot bring it back")
		}
		// Where their own go is worked out from their own alone.
		for _, role := range []string{"owner", "guest"} {
			_, err := d.ExecContext(ctx, rebind(d, "DELETE FROM notes WHERE unfiled_by = ? AND id <> ?"), s.users[role], guests)
			must(t, err)
			rec := s.mustWrite(role, syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"title": "Mine"})})
			if want := map[string]string{"owner": "a0", "guest": "a1"}[role]; rec.Fields["sort_key"] != want {
				t.Errorf("the %s's note gets the key %v, want %s", role, rec.Fields["sort_key"], want)
			}
		}
		if res := s.push("owner", op("note", uuid.NewString(), s.at(5, "a"), merge(newNote(nil, nil, "Signed, them"), map[string]any{"created_by": s.users["member"]})))[0]; res.Status != "rejected" {
			t.Error("a note was made in someone else's name")
		}
		// The guest loses the subnotebook and keeps what they wrote for themselves.
		s.share(s.subnotebook, false)
		if s.sees("guest")[guests] == nil || s.sees("guest")[s.note] != nil {
			t.Error("the guest lost their own note, or kept another's")
		}
	})
}

func asAny(rows map[string]map[string]any) map[string]any {
	out := map[string]any{}
	for id, row := range rows {
		out[id] = row
	}
	return out
}

// One device moves notes; one that has not heard types two levels down, adds a
// note there, and takes one out of it.
func TestMovingNotesWhileSomeoneWritesInOne(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newTree(t, d)
		to := s.world.subnotebook("Winter")
		deep, sibling, added := uuid.NewString(), uuid.NewString(), uuid.NewString()
		s.all("owner", op("note", deep, s.at(1, "a"), newNote(s.subnotebook, s.under, "His letters")), op("note", sibling, s.at(1, "a"), newNote(s.subnotebook, nil, "Tides")))
		after := s.seq()
		s.all("owner", op("note", s.note, s.at(2, "a"), map[string]any{"subnotebook_id": to, "unfiled_by": nil, "parent_id": nil}))
		s.all("member",
			op("note_update", uuid.NewString(), s.at(1, "b"), typed(t, deep, 43, "Dear Korrin.")),
			op("note", added, s.at(1, "b"), newNote(s.subnotebook, deep, "The last letter")),
			op("note", s.under, s.at(3, "b"), map[string]any{"parent_id": sibling, "subnotebook_id": s.subnotebook}),
		)
		has := s.sees("member")
		for id, subnotebook := range map[string]string{s.note: to, s.under: s.subnotebook, deep: s.subnotebook, added: s.subnotebook, sibling: s.subnotebook} {
			if has[id]["subnotebook_id"] != subnotebook {
				t.Errorf("%v is in %v, want %s", has[id]["title"], has[id]["subnotebook_id"], subnotebook)
			}
		}
		if has[deep]["body"] != "Dear Korrin." || has[added]["parent_id"] != deep || has[s.field] == nil {
			t.Errorf("what was written: %v", has[deep])
		}
		// The guest, who is in the first subnotebook only, is told that one note went
		// and has the others with what was written.
		device := &replica{f: &fuzz{w: s.world, rng: newRand(1), did: map[string]int{}}, role: "guest", clock: clock{node: "g"}, rows: map[string]*localRow{}, lastSeq: after}
		device.pull()
		guest := s.sees("guest")
		if guest[s.note] != nil || guest[s.field] != nil || guest[s.thread] != nil || guest[deep] == nil || guest[added] == nil || device.f.did["gone"] != 1 || device.f.did["reset"] != 0 {
			t.Errorf("the guest sees other than the subnotebook's own: %v", device.f.did)
		}

		// The note inside moved on a device before the tree did elsewhere:
		// the older move does not pull it out of its parent's subnotebook.
		s.all("owner", op("note", sibling, s.at(10, "a"), map[string]any{"subnotebook_id": to, "parent_id": nil}))
		s.all("member", op("note", deep, s.at(9, "b"), map[string]any{"subnotebook_id": s.subnotebook}))
		if got := s.sees("member")[deep]["subnotebook_id"]; got != to {
			t.Errorf("a note left its parent's subnotebook: %v", got)
		}
		checkTree(t, s.world)
	})
}

// A link to a note someone cannot see never tells them what it is called: not
// when it is made, not when the note is renamed.
func TestLinksToNotesOthersCannotSee(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newTree(t, d)
		hidden := s.world.subnotebook("The deep")
		secret, open, own := uuid.NewString(), uuid.NewString(), uuid.NewString()
		href := func(id string) string { return "/subnotebooks/" + s.subnotebook + "?note=" + id }
		s.all("owner", op("note", secret, s.at(1, "a"), newNote(hidden, nil, "The traitor")), op("note", open, s.at(1, "a"), newNote(hidden, nil, "Ports")),
			op("note", own, s.at(1, "a"), newNote(nil, nil, "Privately")))
		s.all("owner",
			op("note_update", uuid.NewString(), s.at(2, "a"), typed(t, s.under, 44, "See [someone]("+href(secret)+") and [Privately]("+href(own)+").")),
			op("note_update", uuid.NewString(), s.at(2, "a"), typed(t, open, 45, "See [The traitor]("+href(secret)+"), [Privately]("+href(own)+") and [Korrin]("+href(s.note)+").")),
			op("note_update", uuid.NewString(), s.at(2, "a"), typed(t, own, 46, "See [The traitor]("+href(secret)+").")),
			op("note", secret, s.at(3, "a"), map[string]any{"title": "Ansel"}),
			op("note", own, s.at(3, "a"), map[string]any{"title": "Kept quiet"}),
			op("note", s.note, s.at(3, "a"), map[string]any{"title": "Korrin Vale"}),
		)
		if got := s.sees("member")[open]["body"]; got != "See [Ansel]("+href(secret)+"), [Privately]("+href(own)+") and [Korrin Vale]("+href(s.note)+")." {
			t.Errorf("the note reads %v", got)
		}
		if got := s.sees("owner")[own]["body"]; got != "See [Ansel]("+href(secret)+")." {
			t.Errorf("their own note reads %v", got)
		}
		for role, never := range map[string][]string{"guest": {"Ansel", "traitor", "Kept quiet"}, "member": {"Kept quiet"}} {
			for id, row := range s.sees(role) {
				for _, title := range never {
					if raw := string(mustJSON(t, row)); strings.Contains(raw, title) {
						t.Errorf("the %s reads the title in %s: %s", role, id, raw)
					}
				}
			}
		}
		// A link field names a note anywhere the person sees, and to a guest
		// a hidden note and none at all are the same.
		ally := uuid.NewString()
		s.all("owner", op("note_field", ally, s.at(4, "a"), fieldOn(s.note, nil, "Ally", "link", secret)))
		if got := s.sees("guest")[ally]; got["value"] != secret || strings.Contains(fmt.Sprint(got), "Ansel") {
			t.Errorf("the guest's link field: %v", got)
		}
		var said []string
		for _, id := range []string{secret, own, uuid.NewString()} {
			_, _, err := s.write("guest", syncer.Write{Entity: "note_field", Mode: syncer.Create, Fields: fields(map[string]any{"note_id": s.note, "name": "Foe", "kind": "link", "value": id})})
			mine := uuid.NewString()
			s.all("guest", op("note_field", mine, s.at(5, "g"), fieldOn(s.note, nil, "Foe", "link", id)))
			said = append(said, fmt.Sprint(apperr.KindOf(err), err, " and ", s.sees("guest")[mine]["value"]))
		}
		if said[0] != said[2] || said[1] != said[2] || !strings.HasSuffix(said[0], " and ") {
			t.Errorf("a hidden note is told from none: %q", said)
		}
	})
}

// A note without a title is called what it begins with, and links to it follow
// that as they follow a title.
func TestLinksFollowTheFirstWordsOfANote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newTree(t, d)
		note := uuid.NewString()
		href := "/subnotebooks/" + s.subnotebook + "?note=" + note
		first := edit(t, 60, "Milk and eggs\n\nOn the way home.")
		s.all("owner", op("note", note, s.at(1, "a"), newNote(s.subnotebook, nil, "")), op("note_update", uuid.NewString(), s.at(1, "a"), noteRow(note, first)),
			op("note_update", uuid.NewString(), s.at(2, "a"), typed(t, s.under, 61, "See [Milk and eggs]("+href+").")))
		reads := func(name string) {
			t.Helper()
			if got := s.rowFields("note", s.under)["body"]; got != "See ["+name+"]("+href+")." {
				t.Errorf("the link reads %v, want %s", got, name)
			}
		}
		s.all("member", op("note_update", uuid.NewString(), s.at(3, "b"), noteRow(note, edit(t, 62, "Milk and butter\n\nOn the way home.", first))))
		reads("Milk and butter")
		s.all("owner", op("note", note, s.at(4, "a"), map[string]any{"title": "Shopping"}))
		reads("Shopping")
		s.all("owner", op("note", note, s.at(5, "a"), map[string]any{"title": ""}))
		reads("Milk and butter")
	})
}

func TestTemplatesChangeNoNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newTree(t, d)
		template := uuid.NewString()
		home := map[string]any{"id": "home", "name": "Home", "kind": "short_text"}
		age := map[string]any{"id": "age", "name": "Age", "kind": "number"}
		s.all("owner",
			op("note_template", template, s.at(1, "a"), map[string]any{"name": "Sailor", "fields": []any{home, age}, "body": "## Voyages", "sort_key": "a0"}),
			op("note", s.note, s.at(1, "a"), map[string]any{"template_id": template}),
			op("note_field", s.field, s.at(1, "a"), fieldOn(s.note, "home", "Home", "short_text", "The rock")),
		)
		before := s.sees("member")
		memberAt := s.seq()
		// Meanwhile the template loses a field, renames one and gains one.
		s.all("owner", op("note_template", template, s.at(3, "a"), map[string]any{"name": "Seafarer", "body": "## Ships",
			"fields": []any{map[string]any{"id": "home", "name": "Port", "kind": "short_text"}, map[string]any{"id": "ship", "name": "Ship", "kind": "link"}}}))
		// And someone offline fills in the one it lost.
		aged := syncer.NoteFieldID(s.note, "age")
		s.all("member", op("note_field", aged, s.at(2, "b"), fieldOn(s.note, "age", "Age", "number", "34")))
		after := s.sees("member")
		// That alone is a change to the note: the member's.
		if after[s.note]["changed_by"] != s.users["member"] {
			t.Errorf("last changed by %v", after[s.note]["changed_by"])
		}
		after[s.note]["changed_by"] = before[s.note]["changed_by"]
		for _, id := range []string{s.note, s.field} {
			if fmt.Sprint(before[id]) != fmt.Sprint(after[id]) {
				t.Errorf("a note changed with its template:\n %v\n %v", before[id], after[id])
			}
		}
		if after[aged]["value"] != "34" || after[template]["name"] != "Seafarer" {
			t.Errorf("%v, %v", after[aged], after[template])
		}
		// The values notes have are of the kind the field had.
		wantRefused(t, "a field of another kind", s.push("owner", op("note_template", template, s.at(4, "a"), map[string]any{"fields": []any{map[string]any{"id": "home", "name": "Port", "kind": "number"}}}))[0], "kind")
		// Deleted, and in time gone for good: the notes keep all of it, and
		// every device hears that they have no template now.
		s.all("owner", op("note_template", template, s.at(5, "a"), map[string]any{"deleted_at": s.now}))
		s.svc.SetNow(func() time.Time { return time.Now().Add((syncer.TrashDays*24 + 1) * time.Hour).UTC() })
		if n, err := s.svc.Purge(context.Background()); err != nil || n != 1 {
			t.Fatalf("purged %d, %v", n, err)
		}
		after = s.sees("member")
		if after[s.note]["template_id"] != nil || after[aged]["value"] != "34" || after[template] != nil {
			t.Errorf("after the template went: %v", after[s.note])
		}
		if told := s.pulled("member", memberAt); !strings.Contains(told, `"template_id":null`) {
			t.Errorf("devices are told %s", told)
		}
	})
}

func TestTwoPeopleFillInANote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newTree(t, d)
		// Two devices offline each fill in a field, and both a third.
		id := func(field string) string { return syncer.NoteFieldID(s.note, field) }
		s.all("member",
			op("note_field", id("born"), s.at(1, "b"), fieldOn(s.note, "born", "Born", "date", "Spring, year 9")),
			op("note_field", id("looks"), s.at(1, "b"), fieldOn(s.note, "looks", "Looks", "long_text", "Tall.\nGray eyes.")))
		s.all("guest",
			op("note_field", id("role"), s.at(2, "g"), fieldOn(s.note, "role", "Role", "short_text", "Keeper")),
			op("note_field", id("looks"), s.at(2, "g"), fieldOn(s.note, "looks", "Looks", "long_text", "Short.")))
		s.all("owner", op("note_field", id("born"), s.at(1, "a"), map[string]any{"name": "Birthday"}))
		for _, role := range []string{"member", "guest"} {
			has := s.sees(role)
			for field, want := range map[string]string{"born": "Spring, year 9", "role": "Keeper", "looks": "Short.", "home": "The mainland"} {
				if got := has[id(field)]["value"]; got != want {
					t.Errorf("the %s reads %s as %v, want %s", role, field, got, want)
				}
			}
		}
		if n := s.count("note_fields", "note_id = ?", s.note); n != 4 {
			t.Errorf("%d fields on the note", n)
		}

		long := strings.Repeat("a", 501)
		for _, c := range []struct {
			kind, value string
			ok          bool
		}{
			{"number", "12", true}, {"number", "-2.5", true}, {"number", "", true}, {"number", "twelve", false}, {"number", "1e5", false}, {"number", "1,5", false},
			{"short_text", "Keeper", true}, {"short_text", "Two\nlines", false}, {"short_text", long, false},
			{"date", "The winter after", true}, {"date", "One\ntwo", false}, {"choice", "Left its template", true}, {"choice", "a\r\nb", false},
			{"long_text", "Two\nlines " + long, true},
			{"link", s.under, true}, {"link", "Korrin", false}, {"link", "https://example.com", false},
			{"picture", "a picture", false},
			{"color", "red", false},
		} {
			res := s.push("member", op("note_field", uuid.NewString(), s.at(3, "b"), fieldOn(s.note, nil, "Test", c.kind, c.value)))[0]
			if (res.Status == "applied") != c.ok {
				t.Errorf("%s %.20q: %s %s", c.kind, c.value, res.Status, res.Message)
			}
		}
		// A field keeps its kind and its note, and its ID goes with them.
		for what, o := range map[string]syncer.Op{
			"another kind": op("note_field", id("role"), s.at(4, "b"), map[string]any{"kind": "number"}),
			"another note": op("note_field", id("role"), s.at(4, "b"), map[string]any{"note_id": s.under}),
			"an ID of its own for a template's field": op("note_field", uuid.NewString(), s.at(4, "b"), fieldOn(s.note, "eyes", "Eyes", "short_text", "")),
			"another field's ID":                      op("note_field", id("eyes"), s.at(4, "b"), fieldOn(s.note, nil, "Eyes", "short_text", "")),
		} {
			if res := s.push("member", o)[0]; res.Status != "rejected" {
				t.Errorf("%s: %s", what, res.Status)
			}
		}
	})
}

func TestDictionaryWords(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newTree(t, d)
		hidden := s.world.subnotebook("The deep")
		id := func(list, word string) string { return syncer.WordID(s.ws, list, word) }
		me, after := s.users["member"], s.seq()
		s.all("member",
			op("dictionary_word", id(me, "Voss"), s.at(1, "b"), wordIn("user_id", me, "Voss", false)),
			op("dictionary_word", id(s.subnotebook, "Korrin"), s.at(1, "b"), wordIn("subnotebook_id", s.subnotebook, "Korrin", false)),
			op("dictionary_word", id(hidden, "Lampmark"), s.at(1, "b"), wordIn("subnotebook_id", hidden, "Lampmark", false)))
		for role, want := range map[string]string{"member": "KLV", "owner": "KL", "guest": "K"} {
			for word, list := range map[string]string{"Voss": me, "Korrin": s.subnotebook, "Lampmark": hidden} {
				has := s.sees(role)[id(list, word)] != nil
				told := strings.Contains(s.pulled(role, after), word)
				_, err := s.svc.Get(ctx, s.users[role], s.ws, "dictionary_word", id(list, word))
				if see := strings.Contains(want, word[:1]); has != see || told != see || (err == nil) != see {
					t.Errorf("the %s sees %s: %t, is told %t, reads %v", role, word, has, told, err)
				}
			}
		}
		// Someone else's word and one that is not there are the same: the ID
		// can be worked out to ask.
		var said []string
		for _, word := range []string{"Voss", "Vess"} {
			res := s.push("owner", op("dictionary_word", id(me, word), s.at(2, "a"), wordIn("user_id", me, word, false)), op("dictionary_word", id(me, word), s.at(2, "a"), map[string]any{"ignored": true}))
			_, _, err := s.write("owner", syncer.Write{Entity: "dictionary_word", Mode: syncer.Create, Fields: fields(map[string]any{"user_id": me, "word": word})})
			said = append(said, fmt.Sprint(res[0].Status, res[0].Message, res[0].Row, res[1].Status, res[1].Message, res[1].Row, err))
		}
		if said[0] != said[1] || !strings.HasPrefix(said[0], "rejected") {
			t.Errorf("the owner can tell what is in a member's list:\n %s\n %s", said[0], said[1])
		}

		// Two devices add one word offline, a third its lowercase, and a
		// script the same again: two rows.
		mara, lower := id(s.subnotebook, "Mara"), id(s.subnotebook, "mara")
		s.all("member", op("dictionary_word", mara, s.at(3, "b"), wordIn("subnotebook_id", s.subnotebook, "Mara", false)))
		s.all("guest", op("dictionary_word", mara, s.at(4, "g"), wordIn("subnotebook_id", s.subnotebook, "Mara", true)), op("dictionary_word", lower, s.at(4, "g"), wordIn("subnotebook_id", s.subnotebook, "mara", false)))
		rec, _, err := s.write("owner", syncer.Write{Entity: "dictionary_word", Mode: syncer.Create, Fields: fields(map[string]any{"subnotebook_id": s.subnotebook, "word": "Mara"})})
		must(t, err)
		if rec.ID != mara || s.count("dictionary_words", "subnotebook_id = ? AND word IN ('Mara', 'mara')", s.subnotebook) != 2 {
			t.Errorf("the word is not one row: %s", rec.ID)
		}
		// Deleted, and added again.
		s.all("member", op("dictionary_word", mara, s.at(40, "b"), map[string]any{"deleted_at": s.now}))
		s.all("guest", op("dictionary_word", mara, s.at(41, "g"), wordIn("subnotebook_id", s.subnotebook, "Mara", false)))
		if row := s.sees("guest")[mara]; row["deleted_at"] != nil || row["ignored"] != false {
			t.Errorf("added again: %v", row)
		}
		for what, o := range map[string]syncer.Op{
			"two lists":      op("dictionary_word", id(me+s.subnotebook, "x"), s.at(5, "b"), merge(wordIn("user_id", me, "x", false), map[string]any{"subnotebook_id": s.subnotebook})),
			"no list":        op("dictionary_word", uuid.NewString(), s.at(5, "b"), map[string]any{"word": "x"}),
			"an ID drawn":    op("dictionary_word", uuid.NewString(), s.at(5, "b"), wordIn("user_id", me, "x", false)),
			"two lines":      op("dictionary_word", id(me, "x\ny"), s.at(5, "b"), wordIn("user_id", me, "x\ny", false)),
			"101 characters": op("dictionary_word", id(me, strings.Repeat("é", 101)), s.at(5, "b"), wordIn("user_id", me, strings.Repeat("é", 101), false)),
			"another word":   op("dictionary_word", mara, s.at(42, "b"), map[string]any{"word": "Marah"}),
		} {
			if res := s.push("member", o)[0]; res.Status != "rejected" {
				t.Errorf("%s: %s", what, res.Status)
			}
		}
		s.all("member", op("dictionary_word", id(me, strings.Repeat("é", 100)), s.at(5, "b"), wordIn("user_id", me, strings.Repeat("é", 100), false)))
	})
}

// What was written offline for something that was purged since is kept.
func TestWritingLandsWhenItsPlaceIsPurged(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newTree(t, d)
		me := s.users["member"]
		gone, template := s.world.subnotebook("Abandoned"), uuid.NewString()
		s.all("owner", op("note_template", template, s.at(1, "a"), map[string]any{"name": "Ship", "sort_key": "a0"}),
			op("subnotebook", gone, s.at(2, "a"), map[string]any{"deleted_at": s.now}), op("note_template", template, s.at(2, "a"), map[string]any{"deleted_at": s.now}))
		later := time.Now().Add((syncer.TrashDays*24 + 1) * time.Hour)
		s.svc.SetNow(func() time.Time { return later.UTC() })
		_, err := s.svc.Purge(context.Background())
		must(t, err)
		if s.count("subnotebooks", "id = ?", gone)+s.count("note_templates", "id = ?", template) != 0 {
			t.Fatal("the trash was not emptied")
		}

		after := s.seq()
		here, there, child := uuid.NewString(), uuid.NewString(), uuid.NewString()
		ops := s.signed("member",
			op("note", here, s.at(5, "b"), merge(newNote(s.subnotebook, nil, "The storm"), map[string]any{"template_id": template})),
			op("note_field", syncer.NoteFieldID(here, "ship"), s.at(5, "b"), fieldOn(here, "ship", "Ship", "link", uuid.NewString())),
			op("note", there, s.at(5, "b"), newNote(gone, nil, "A lost thought")),
			op("note", child, s.at(5, "b"), newNote(gone, there, "Below it")),
			op("note_update", uuid.NewString(), s.at(5, "b"), typed(t, child, 46, "Kept.")),
		)
		s.all("member", ops...)
		has := s.sees("member")
		if has[here]["template_id"] != nil || has[here]["subnotebook_id"] != s.subnotebook {
			t.Errorf("a note made from a template that was purged: %v", has[here])
		}
		if f := has[syncer.NoteFieldID(here, "ship")]; f == nil || f["value"] != "" {
			t.Errorf("a field that names a note since gone: %v", f)
		}
		if has[there]["subnotebook_id"] != nil || has[there]["unfiled_by"] != me || has[child]["parent_id"] != there || has[child]["unfiled_by"] != me || has[child]["body"] != "Kept." {
			t.Errorf("the notes of a subnotebook that is gone: %v, %v", has[there], has[child])
		}
		if s.sees("owner")[there] != nil {
			t.Error("someone else sees them")
		}
		// The device hears where each went.
		if told := s.pulled("member", after); !strings.Contains(told, `"unfiled_by":"`+me) || !strings.Contains(told, `"template_id":null`) {
			t.Errorf("the device is told %s", told)
		}

		// A word for a list that is gone goes to the person's own, and says
		// so each time it is asked.
		word := op("dictionary_word", syncer.WordID(s.ws, gone, "Lampmark"), s.at(5, "b"), wordIn("subnotebook_id", gone, "Lampmark", true))
		for range 2 {
			if res := s.push("member", word)[0]; res.Status != "rejected" || res.Code != syncer.PlacedCode || res.Row != nil {
				t.Errorf("a word for a subnotebook that is gone: %+v", res)
			}
		}
		own := syncer.WordID(s.ws, me, "Lampmark")
		if row := s.sees("member")[own]; row["word"] != "Lampmark" || row["ignored"] != true || s.sees("owner")[own] != nil {
			t.Errorf("the word: %v", row)
		}
		// Deleted there, it is not brought back here.
		s.push("member", op("dictionary_word", syncer.WordID(s.ws, gone, "Gone"), s.at(5, "b"), merge(wordIn("subnotebook_id", gone, "Gone", false), map[string]any{"deleted_at": s.now})))
		if s.sees("member")[syncer.WordID(s.ws, me, "Gone")] != nil {
			t.Error("a deleted word came back")
		}

		// A script is told no.
		for entity, f := range map[string]map[string]any{"note": {"subnotebook_id": gone, "title": "x"}, "dictionary_word": {"subnotebook_id": gone, "word": "x"}} {
			if _, _, err := s.write("member", syncer.Write{Entity: entity, Mode: syncer.Create, Fields: fields(f)}); apperr.KindOf(err) != apperr.Invalid && apperr.KindOf(err) != apperr.NotFound {
				t.Errorf("a %s through REST: %v", entity, err)
			}
		}
		// And a guest learns nothing: a hidden place and none are the same.
		hidden := s.world.subnotebook("Hidden")
		var said []string
		for _, of := range []string{hidden, uuid.NewString()} {
			res := s.push("guest", op("dictionary_word", syncer.WordID(s.ws, of, "x"), s.at(9, "g"), wordIn("subnotebook_id", of, "x", false)))[0]
			said = append(said, fmt.Sprint(res.Status, res.Message, res.Code))
		}
		if said[0] != said[1] {
			t.Errorf("a guest can tell a hidden subnotebook from none:\n %s\n %s", said[0], said[1])
		}
	})
}

// What someone wrote in a field keeps what it is on from the purge as what they
// type in the note does.
func TestAFieldWrittenKeepsItsNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		at := w.atDay()
		subnotebook, above, note := w.subnotebook("House"), uuid.NewString(), uuid.NewString()
		w.all("owner", op("note", above, at(0), newNote(subnotebook, nil, "People")), op("note", note, at(0), newNote(subnotebook, above, "Korrin")))
		w.all("owner", op("note", note, at(0), deletedNow()), op("note", above, at(0), deletedNow()))
		w.all("member", op("note_field", syncer.NoteFieldID(note, "born"), at(20), fieldOn(note, "born", "Born", "short_text", "1961")))
		for _, c := range []struct {
			day  float64
			left int
		}{{49, 2}, {51, 0}} {
			at(c.day)
			_, err := w.svc.Purge(context.Background())
			must(t, err)
			if n := w.count("notes", "id IN (?, ?)", above, note); n != c.left {
				t.Errorf("on day %v %d notes are left, want %d", c.day, n, c.left)
			}
		}
	})
}

// Someone who leaves a notebook takes what is in their Unfiled there to their
// own, with everything on it and its history.
func TestUnfiledGoesHomeWithItsMaker(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		w.joins("ada", "member")
		shared := w.subnotebook("Shared")
		note, under, binned, filed, template := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.all("owner", op("note_template", template, later(0), map[string]any{"name": "Fish", "sort_key": "a0"}))
		up, err := w.svc.CreateFile(ctx, w.users["ada"], w.ws, syncer.NewFile{Name: "map.png", Mime: "image/png", StorageKey: "k", Size: 1}, syncer.Limits{})
		must(t, err)
		w.all("ada",
			op("note", note, later(0), merge(newNote(nil, nil, "Lanternfish"), map[string]any{"template_id": template})),
			op("note", under, later(0), newNote(nil, note, "Below")),
			op("note", binned, later(0), newNote(nil, nil, "Binned")),
			op("note", binned, later(1), deletedNow()),
			op("note", filed, later(0), newNote(shared, nil, "For everyone")),
			op("note_update", uuid.NewString(), later(1), typed(t, note, 5, "It lights its own way.")),
			op("note_field", syncer.NoteFieldID(note, "home"), later(1), fieldOn(note, "home", "Home", "short_text", "Far down")),
			op("note_file", pairID(note, up.File.ID), later(1), map[string]any{"note_id": note, "file_id": up.File.ID, "added_by": w.users["ada"], "deleted_at": nil}),
		)
		w.all("ada", threadOn(w.users["ada"], note, uuid.NewString(), uuid.NewString(), "How far?", later(1))...)
		a, err := w.svc.CreateAttachment(ctx, w.users["ada"], w.ws, syncer.NewAttachment{ID: uuid.NewString(), NoteID: note, Filename: "fish.jpg", Mime: "image/jpeg", StorageKey: "k2", Size: 1})
		must(t, err)
		w.all("ada", op("note", note, later(3), map[string]any{"picture_id": a.ID}))
		home := w.in(w.personal("ada"))
		start := home.seq()
		theirs := func(where string) int {
			return w.count("notes", "unfiled_by = ? AND notebook_id = ?", w.users["ada"], where)
		}

		// Still a member: nothing moves.
		must(t, w.svc.SettleUnfiled(ctx, w.ws, w.users["ada"]))
		if theirs(w.ws) != 3 {
			t.Fatal("a member's Unfiled was taken away")
		}
		_, err = d.ExecContext(ctx, rebind(d, "DELETE FROM memberships WHERE notebook_id = ? AND user_id = ?"), w.ws, w.users["ada"])
		must(t, err)
		// Two at once.
		done := make(chan error, 2)
		for range 2 {
			go func() { done <- w.svc.SettleUnfiled(ctx, w.ws, w.users["ada"]) }()
		}
		must(t, <-done)
		must(t, <-done)
		if theirs(w.ws) != 0 || theirs(home.ws) != 3 || w.sees("member")[filed] == nil {
			t.Fatalf("%d stayed and %d came home", theirs(w.ws), theirs(home.ws))
		}
		has := home.sees("ada")
		if got := has[note]; got["body"] != "It lights its own way." || got["template_id"] != nil || got["picture_id"] != a.ID || has[under]["parent_id"] != note || has[binned]["deleted_at"] == nil {
			t.Errorf("at home: %v", got)
		}
		on := map[string]int{}
		snap, err := home.svc.Bootstrap(ctx, w.users["ada"], home.ws)
		must(t, err)
		for _, r := range snap.Rows {
			if r.Fields["note_id"] == note {
				on[r.Entity]++
			}
		}
		if want := map[string]int{"note_update": 1, "note_field": 1, "note_thread": 1, "note_comment": 1, "note_attachment": 1}; !reflect.DeepEqual(on, want) {
			t.Errorf("on the note: %v, want %v", on, want)
		}
		if versions, err := w.svc.NoteVersions(ctx, w.users["ada"], home.ws, note); err != nil || len(versions) == 0 {
			t.Errorf("its history: %d, %v", len(versions), err)
		}
		// A device that knows their own notebook hears of it all in one pull.
		rows, gone := told(home.changes("ada", start), note)
		if len(rows) != 6 || gone != 0 {
			t.Errorf("the device at home is sent %d rows (gone %d)", len(rows), gone)
		}
		// The notebook they left says nothing of it, to them or to anyone.
		if n := w.count("change_log", "notebook_id = ? AND scope = ?", w.ws, "user:"+w.users["ada"]); n != 0 {
			t.Errorf("the log still has %d entries of it", n)
		}
		if where, err := w.svc.Where(ctx, w.users["ada"], w.ws, "note_attachment", a.ID); err != nil || where != home.ws {
			t.Errorf("the picture's old address: %s, %v", where, err)
		}
		checkTree(t, home)
	})
}

// A notebook that is deleted sends everyone's Unfiled home first; an account
// that is deleted takes its own with it; and the daily purge does what was
// left over.
func TestUnfiledOutlivesTheNotebookAndNotTheAccount(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		w.joins("ada", "member")
		w.joins("bo", "guest")
		w.joins("cy", "member")
		notes := map[string]string{}
		for _, role := range []string{"ada", "bo", "cy", "member"} {
			notes[role] = uuid.NewString()
			w.all(role, op("note", notes[role], later(0), newNote(nil, nil, "Of "+role)), op("note_update", uuid.NewString(), later(1), typed(t, notes[role], 5, "Words.")))
		}
		// Cy's account goes, and what the daily purge finds of theirs with it.
		must(t, func() error {
			_, err := d.ExecContext(ctx, rebind(d, "UPDATE users SET deleted_at = ? WHERE id = ?"), store.Now(), w.users["cy"])
			return err
		}())
		for _, role := range []string{"cy", "ada"} {
			_, err := d.ExecContext(ctx, rebind(d, "DELETE FROM memberships WHERE notebook_id = ? AND user_id = ?"), w.ws, w.users[role])
			must(t, err)
		}
		_, err := d.ExecContext(ctx, rebind(d, "DELETE FROM notebooks WHERE id = ?"), w.personal("cy"))
		must(t, err)
		_, err = w.svc.Purge(ctx)
		must(t, err)
		if w.count("notes", "id = ?", notes["cy"]) != 0 || w.count("note_updates", "note_id = ?", notes["cy"]) != 0 {
			t.Error("a deleted account left its notes")
		}
		if w.count("notes", "id = ? AND notebook_id = ?", notes["ada"], w.personal("ada")) != 1 {
			t.Error("the purge did not take home what was left over")
		}

		must(t, w.svc.EndNotebook(ctx, w.ws, func(q store.Queries) error {
			return q.DeleteNotebook(ctx, sqlitedb.DeleteNotebookParams{ID: w.ws, Now: store.NullNow()})
		}))
		if w.count("notebooks", "id = ? AND deleted_at IS NULL", w.ws) != 0 {
			t.Fatal("the notebook is still there")
		}
		if got := w.in(w.personal("bo")).sees("bo")[notes["bo"]]; got["body"] != "Words." {
			t.Errorf("the guest's own note: %v", got)
		}
		// Someone who had no notebook of their own is given one.
		home, err := w.st.PersonalNotebookOf(ctx, w.users["member"])
		must(t, err)
		if got := w.in(home).sees("member")[notes["member"]]; got["body"] != "Words." {
			t.Errorf("the member's own note: %v", got)
		}
	})
}

// A subnotebook moves to another notebook with all that is in it. Those who saw it
// where it was do not any more, and it says nothing of the notebook it left.
func TestASubnotebookMovesToAnotherNotebook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newTree(t, d)
		s.joins("ada", "admin")
		other := s.in(uuid.NewString())
		now := store.Now()
		_, err := d.ExecContext(ctx, rebind(d, "INSERT INTO notebooks (id, name, slug, is_personal, created_at, updated_at) VALUES (?, 'Other', ?, FALSE, ?, ?)"), other.ws, other.ws, now, now)
		must(t, err)
		for role, as := range map[string]string{"ada": "owner", "member": "guest"} {
			_, err := d.ExecContext(ctx, rebind(d, "INSERT INTO memberships (notebook_id, user_id, role, created_at) VALUES (?, ?, ?, ?)"), other.ws, s.users[role], as, now)
			must(t, err)
		}
		// Something of every kind in it, and what others have of it.
		template, elsewhere := uuid.NewString(), s.world.note(s.world.subnotebook("Elsewhere"), "Beside").ID
		up, err := s.svc.CreateFile(ctx, s.users["owner"], s.ws, syncer.NewFile{SubnotebookID: s.subnotebook, Name: "map.png", Mime: "image/png", StorageKey: "k", Size: 1}, syncer.Limits{})
		must(t, err)
		loose, err := s.svc.CreateFile(ctx, s.users["owner"], s.ws, syncer.NewFile{Name: "rules.txt", Mime: "text/plain", StorageKey: "k2", Size: 1}, syncer.Limits{})
		must(t, err)
		attach := func(note, file string) syncer.Op {
			return op("note_file", pairID(note, file), s.at(2, "a"), map[string]any{"note_id": note, "file_id": file, "added_by": s.users["owner"], "deleted_at": nil})
		}
		s.all("owner", op("note_template", template, s.at(1, "a"), map[string]any{"name": "Fish", "sort_key": "a0"}), op("note", s.note, s.at(1, "a"), map[string]any{"template_id": template}),
			op("dictionary_word", syncer.WordID(s.ws, s.subnotebook, "Korrin"), s.at(1, "a"), wordIn("subnotebook_id", s.subnotebook, "Korrin", false)),
			attach(s.note, up.File.ID), attach(s.note, loose.File.ID), attach(elsewhere, up.File.ID))
		move := func(role, to string, private *bool) error {
			return s.svc.MoveSubnotebook(ctx, s.users[role], s.ws, s.subnotebook, syncer.SubnotebookMove{NotebookID: to, Private: private})
		}
		for _, c := range []struct {
			what, role, to string
			kind           apperr.Kind
		}{
			{"to where it is", "owner", s.ws, apperr.Invalid},
			{"to a notebook they are not in", "owner", other.ws, apperr.NotFound},
			{"by an editor", "guest", other.ws, apperr.Forbidden},
			{"by a guest there", "member", other.ws, apperr.Forbidden},
			{"to none", "ada", uuid.NewString(), apperr.NotFound},
		} {
			if err := move(c.role, c.to, nil); apperr.KindOf(err) != c.kind {
				t.Errorf("%s: %v", c.what, err)
			}
		}
		at, there := s.seq(), other.seq()
		must(t, move("ada", other.ws, nil))
		has := other.sees("ada")
		if has[s.note] == nil || has[s.under]["parent_id"] != s.note || has[s.field] == nil || has[s.say] == nil || has[up.File.ID] == nil || has[pairID(s.note, up.File.ID)] == nil {
			t.Errorf("not all of it came: %d rows", len(has))
		}
		if has[s.note]["template_id"] != nil || has[pairID(s.note, loose.File.ID)] != nil || has[s.note]["body"] != "Keeper of the light." {
			t.Errorf("the note: %v", has[s.note])
		}
		if has[syncer.WordID(other.ws, s.subnotebook, "Korrin")]["word"] != "Korrin" {
			t.Error("the word has not the ID a device there would give it")
		}
		if owner, notebook, _ := s.ownerOf(s.subnotebook); owner != s.users["ada"] || notebook != other.ws {
			t.Errorf("it is %s's in %s", owner, notebook)
		}
		// Nobody has it where it was: not its owner, a member or its guest.
		for _, role := range []string{"owner", "member", "guest"} {
			sees := s.sees(role)
			if s.pulled(role, at) != "reset" {
				t.Errorf("the %s was not made to load afresh", role)
			}
			for _, id := range []string{s.subnotebook, s.note, s.under, s.field, s.say, up.File.ID, pairID(elsewhere, up.File.ID)} {
				if row := sees[id]; row != nil && row["deleted_at"] == nil {
					t.Errorf("the %s still has %v", role, row)
				}
			}
		}
		if s.count("subnotebook_people", "subnotebook_id = ?", s.subnotebook) != 0 || s.count("change_log", "notebook_id = ? AND scope = ?", s.ws, s.subnotebook) != 0 {
			t.Error("the notebook it left still says who was in it, or what")
		}
		if other.pulled("ada", there) != "reset" {
			t.Error("who sees it now was not made to load afresh")
		}
		if got := other.sees("member"); len(got) != 0 {
			t.Errorf("a guest there sees %v", got)
		}
		if n := other.count("activity", "subnotebook_id = ? AND notebook_id = ? AND kind = 'moved'", s.subnotebook, other.ws); n != 1 {
			t.Errorf("%d entries say that it moved", n)
		}
		checkTree(t, other)

		// Home, where nothing is private, there being nobody to keep it from.
		private := true
		must(t, other.svc.MoveSubnotebook(ctx, s.users["ada"], other.ws, s.subnotebook, syncer.SubnotebookMove{NotebookID: s.personal("ada"), Private: &private}))
		if _, notebook, private := s.ownerOf(s.subnotebook); notebook != s.personal("ada") || private {
			t.Errorf("in %s, private %t", notebook, private)
		}
	})
}

// A subnotebook that is to be private where it goes is so from the start.
func TestASubnotebookThatMovesCanBePrivateThere(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newTree(t, d)
		private := true
		to := s.in(uuid.NewString())
		now := store.Now()
		_, err := d.ExecContext(context.Background(), rebind(d, "INSERT INTO notebooks (id, name, slug, is_personal, created_at, updated_at) VALUES (?, 'Other', ?, FALSE, ?, ?)"), to.ws, to.ws, now, now)
		must(t, err)
		for role, as := range map[string]string{"owner": "member", "member": "owner"} {
			_, err := d.ExecContext(context.Background(), rebind(d, "INSERT INTO memberships (notebook_id, user_id, role, created_at) VALUES (?, ?, ?, ?)"), to.ws, s.users[role], as, now)
			must(t, err)
		}
		must(t, s.svc.MoveSubnotebook(context.Background(), s.users["owner"], s.ws, s.subnotebook, syncer.SubnotebookMove{NotebookID: to.ws, Private: &private}))
		if got := to.sees("member"); len(got) != 0 {
			t.Errorf("the owner of the notebook sees %d rows of a private subnotebook", len(got))
		}
		if strings.Contains(to.pulled("member", 0), s.subnotebook) || to.sees("owner")[s.note] == nil {
			t.Error("it is told to others, or lost to its owner")
		}
		if to.sees("owner")[s.under] == nil {
			t.Error("not all of it came")
		}
	})
}

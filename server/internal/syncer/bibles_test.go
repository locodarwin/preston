package syncer_test

import (
	"context"
	"encoding/json"
	"fmt"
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

// sees is what a person's device holds after loading the library, by ID.
func (w *world) sees(role string) map[string]map[string]any {
	w.t.Helper()
	snap, err := w.svc.Bootstrap(context.Background(), w.users[role], w.ws)
	must(w.t, err)
	out := map[string]map[string]any{}
	for _, r := range snap.Rows {
		out[r.ID] = r.Fields
	}
	return out
}

// seq is the library's change number.
func (w *world) seq() int64 {
	w.t.Helper()
	seq, err := w.st.GetChangeSeq(context.Background(), w.ws)
	must(w.t, err)
	return seq
}

// pulled is what a person's device is told after a change number, as text to
// look for words in, or "reset" where it must load everything again.
func (w *world) pulled(role string, after int64) string {
	w.t.Helper()
	changes, err := w.svc.Pull(context.Background(), w.users[role], w.ws, after)
	if apperr.KindOf(err) == apperr.Gone {
		return "reset"
	}
	must(w.t, err)
	raw, err := json.Marshal(changes.Changes)
	must(w.t, err)
	return string(raw)
}

// all pushes ops that must each be taken.
func (w *world) all(role string, ops ...syncer.Op) {
	w.t.Helper()
	for i, res := range w.push(role, ops...) {
		if res.Status != "applied" {
			w.t.Fatalf("%s %s: %s (%s)", ops[i].Entity, ops[i].ID, res.Status, res.Message)
		}
	}
}

func fieldOn(page string, field any, name, kind, value string) map[string]any {
	return map[string]any{"page_id": page, "field_id": field, "name": name, "kind": kind, "value": value, "sort_key": "a0", "deleted_at": nil}
}

func typed(t *testing.T, page string, client uint64, text string) map[string]any {
	t.Helper()
	return map[string]any{"page_id": page, "data": encode(edit(t, client, text)), "deleted_at": nil}
}

func jotOf(user string, project any, body string) map[string]any {
	return map[string]any{"project_id": project, "created_by": user, "body": body, "sort_key": "a0", "deleted_at": nil}
}

// wordIn is a word for one list: owner names the field that says whose.
func wordIn(owner, id, word string, ignored bool) map[string]any {
	return merge(map[string]any{"user_id": nil, "project_id": nil, "series_id": nil, "word": word, "ignored": ignored, "deleted_at": nil}, map[string]any{owner: id})
}

// threadOn is a thread on a page and its first comment.
func threadOn(user, page, thread, comment, text, hlc string) []syncer.Op {
	return []syncer.Op{
		op("page_thread", thread, hlc, map[string]any{"page_id": page, "created_by": user, "quote": "", "anchor": "", "resolved_at": nil, "deleted_at": nil}),
		op("page_comment", comment, hlc, map[string]any{"page_id": page, "thread_id": thread, "author_id": user, "body": text, "deleted_at": nil}),
	}
}

// saga is a series with a project in it that is shared with the guest, the
// story bible of which has a page with a subpage, a field and a comment.
type saga struct {
	*world
	now                                   time.Time
	series, project                       string
	story, bible                          string
	page, under, field, thread, commentID string
}

func (s *saga) at(second int, node string) string {
	return hlcAt(s.now.Add(time.Duration(second)*time.Second), node)
}

func newSaga(t *testing.T, d *db.DB) *saga {
	t.Helper()
	s := &saga{world: newWorld(t, d), now: time.Now(), series: uuid.NewString()}
	s.project = s.world.project("The lighthouse")
	s.story, s.bible = syncer.SpaceID(s.project, "bible"), syncer.SpaceID(s.series, "bible")
	s.page, s.under, s.thread, s.commentID = uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	s.field = syncer.PageFieldID(s.page, "character-home")
	s.all("owner",
		op("series", s.series, s.at(0, "a"), newSeries("The tides")),
		op("project", s.project, s.at(0, "a"), map[string]any{"series_id": s.series}),
		op("page", s.page, s.at(0, "a"), newPage(s.project, nil, "Korrin")),
		op("page", s.under, s.at(0, "a"), newPage(s.project, s.page, "Her brother")),
		op("page_field", s.field, s.at(0, "a"), fieldOn(s.page, "character-home", "Home", "short_text", "The mainland")),
		op("page_update", uuid.NewString(), s.at(0, "a"), typed(t, s.page, 41, "Keeper of the light.")),
	)
	s.all("owner", threadOn(s.users["owner"], s.page, s.thread, s.commentID, "Older than this?", s.at(0, "a"))...)
	s.share(s.project, true)
	return s
}

func TestWhoSeesABible(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newSaga(t, d)
		other := s.world.project("Winter")
		link, seriesPage, template := syncer.PairID(s.story, other), uuid.NewString(), uuid.NewString()
		hiddenPage := uuid.NewString()
		after := s.seq()
		s.all("owner",
			seriesBibleOf(s.series, s.at(1, "a")),
			op("page", seriesPage, s.at(1, "a"), pageIn(s.bible, nil, "The Order of the Lamp")),
			op("page_field", syncer.PageFieldID(seriesPage, "x"), s.at(1, "a"), fieldOn(seriesPage, "x", "Leader", "short_text", "Mother Ansel")),
			op("page", hiddenPage, s.at(1, "a"), newPage(other, nil, "Snowed in")),
			op("space_link", link, s.at(1, "a"), map[string]any{"space_id": s.story, "project_id": other, "series_id": nil, "deleted_at": nil}),
			op("page_template", template, s.at(1, "a"), map[string]any{"name": "Ship", "sort_key": "a1"}),
			op("page", s.page, s.at(1, "a"), map[string]any{"title": "Korrin Vale"}),
		)
		theirs := []string{s.story, s.page, s.under, s.field, s.thread, s.commentID}
		members := []string{s.bible, seriesPage, syncer.PageFieldID(seriesPage, "x"), hiddenPage, link, template, s.series}
		for _, role := range []string{"owner", "member"} {
			has := s.sees(role)
			for _, id := range slices.Concat(theirs, members) {
				if has[id] == nil {
					t.Errorf("the %s lacks %s", role, id)
				}
			}
		}
		has := s.sees("guest")
		for _, id := range theirs {
			if has[id] == nil {
				t.Errorf("the guest lacks %s of the project shared with them", id)
			}
		}
		for _, id := range members {
			if has[id] != nil {
				t.Errorf("the guest has %v", has[id])
			}
		}
		// Nor by the log, nor by asking.
		told := s.pulled("guest", after)
		if !strings.Contains(told, "Korrin Vale") {
			t.Errorf("the guest is not told of a page they see: %s", told)
		}
		for _, id := range append([]string{"Lamp", "Ansel", "Snowed", "Ship"}, members...) {
			if strings.Contains(told, id) {
				t.Errorf("the guest is told of %s: %s", id, told)
			}
		}
		ctx := context.Background()
		for _, at := range [][2]string{{"space", s.bible}, {"page", seriesPage}, {"page", hiddenPage}, {"space_link", link}, {"page_template", template}} {
			if _, err := s.svc.Get(ctx, s.users["guest"], s.ws, at[0], at[1]); apperr.KindOf(err) != apperr.NotFound {
				t.Errorf("the guest reads a %s: %v", at[0], err)
			}
			list, err := s.svc.List(ctx, s.users["guest"], s.ws, at[0], syncer.Query{})
			if err == nil && slices.ContainsFunc(list.Rows, func(r syncer.Record) bool { return r.ID == at[1] }) {
				t.Errorf("the guest is listed a %s", at[0])
			}
		}
		// The project that uses the bible is shared too: the link shows a
		// guest of it nothing of the bible, and a guest of the bible's
		// project nothing of the other.
		s.share(s.project, false)
		s.share(other, true)
		has = s.sees("guest")
		for _, id := range append([]string{link, s.series}, theirs...) {
			if has[id] != nil {
				t.Errorf("through a link the guest has %v", has[id])
			}
		}
		if has[hiddenPage] == nil {
			t.Error("the guest lacks the page of the project they have now")
		}
		// What a guest may write: a shared project's bible is theirs to
		// make, but not to name or hand on, and no other is.
		notes := syncer.SpaceID(other, "notes")
		s.all("guest", op("space", notes, s.at(2, "g"), newSpace("notes", other, nil)), op("page", uuid.NewString(), s.at(2, "g"), pageIn(notes, nil, "Ask Ansel")))
		for what, o := range map[string]syncer.Op{
			"names it":           op("space", notes, s.at(3, "g"), map[string]any{"name": "Mine"}),
			"deletes it":         op("space", notes, s.at(3, "g"), map[string]any{"deleted_at": s.now}),
			"makes a series'":    op("space", syncer.SpaceID(s.series, "notes"), s.at(3, "g"), newSpace("notes", nil, s.series)),
			"makes another's":    op("space", syncer.SpaceID(s.project, "notes"), s.at(3, "g"), newSpace("notes", s.project, nil)),
			"links it":           op("space_link", syncer.PairID(syncer.SpaceID(other, "bible"), s.series), s.at(3, "g"), map[string]any{"space_id": syncer.SpaceID(other, "bible"), "series_id": s.series}),
			"changes a template": op("page_template", template, s.at(3, "g"), map[string]any{"name": "Boat"}),
			"moves a page out":   op("page", hiddenPage, s.at(3, "g"), map[string]any{"space_id": s.story}),
			"takes a page in":    op("page", s.page, s.at(3, "g"), map[string]any{"space_id": notes, "parent_id": nil}),
		} {
			if res := s.push("guest", o)[0]; res.Status != "rejected" {
				t.Errorf("a guest %s: %s", what, res.Status)
			}
		}
	})
}

// The story bible of a book that joined a series becomes the series': every
// page goes with all it has, whoever could see it only through the book no
// longer does, and what was written meanwhile on a device that was offline
// goes along.
func TestAStoryBibleBecomesTheSeries(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newSaga(t, d)
		user, there := s.world.project("Winter"), uuid.NewString()
		binned := uuid.NewString()
		s.all("owner",
			// The series has a bible with a page of its own.
			seriesBibleOf(s.series, s.at(1, "a")),
			op("space", s.bible, s.at(2, "a"), map[string]any{"name": "The tides, all of it"}),
			op("page", there, s.at(1, "a"), pageIn(s.bible, nil, "The Order of the Lamp")),
			op("page", binned, s.at(1, "a"), newPage(s.project, nil, "A bad idea")),
			op("page", binned, s.at(2, "a"), map[string]any{"deleted_at": s.now}),
			op("space_link", syncer.PairID(s.story, user), s.at(1, "a"), map[string]any{"space_id": s.story, "project_id": user, "series_id": nil, "deleted_at": nil}),
			op("space_link", syncer.PairID(s.story, s.series), s.at(1, "a"), map[string]any{"space_id": s.story, "project_id": nil, "series_id": s.series, "deleted_at": nil}),
		)
		versions, err := s.svc.PageVersions(ctx, s.users["member"], s.ws, s.page)
		must(t, err)
		if len(versions) == 0 {
			t.Fatal("the page has no version to keep")
		}
		guestAt, memberAt := s.seq(), s.seq()

		// Offline, a member writes in the bible, not knowing.
		late, lateUnder := uuid.NewString(), uuid.NewString()
		offline := []syncer.Op{
			bibleOf(s.project, s.at(20, "b")),
			op("page", s.page, s.at(20, "b"), map[string]any{"title": "Korrin Vale"}),
			op("page_field", s.field, s.at(20, "b"), map[string]any{"value": "The rock"}),
			op("page_update", uuid.NewString(), s.at(20, "b"), typed(t, s.under, 42, "He never wrote back.")),
			op("page", late, s.at(20, "b"), newPage(s.project, nil, "The storm of '61")),
			op("page", lateUnder, s.at(20, "b"), newPage(s.project, late, "Who drowned")),
		}
		// The guest does too.
		guests := op("page", s.under, s.at(20, "g"), map[string]any{"title": "Mine"})

		s.all("owner", op("space", s.story, s.at(10, "a"), map[string]any{"moved_to_id": s.bible}))
		s.all("member", offline...)
		if res := s.push("guest", guests)[0]; res.Status != "rejected" || res.Row != nil {
			t.Errorf("a guest's edit to a page now the series': %s, %v", res.Status, res.Row)
		}

		has := s.sees("member")
		for id, title := range map[string]string{s.page: "Korrin Vale", s.under: "Her brother", there: "The Order of the Lamp", late: "The storm of '61", lateUnder: "Who drowned", binned: "A bad idea"} {
			if has[id]["space_id"] != s.bible || has[id]["title"] != title {
				t.Errorf("%s: %v", title, has[id])
			}
		}
		if has[s.under]["parent_id"] != s.page || has[lateUnder]["parent_id"] != late || has[binned]["deleted_at"] == nil {
			t.Error("the pages did not keep their places")
		}
		if has[s.under]["body"] != "He never wrote back." || has[s.page]["body"] != "Keeper of the light." || has[s.field]["value"] != "The rock" {
			t.Errorf("text: %v, %v, %v", has[s.under]["body"], has[s.page]["body"], has[s.field]["value"])
		}
		if has[s.thread] == nil || has[s.commentID]["body"] != "Older than this?" {
			t.Error("the comments are gone")
		}
		if has[s.story]["moved_to_id"] != s.bible || has[s.bible]["name"] != "The tides, all of it" {
			t.Errorf("the spaces: %v, %v", has[s.story], has[s.bible])
		}
		if kept, err := s.svc.PageVersions(ctx, s.users["member"], s.ws, s.page); err != nil || len(kept) < len(versions) {
			t.Errorf("%d versions, had %d: %v", len(kept), len(versions), err)
		}
		// Who used the one uses the other, but the series needs no link.
		if l := has[syncer.PairID(s.bible, user)]; l == nil || l["deleted_at"] != nil {
			t.Errorf("the link did not go along: %v", l)
		}
		if has[syncer.PairID(s.bible, s.series)] != nil || has[syncer.PairID(s.story, user)]["deleted_at"] == nil {
			t.Error("links are left that say nothing")
		}
		// A member's device is told; the guest's starts again, without any.
		if told := s.pulled("member", memberAt); !strings.Contains(told, s.under) || !strings.Contains(told, s.bible) {
			t.Errorf("a member's device is told %s", told)
		}
		if told := s.pulled("guest", guestAt); told != "reset" {
			t.Errorf("the guest's device is told %s", told)
		}
		for _, id := range []string{s.page, s.under, s.field, s.thread, s.commentID, late, there, s.bible} {
			if row := s.sees("guest")[id]; row != nil {
				t.Errorf("the guest still has %v", row)
			}
		}
		if _, err := s.svc.PageVersions(ctx, s.users["guest"], s.ws, s.page); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("the guest reads its versions: %v", err)
		}

		// The project leaves the series: the pages stay, and its own bible
		// takes new ones.
		s.all("owner", op("project", s.project, s.at(30, "a"), map[string]any{"series_id": nil}))
		fresh := uuid.NewString()
		s.all("member", op("page", fresh, s.at(31, "b"), newPage(s.project, nil, "Anew")))
		has = s.sees("member")
		if has[s.story]["moved_to_id"] != nil || has[fresh]["space_id"] != s.story || has[s.page]["space_id"] != s.bible {
			t.Errorf("after leaving: %v, %v, %v", has[s.story], has[fresh], has[s.page])
		}
		if s.sees("guest")[fresh] == nil {
			t.Error("the guest lacks the project's new page")
		}
		// Pages come back one tree at a time, and the guest gains them whole.
		s.all("owner", op("page", s.page, s.at(32, "a"), map[string]any{"space_id": s.story, "parent_id": nil}))
		guest := s.sees("guest")
		for _, id := range []string{s.page, s.under, s.field, s.thread, s.commentID} {
			if guest[id] == nil {
				t.Errorf("the guest lacks %s, back in the project", id)
			}
		}
		if guest[there] != nil || guest[late] != nil {
			t.Error("the guest gained pages that stayed")
		}
	})
}

func TestOnlyTheSeriesTakesABible(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newSaga(t, d)
		elsewhere, notes := uuid.NewString(), syncer.SpaceID(s.series, "notes")
		alone := s.world.project("Alone")
		s.all("owner", seriesBibleOf(s.series, s.at(1, "a")), op("space", notes, s.at(1, "a"), newSpace("notes", nil, s.series)),
			op("series", elsewhere, s.at(1, "a"), newSeries("Other")), seriesBibleOf(elsewhere, s.at(1, "a")))
		for what, c := range map[string][2]string{
			"another series' bible":     {s.story, syncer.SpaceID(elsewhere, "bible")},
			"the series' notes":         {s.story, notes},
			"another project's bible":   {s.story, syncer.SpaceID(alone, "bible")},
			"a series it is not in":     {syncer.SpaceID(alone, "bible"), s.bible},
			"itself":                    {s.story, s.story},
			"a space there is not":      {s.story, uuid.NewString()},
			"a series' bible elsewhere": {s.bible, syncer.SpaceID(elsewhere, "bible")},
		} {
			to := fields(map[string]any{"moved_to_id": c[1]})
			if _, _, err := s.write("owner", syncer.Write{Entity: "space", ID: c[0], Mode: syncer.Update, Fields: to}); apperr.KindOf(err) != apperr.Invalid {
				t.Errorf("%s through REST: %v", what, err)
			}
			// From a device it changes nothing, and the device is told so.
			w := s.push("owner", op("space", c[0], s.at(5, "a"), map[string]any{"moved_to_id": c[1], "name": "Kept"}))[0]
			if row := s.sees("owner")[c[0]]; w.Status != "applied" || row["moved_to_id"] != nil || row["name"] != "Kept" {
				t.Errorf("%s: %s, %v", what, w.Status, row)
			}
		}
		if got := s.sees("guest")[s.page]; got == nil || got["space_id"] != s.story {
			t.Errorf("the page went: %v", got)
		}
		// Into a bible in the trash nothing goes until it is back.
		s.all("owner", op("space", s.story, s.at(6, "a"), map[string]any{"moved_to_id": s.bible}), op("space", s.bible, s.at(7, "a"), map[string]any{"deleted_at": s.now}))
		late := uuid.NewString()
		s.all("member", op("page", late, s.at(8, "b"), newPage(s.project, nil, "Late")))
		if got := s.sees("member")[late]["space_id"]; got != s.story {
			t.Errorf("a page went to a bible in the trash: %v", got)
		}
		s.all("owner", op("space", s.bible, s.at(9, "a"), map[string]any{"deleted_at": nil}))
		if got := s.sees("member")[late]["space_id"]; got != s.bible {
			t.Errorf("the page did not follow once the bible was back: %v", got)
		}
	})
}

func TestMovingPagesWhileSomeoneWritesInOne(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newSaga(t, d)
		other := s.world.project("Winter")
		deep, sibling := uuid.NewString(), uuid.NewString()
		s.all("owner", op("page", deep, s.at(1, "a"), newPage(s.project, s.under, "His letters")), op("page", sibling, s.at(1, "a"), newPage(s.project, nil, "Tides")))
		to := syncer.SpaceID(other, "bible")
		guestAt := s.seq()

		// One device moves the tree to another book; one that has not heard
		// types two levels down, adds a page there, and takes one out of it.
		s.all("owner", op("page", s.page, s.at(2, "a"), map[string]any{"space_id": to}))
		added := uuid.NewString()
		s.all("member",
			op("page_update", uuid.NewString(), s.at(1, "b"), typed(t, deep, 43, "Dear Korrin.")),
			op("page", added, s.at(1, "b"), newPage(s.project, deep, "The last letter")),
			op("page", s.under, s.at(3, "b"), map[string]any{"parent_id": sibling, "space_id": s.story}),
		)
		has := s.sees("member")
		for id, space := range map[string]string{s.page: to, s.under: s.story, deep: s.story, added: s.story, sibling: s.story} {
			if has[id]["space_id"] != space {
				t.Errorf("%v is in %v, want %s", has[id]["title"], has[id]["space_id"], space)
			}
		}
		if has[deep]["body"] != "Dear Korrin." || has[added]["parent_id"] != deep || has[s.field] == nil {
			t.Errorf("what was written: %v", has[deep])
		}
		if s.pulled("guest", guestAt) != "reset" {
			t.Error("the guest was not made to load afresh")
		}
		guest := s.sees("guest")
		if guest[s.page] != nil || guest[s.field] != nil || guest[s.thread] != nil || guest[deep] == nil || guest[added] == nil {
			t.Error("the guest sees other than the project's own")
		}

		// The page inside moved on a device before the tree did elsewhere:
		// the older move does not pull it out of its parent's space.
		s.all("owner", op("page", sibling, s.at(10, "a"), map[string]any{"space_id": to}))
		s.all("member", op("page", deep, s.at(9, "b"), map[string]any{"space_id": s.story}))
		if got := s.sees("member")[deep]["space_id"]; got != to {
			t.Errorf("a page left its parent's space: %v", got)
		}
		// A script must say what it means.
		if _, _, err := s.write("owner", syncer.Write{Entity: "page", ID: deep, Mode: syncer.Update, Fields: fields(map[string]any{"space_id": s.story})}); apperr.KindOf(err) != apperr.Invalid {
			t.Errorf("a space other than the parent's through REST: %v", err)
		}
		rec := s.mustWrite("owner", syncer.Write{Entity: "page", ID: deep, Mode: syncer.Update, Fields: fields(map[string]any{"space_id": s.story, "parent_id": nil})})
		var space string
		must(t, json.Unmarshal(mustJSON(t, rec.Fields["space_id"]), &space))
		if space != s.story {
			t.Errorf("moved to %v", rec.Fields["space_id"])
		}
	})
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	must(t, err)
	return raw
}

// A link into a space someone cannot see never tells them what the page is
// called: not when it is made, not when the page is renamed.
func TestLinksBetweenSpaces(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newSaga(t, d)
		secret, open := uuid.NewString(), uuid.NewString()
		s.all("owner", seriesBibleOf(s.series, s.at(1, "a")), op("page", secret, s.at(1, "a"), pageIn(s.bible, nil, "The traitor")),
			op("page", open, s.at(1, "a"), pageIn(s.bible, nil, "Ports")))
		href := func(id string) string { return "/series/" + s.series + "?tab=bible&page=" + id }
		// In the project's page, a link to the series' with words of its own;
		// in the series', links to both.
		s.all("owner",
			op("page_update", uuid.NewString(), s.at(2, "a"), typed(t, s.under, 44, "See [someone]("+href(secret)+").")),
			op("page_update", uuid.NewString(), s.at(2, "a"), typed(t, open, 45, "See [The traitor]("+href(secret)+") and [Korrin](/projects/"+s.project+"?tab=bible&page="+s.page+").")),
			op("page", secret, s.at(3, "a"), map[string]any{"title": "Ansel"}),
			op("page", s.page, s.at(3, "a"), map[string]any{"title": "Korrin Vale"}),
		)
		if got := s.sees("member")[open]["body"]; got != "See [Ansel]("+href(secret)+") and [Korrin Vale](/projects/"+s.project+"?tab=bible&page="+s.page+")." {
			t.Errorf("the series' page reads %v", got)
		}
		for id, row := range s.sees("guest") {
			if raw := string(mustJSON(t, row)); strings.Contains(raw, "Ansel") || strings.Contains(raw, "traitor") {
				t.Errorf("the guest reads the title in %s: %s", id, raw)
			}
		}
		// A link field names a page anywhere the person sees, and to a guest
		// a hidden page and none at all are the same.
		ally := uuid.NewString()
		s.all("owner", op("page_field", ally, s.at(4, "a"), fieldOn(s.page, nil, "Ally", "link", secret)))
		if got := s.sees("guest")[ally]; got["value"] != secret || strings.Contains(fmt.Sprint(got), "Ansel") {
			t.Errorf("the guest's link field: %v", got)
		}
		var said []string
		for _, id := range []string{secret, uuid.NewString()} {
			_, _, err := s.write("guest", syncer.Write{Entity: "page_field", Mode: syncer.Create, Fields: fields(map[string]any{"page_id": s.page, "name": "Foe", "kind": "link", "value": id})})
			said = append(said, fmt.Sprint(apperr.KindOf(err), err))
			mine := uuid.NewString()
			s.all("guest", op("page_field", mine, s.at(5, "g"), fieldOn(s.page, nil, "Foe", "link", id)))
			said = append(said, fmt.Sprint(s.sees("guest")[mine]["value"]))
		}
		if said[0] != said[2] || said[1] != said[3] || said[1] != "" {
			t.Errorf("a hidden page is told from none: %q", said)
		}
	})
}

func TestTemplatesChangeNoPage(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newSaga(t, d)
		template := uuid.NewString()
		home := map[string]any{"id": "home", "name": "Home", "kind": "short_text"}
		age := map[string]any{"id": "age", "name": "Age", "kind": "number"}
		s.all("owner",
			op("page_template", template, s.at(1, "a"), map[string]any{"name": "Sailor", "recognized": true, "fields": []any{home, age}, "body": "## Voyages", "sort_key": "a0"}),
			op("page", s.page, s.at(1, "a"), map[string]any{"template_id": template}),
			op("page_field", syncer.PageFieldID(s.page, "home"), s.at(1, "a"), fieldOn(s.page, "home", "Home", "short_text", "The rock")),
		)
		before := s.sees("member")
		memberAt := s.seq()
		// Meanwhile the template loses a field, renames one and gains one.
		s.all("owner", op("page_template", template, s.at(3, "a"), map[string]any{"name": "Seafarer", "body": "## Ships",
			"fields": []any{map[string]any{"id": "home", "name": "Port", "kind": "short_text"}, map[string]any{"id": "ship", "name": "Ship", "kind": "link"}}}))
		// And someone offline fills in the one it lost.
		aged := syncer.PageFieldID(s.page, "age")
		s.all("member", op("page_field", aged, s.at(2, "b"), fieldOn(s.page, "age", "Age", "number", "34")))
		after := s.sees("member")
		for _, id := range []string{s.page, syncer.PageFieldID(s.page, "home")} {
			if fmt.Sprint(before[id]) != fmt.Sprint(after[id]) {
				t.Errorf("a page changed with its template:\n %v\n %v", before[id], after[id])
			}
		}
		if after[aged]["value"] != "34" || after[template]["name"] != "Seafarer" {
			t.Errorf("%v, %v", after[aged], after[template])
		}
		// The values pages have are of the kind the field had.
		res := s.push("owner", op("page_template", template, s.at(4, "a"), map[string]any{"fields": []any{map[string]any{"id": "home", "name": "Port", "kind": "number"}}}))[0]
		if res.Status != "rejected" || !strings.Contains(res.Message, "kind") {
			t.Errorf("a field changed its kind: %s %s", res.Status, res.Message)
		}
		// Deleted, and in time gone for good: the pages keep all of it, and
		// every device hears that they have no template now.
		s.all("owner", op("page_template", template, s.at(5, "a"), map[string]any{"deleted_at": s.now}))
		s.svc.SetNow(func() time.Time { return time.Now().Add((syncer.TrashDays*24 + 1) * time.Hour).UTC() })
		if n, err := s.svc.Purge(context.Background()); err != nil || n != 1 {
			t.Fatalf("purged %d, %v", n, err)
		}
		after = s.sees("member")
		if after[s.page]["template_id"] != nil || after[aged]["value"] != "34" || after[template] != nil {
			t.Errorf("after the template went: %v", after[s.page])
		}
		if told := s.pulled("member", memberAt); !strings.Contains(told, `"template_id":null`) {
			t.Errorf("devices are told %s", told)
		}
	})
}

func TestTwoPeopleFillInAPage(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newSaga(t, d)
		// Two devices offline each fill in a field, and both a third.
		id := func(field string) string { return syncer.PageFieldID(s.page, field) }
		s.all("member",
			op("page_field", id("born"), s.at(1, "b"), fieldOn(s.page, "born", "Born", "date", "Spring, year 9")),
			op("page_field", id("looks"), s.at(1, "b"), fieldOn(s.page, "looks", "Looks", "long_text", "Tall.\nGray eyes.")))
		s.all("guest",
			op("page_field", id("role"), s.at(2, "g"), fieldOn(s.page, "role", "Role", "short_text", "Keeper")),
			op("page_field", id("looks"), s.at(2, "g"), fieldOn(s.page, "looks", "Looks", "long_text", "Short.")))
		s.all("owner", op("page_field", id("born"), s.at(1, "a"), map[string]any{"name": "Birthday"}))
		for _, role := range []string{"member", "guest"} {
			has := s.sees(role)
			for field, want := range map[string]string{"born": "Spring, year 9", "role": "Keeper", "looks": "Short.", "character-home": "The mainland"} {
				if got := has[id(field)]["value"]; got != want {
					t.Errorf("the %s reads %s as %v, want %s", role, field, got, want)
				}
			}
		}
		if n := s.count("page_fields", "page_id = ?", s.page); n != 4 {
			t.Errorf("%d fields on the page", n)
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
			res := s.push("member", op("page_field", uuid.NewString(), s.at(3, "b"), fieldOn(s.page, nil, "Test", c.kind, c.value)))[0]
			if (res.Status == "applied") != c.ok {
				t.Errorf("%s %.20q: %s %s", c.kind, c.value, res.Status, res.Message)
			}
		}
		// A field keeps its kind and its page, and its ID goes with them.
		for what, o := range map[string]syncer.Op{
			"another kind": op("page_field", id("role"), s.at(4, "b"), map[string]any{"kind": "number"}),
			"another page": op("page_field", id("role"), s.at(4, "b"), map[string]any{"page_id": s.under}),
			"an ID of its own for a template's field": op("page_field", uuid.NewString(), s.at(4, "b"), fieldOn(s.page, "eyes", "Eyes", "short_text", "")),
			"another field's ID":                      op("page_field", id("eyes"), s.at(4, "b"), fieldOn(s.page, nil, "Eyes", "short_text", "")),
		} {
			if res := s.push("member", o)[0]; res.Status != "rejected" {
				t.Errorf("%s: %s", what, res.Status)
			}
		}
	})
}

// A jot is its writer's alone: nothing tells anyone else, an owner included,
// what it says or that it is there.
func TestJotsArePrivate(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newSaga(t, d)
		jot, guests, after := uuid.NewString(), uuid.NewString(), s.seq()
		s.all("member", op("jot", jot, s.at(1, "b"), jotOf(s.users["member"], s.project, "Kill off Ansel?")))
		s.all("guest", op("jot", guests, s.at(1, "g"), jotOf(s.users["guest"], s.project, "Too slow here")))
		s.all("member", op("jot", jot, s.at(2, "b"), map[string]any{"body": "Kill off Ansel in part two?"}))
		if got := s.sees("member")[jot]["body"]; got != "Kill off Ansel in part two?" {
			t.Fatalf("its writer reads %v", got)
		}
		if !strings.Contains(s.pulled("member", after), "Ansel") || strings.Contains(s.pulled("member", after), "Too slow") {
			t.Error("the writer's other device is told wrong")
		}
		s.all("member", op("jot", jot, s.at(3, "b"), map[string]any{"deleted_at": s.now}))
		for _, role := range []string{"owner", "guest"} {
			if s.sees(role)[jot] != nil || strings.Contains(s.pulled(role, after), jot) {
				t.Errorf("the %s is sent the jot", role)
			}
			if _, err := s.svc.Get(ctx, s.users[role], s.ws, "jot", jot); apperr.KindOf(err) != apperr.NotFound {
				t.Errorf("the %s reads it: %v", role, err)
			}
			list, err := s.svc.List(ctx, s.users[role], s.ws, "jot", syncer.Query{IncludeDeleted: true})
			must(t, err)
			trash, err := s.svc.Trash(ctx, s.users[role], s.ws)
			must(t, err)
			if strings.Contains(string(mustJSON(t, list)), "Ansel") || strings.Contains(string(mustJSON(t, trash)), "Ansel") {
				t.Errorf("the %s is listed it", role)
			}
			// Nor is it counted, where the cursor would name it.
			if one, err := s.svc.List(ctx, s.users[role], s.ws, "jot", syncer.Query{IncludeDeleted: true, Limit: 1}); err != nil || len(one.Rows) == 0 && one.Next != "" || one.Next == jot {
				t.Errorf("the %s's list ends at %s: %v", role, one.Next, err)
			}
			// To write to it is to write to a row there is not.
			none := uuid.NewString()
			var said []string
			for _, id := range []string{jot, none} {
				res := s.push(role, op("jot", id, s.at(4, "x"), map[string]any{"body": "Mine"}))[0]
				_, _, err := s.write(role, syncer.Write{Entity: "jot", ID: id, Mode: syncer.Update, Fields: fields(map[string]any{"body": "Mine"})})
				_, _, gone := s.write(role, syncer.Write{Entity: "jot", ID: id, Mode: syncer.Delete})
				said = append(said, fmt.Sprint(res.Status, res.Message, res.Row, err, gone))
			}
			if said[0] != said[1] {
				t.Errorf("the %s can tell it is there:\n %s\n %s", role, said[0], said[1])
			}
		}
		trash, err := s.svc.Trash(ctx, s.users["member"], s.ws)
		must(t, err)
		if !strings.Contains(string(mustJSON(t, trash)), "Ansel") {
			t.Error("its writer cannot bring it back")
		}
		if res := s.push("owner", op("jot", uuid.NewString(), s.at(5, "a"), jotOf(s.users["member"], nil, "Signed, them")))[0]; res.Status != "rejected" {
			t.Error("a jot was made in someone else's name")
		}
		// The guest loses the project and keeps what they noted.
		s.share(s.project, false)
		if s.sees("guest")[guests] == nil {
			t.Error("the guest lost their own jot")
		}
	})
}

func TestDictionaryWords(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newSaga(t, d)
		id := func(list, word string) string { return syncer.WordID(s.ws, list, word) }
		me, after := s.users["member"], s.seq()
		s.all("member",
			op("dictionary_word", id(me, "Voss"), s.at(1, "b"), wordIn("user_id", me, "Voss", false)),
			op("dictionary_word", id(s.project, "Korrin"), s.at(1, "b"), wordIn("project_id", s.project, "Korrin", false)),
			op("dictionary_word", id(s.series, "Lampmark"), s.at(1, "b"), wordIn("series_id", s.series, "Lampmark", false)))
		for role, want := range map[string]string{"member": "KLV", "owner": "KL", "guest": "K"} {
			for word, list := range map[string]string{"Voss": me, "Korrin": s.project, "Lampmark": s.series} {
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
		mara, lower := id(s.project, "Mara"), id(s.project, "mara")
		s.all("member", op("dictionary_word", mara, s.at(3, "b"), wordIn("project_id", s.project, "Mara", false)))
		s.all("guest", op("dictionary_word", mara, s.at(4, "g"), wordIn("project_id", s.project, "Mara", true)), op("dictionary_word", lower, s.at(4, "g"), wordIn("project_id", s.project, "mara", false)))
		rec, _, err := s.write("owner", syncer.Write{Entity: "dictionary_word", Mode: syncer.Create, Fields: fields(map[string]any{"project_id": s.project, "word": "Mara"})})
		must(t, err)
		if rec.ID != mara || s.count("dictionary_words", "project_id = ? AND word IN ('Mara', 'mara')", s.project) != 2 {
			t.Errorf("the word is not one row: %s", rec.ID)
		}
		// Deleted, and added again.
		s.all("member", op("dictionary_word", mara, s.at(40, "b"), map[string]any{"deleted_at": s.now}))
		s.all("guest", op("dictionary_word", mara, s.at(41, "g"), wordIn("project_id", s.project, "Mara", false)))
		if row := s.sees("guest")[mara]; row["deleted_at"] != nil || row["ignored"] != false {
			t.Errorf("added again: %v", row)
		}
		for what, o := range map[string]syncer.Op{
			"two lists":      op("dictionary_word", id(me+s.project, "x"), s.at(5, "b"), merge(wordIn("user_id", me, "x", false), map[string]any{"project_id": s.project})),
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

		// The project leaves the series and its words stay where they are.
		s.all("owner", op("project", s.project, s.at(50, "a"), map[string]any{"series_id": nil}))
		has := s.sees("owner")
		if has[id(s.project, "Korrin")]["project_id"] != s.project || has[id(s.series, "Lampmark")]["series_id"] != s.series {
			t.Error("words moved with the project")
		}
	})
}

// What was written offline for something since gone is kept.
func TestWritingLandsWhenItsPlaceIsGone(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		s := newSaga(t, d)
		me := s.users["member"]
		gone, goneSeries, template := s.world.project("Abandoned"), uuid.NewString(), uuid.NewString()
		goneSpace := syncer.SpaceID(gone, "bible")
		s.all("owner", op("series", goneSeries, s.at(1, "a"), newSeries("Never was")), op("page_template", template, s.at(1, "a"), map[string]any{"name": "Ship", "sort_key": "a0"}),
			op("project", gone, s.at(2, "a"), map[string]any{"deleted_at": s.now}), op("series", goneSeries, s.at(2, "a"), map[string]any{"deleted_at": s.now}),
			op("page_template", template, s.at(2, "a"), map[string]any{"deleted_at": s.now}), op("space", s.story, s.at(2, "a"), map[string]any{"deleted_at": s.now}))
		later := time.Now().Add((syncer.TrashDays*24 + 1) * time.Hour)
		s.svc.SetNow(func() time.Time { return later.UTC() })

		// The story bible was written in lately, so it stays.
		must(t, func() error {
			_, err := s.svc.Purge(ctx)
			return err
		}())
		if s.count("projects", "id = ?", gone)+s.count("series", "id = ?", goneSeries)+s.count("page_templates", "id = ?", template) != 0 {
			t.Fatal("the trash was not emptied")
		}
		if s.count("spaces", "id = ?", s.story) != 0 {
			t.Fatal("a bible nobody wrote in for a month was kept")
		}

		after := s.seq()
		here, there, child, jot := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
		s.all("member",
			// The bible is gone and the project is not: it is made again.
			op("page", here, s.at(5, "b"), merge(newPage(s.project, nil, "The storm"), map[string]any{"template_id": template})),
			op("page_field", syncer.PageFieldID(here, "ship"), s.at(5, "b"), fieldOn(here, "ship", "Ship", "link", s.page)),
			// The project is gone too.
			op("page", there, s.at(5, "b"), pageIn(goneSpace, nil, "A lost thought")),
			op("page", child, s.at(5, "b"), pageIn(goneSpace, there, "Below it")),
			op("page_update", uuid.NewString(), s.at(5, "b"), typed(t, child, 46, "Kept.")),
			op("jot", jot, s.at(5, "b"), jotOf(me, gone, "What if")),
		)
		has := s.sees("member")
		if has[here]["space_id"] != s.story || has[here]["template_id"] != nil || has[s.story] == nil || has[s.story]["deleted_at"] != nil {
			t.Errorf("the page of a bible that was purged: %v", has[here])
		}
		if f := has[syncer.PageFieldID(here, "ship")]; f == nil || f["value"] != "" {
			t.Errorf("a field that names a page since gone: %v", f)
		}
		space, _ := has[there]["space_id"].(string)
		project, _ := has[space]["project_id"].(string)
		if has[project]["name"] != "Recovered pages" || has[child]["space_id"] != space || has[child]["body"] != "Kept." {
			t.Errorf("the page of a project that is gone: %v in %v", has[there], has[space])
		}
		if has[jot]["body"] != "What if" || has[jot]["project_id"] != nil {
			t.Errorf("the jot: %v", has[jot])
		}
		// The device hears where each went.
		if told := s.pulled("member", after); !strings.Contains(told, space) || !strings.Contains(told, `"template_id":null`) {
			t.Errorf("the device is told %s", told)
		}
		// The next goes to the same place, even out of the trash.
		s.all("owner", op("project", project, s.at(6, "a"), map[string]any{"deleted_at": s.now}))
		next := uuid.NewString()
		s.all("owner", op("page", next, s.at(7, "a"), pageIn(goneSpace, nil, "Another")))
		if has = s.sees("owner"); has[next]["space_id"] != space || has[project]["deleted_at"] != nil {
			t.Errorf("the next: %v in %v", has[next], has[project])
		}
		// A move to nowhere leaves the page where it was, with the rest.
		s.all("member", op("page", child, s.at(8, "b"), map[string]any{"space_id": uuid.NewString(), "parent_id": nil, "title": "Moved"}))
		if row := s.sees("member")[child]; row["parent_id"] != there || row["space_id"] != space || row["title"] != "Moved" {
			t.Errorf("a move to nowhere: %v", row)
		}

		// A word for a list that is gone goes to the person's own, and says
		// so each time it is asked.
		word := op("dictionary_word", syncer.WordID(s.ws, goneSeries, "Lampmark"), s.at(5, "b"), wordIn("series_id", goneSeries, "Lampmark", true))
		for range 2 {
			if res := s.push("member", word)[0]; res.Status != "rejected" || res.Code != syncer.PlacedCode || res.Row != nil {
				t.Errorf("a word for a series that is gone: %+v", res)
			}
		}
		own := syncer.WordID(s.ws, me, "Lampmark")
		if row := s.sees("member")[own]; row["word"] != "Lampmark" || row["ignored"] != true || s.sees("owner")[own] != nil {
			t.Errorf("the word: %v", row)
		}
		// Deleted there, it is not brought back here.
		s.push("member", op("dictionary_word", syncer.WordID(s.ws, goneSeries, "Gone"), s.at(5, "b"), merge(wordIn("series_id", goneSeries, "Gone", false), map[string]any{"deleted_at": s.now})))
		if s.sees("member")[syncer.WordID(s.ws, me, "Gone")] != nil {
			t.Error("a deleted word came back")
		}

		// A script is told no.
		for entity, f := range map[string]map[string]any{
			"page": {"space_id": goneSpace, "title": "x"}, "jot": {"project_id": gone, "body": "x"},
			"dictionary_word": {"series_id": goneSeries, "word": "x"},
		} {
			if _, _, err := s.write("member", syncer.Write{Entity: entity, Mode: syncer.Create, Fields: fields(f)}); apperr.KindOf(err) != apperr.Invalid {
				t.Errorf("a %s through REST: %v", entity, err)
			}
		}
		// And a guest learns nothing: a hidden place and none are the same.
		hidden := s.world.project("Hidden")
		var said []string
		for _, of := range []string{hidden, uuid.NewString()} {
			page, note := uuid.NewString(), uuid.NewString()
			res := s.push("guest", op("page", page, s.at(9, "g"), pageIn(syncer.SpaceID(of, "bible"), nil, "x")), op("jot", note, s.at(9, "g"), jotOf(s.users["guest"], of, "x")),
				op("dictionary_word", syncer.WordID(s.ws, of, "x"), s.at(9, "g"), wordIn("project_id", of, "x", false)))
			said = append(said, fmt.Sprint(res[0].Status, res[0].Message, res[1].Status, s.sees("guest")[note]["project_id"], res[2].Status, res[2].Message, res[2].Code))
		}
		if said[0] != said[1] {
			t.Errorf("a guest can tell a hidden project from none:\n %s\n %s", said[0], said[1])
		}
	})
}

// A series that goes for good leaves its projects, and every device hears
// of it but a guest's, who was never told there was one. So with a jot whose
// project went, and the link a book had to the bible of one that did.
func TestDevicesHearThatASeriesWasPurged(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		at := w.atDay()
		book, used := w.project("Book"), w.project("Winter")
		w.share(book, true)
		series, jot, link := uuid.NewString(), uuid.NewString(), syncer.PairID(syncer.SpaceID(used, "bible"), book)
		story, bible := syncer.SpaceID(book, "bible"), syncer.SpaceID(series, "bible")
		w.all("owner", op("series", series, at(0), newSeries("Saga")), op("project", book, at(0), map[string]any{"series_id": series}),
			seriesBibleOf(series, at(0)), op("space", story, at(0), map[string]any{"moved_to_id": bible}),
			op("space_link", link, at(0), map[string]any{"space_id": syncer.SpaceID(used, "bible"), "project_id": book, "series_id": nil, "deleted_at": nil}),
			op("series", series, at(0), deletedNow()), op("project", used, at(0), deletedNow()))
		w.all("member", op("jot", jot, at(0), jotOf(w.users["member"], used, "What if")))
		after := w.seq()
		device := &replica{stats: &stats{}, role: "member", clock: clock{node: "phone"}, rows: map[string]*localRow{}}
		device.bootstrap(w)

		purgeOn := func(day float64) int64 {
			at(day)
			n, err := w.svc.Purge(context.Background())
			must(t, err)
			return n
		}
		if n := purgeOn(syncer.TrashDays - 1); n != 0 {
			t.Fatalf("purged %d rows early", n)
		}
		// Someone who had not heard writes in its bible: it stays until
		// that has been in the trash its time too.
		late := uuid.NewString()
		w.all("member", op("page", late, at(29), pageIn(bible, nil, "Still at it")), op("page", late, at(29.1), deletedNow()))
		purgeOn(31)
		if w.count("series", "id = ?", series) != 1 || w.count("pages", "id = ?", late) != 1 {
			t.Fatal("a series someone was writing in was purged")
		}
		purgeOn(60)
		if w.count("series", "id = ?", series) != 0 {
			t.Fatal("the series was not purged")
		}
		if told := w.pulled("member", after); !strings.Contains(told, `"series_id":null`) {
			t.Errorf("the member's device is told %s", told)
		}
		if told := w.pulled("guest", after); strings.Contains(told, "series_id") || strings.Contains(told, "moved_to_id") || strings.Contains(told, link) {
			t.Errorf("a guest, who never heard of the series, is told %s", told)
		}
		device.pull(w)
		if p, sp := device.rows[key("project", book)], device.rows[key("space", story)]; p.values["series_id"] != nil || sp.values["moved_to_id"] != nil {
			t.Errorf("the device has %v, %v", p.values, sp.values)
		}
		if j := device.rows[key("jot", jot)]; j == nil || j.values["project_id"] != nil {
			t.Errorf("the jot of a project that was purged: %v", j)
		}
		if l := device.rows[key("space_link", link)]; l == nil || l.values["deleted_at"] == nil {
			t.Errorf("the link to a bible that was purged: %v", l)
		}
		if strings.Contains(w.pulled("owner", after), jot) {
			t.Error("the owner is told of someone's jot by the purge")
		}
	})
}

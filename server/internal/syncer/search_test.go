package syncer_test

import (
	"context"
	"errors"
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

// finds are the titles of what a search over the API finds for someone, in its order.
func (w *world) finds(role string, f syncer.Finding) string {
	w.t.Helper()
	page, err := w.svc.List(context.Background(), w.users[role], w.ws, "note", syncer.Query{Find: &f})
	must(w.t, err)
	return titlesOf(page)
}

func titlesOf(page syncer.Page) string {
	var out []string
	for _, r := range page.Rows {
		out = append(out, fmt.Sprint(r.Fields["title"]))
	}
	return strings.Join(out, ", ")
}

func TestSearchOfNotes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		zone, err := time.LoadLocation("America/New_York")
		must(t, err)
		garden, shed := w.subnotebook("Garden"), w.subnotebook("Tool shed")
		w.share(garden, true)
		w.share(shed, true)
		// Eleven at night on the first of May there, which is the second in UTC.
		night := time.Date(2026, 5, 1, 23, 0, 0, 0, zone)
		ids := map[string]string{}
		note := func(role string, in any, title string, after time.Duration, more map[string]any) {
			ids[title] = uuid.NewString()
			f := newNote(in, nil, title)
			for k, v := range more {
				f[k] = v
			}
			w.all(role, op("note", ids[title], hlcAt(night.Add(after), "a"), f))
		}
		note("owner", garden, "Order", 0, map[string]any{"body": "Glass for the **cold** fr&#97;me."})
		note("owner", garden, "Cold frame, old", time.Hour, map[string]any{"tags": list{"house/roof"}})
		note("owner", shed, "Cold frame, new", 2*time.Hour, nil)
		note("member", shed, "Café", 72*time.Hour, map[string]any{"aliases": list{"Coffee"}})
		w.all("owner", op("note_field", uuid.NewString(), hlcAt(night, "a"), fieldOn(ids["Café"], nil, "Phone", "short_text", "0147")))
		w.all("owner", op("note_field", uuid.NewString(), hlcAt(night, "a"), fieldOn(ids["Café"], nil, "See", "link", ids["Order"])))

		for _, c := range []struct {
			find syncer.Finding
			want string
		}{
			{syncer.Finding{Query: "COLD fràme"}, "Cold frame, new, Cold frame, old, Order"},
			{syncer.Finding{Query: `"cold frame" -house`}, "Cold frame, new, Order"},
			{syncer.Finding{Query: "cafe"}, "Café"},
			{syncer.Finding{Query: "coffee"}, "Café"},
			{syncer.Finding{Query: "phone 0147"}, "Café"},
			{syncer.Finding{Query: ids["Order"]}, ""}, // the ID in a field is not words
			{syncer.Finding{Query: "tag:House"}, "Cold frame, old"},
			{syncer.Finding{Tag: "#house"}, "Cold frame, old"},
			{syncer.Finding{Query: "in:shed cold"}, "Cold frame, new"},
			{syncer.Finding{By: w.users["member"]}, "Café"},
			{syncer.Finding{Query: "by:me", By: w.users["member"]}, ""},
			{syncer.Finding{Query: "before:2026-05-02"}, "Order"},
			{syncer.Finding{Query: "after:2026-05-02 before:2026-05-03"}, "Cold frame, new, Cold frame, old"},
			{syncer.Finding{ChangedFrom: "2026-05-02", ChangedTo: "2026-05-02"}, "Cold frame, new, Cold frame, old"},
			{syncer.Finding{MadeFrom: "2026-05-03"}, "Café"},
			{syncer.Finding{MadeTo: "2026-05-01"}, "Order"},
			{syncer.Finding{Query: "nothing like it"}, ""},
			{syncer.Finding{Query: `tag: "`}, "Café, Cold frame, new, Cold frame, old, Order"},
		} {
			c.find.Zone = zone
			if got := w.finds("owner", c.find); got != c.want {
				t.Errorf("%+v finds %q, want %q", c.find, got, c.want)
			}
		}

		// Beside the filters on fields, and page by page.
		ctx := context.Background()
		q := syncer.Query{Find: &syncer.Finding{Query: "cold", Zone: zone}, Limit: 2}
		page, err := w.svc.List(ctx, w.users["owner"], w.ws, "note", q)
		must(t, err)
		if got := titlesOf(page); got != "Cold frame, new, Cold frame, old" || page.Next != ids["Cold frame, old"] {
			t.Errorf("the first page is %q and next is %q", got, page.Next)
		}
		q.After = page.Next
		page, err = w.svc.List(ctx, w.users["owner"], w.ws, "note", q)
		must(t, err)
		if got := titlesOf(page); got != "Order" || page.Next != "" {
			t.Errorf("the second page is %q and next is %q", got, page.Next)
		}
		q = syncer.Query{Find: &syncer.Finding{Query: "cold"}, Filters: map[string]string{"subnotebook_id": garden}}
		page, err = w.svc.List(ctx, w.users["owner"], w.ws, "note", q)
		must(t, err)
		if got := titlesOf(page); got != "Cold frame, old, Order" {
			t.Errorf("in one subnotebook it finds %q", got)
		}
		for name, bad := range map[string]syncer.Query{
			"after":      {After: ids["Café"], Find: &syncer.Finding{Query: "cold"}},
			"made_to":    {Find: &syncer.Finding{MadeTo: "2026-02-30"}},
			"changed_to": {Find: &syncer.Finding{ChangedTo: "today"}},
			"q":          {Find: &syncer.Finding{Query: strings.Repeat("é", 501)}},
		} {
			_, err := w.svc.List(ctx, w.users["owner"], w.ws, "note", bad)
			var e *apperr.Error
			if !errors.As(err, &e) || e.Kind != apperr.Invalid || e.Field != name {
				t.Errorf("a wrong %s: %v", name, err)
			}
		}

		// The trash is left out, also with its subnotebook, unless it is asked for.
		w.all("owner", op("note", ids["Order"], hlcAt(night.Add(100*time.Hour), "a"), map[string]any{"deleted_at": night}),
			op("subnotebook", shed, hlcAt(time.Now(), "a"), map[string]any{"deleted_at": night}))
		if got := w.finds("owner", syncer.Finding{Query: "cold"}); got != "Cold frame, old" {
			t.Errorf("beside the trash it finds %q", got)
		}
		page, err = w.svc.List(ctx, w.users["owner"], w.ws, "note", syncer.Query{IncludeDeleted: true, Find: &syncer.Finding{Query: "cold"}})
		must(t, err)
		if len(page.Rows) != 3 {
			t.Errorf("with the trash it finds %q", titlesOf(page))
		}
	})
}

// What someone may not see is not found, whichever way it is asked for, and whoever has
// worked only there is not known by name.
func TestSearchFindsOnlyWhatIsSeen(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		open, closed := w.subnotebook("Open"), w.subnotebook("Closed house")
		w.share(open, true)
		w.gives("guest", open, "reader")
		now := time.Now()
		add := func(role string, in any, title string) string {
			id := uuid.NewString()
			f := newNote(in, nil, title)
			f["body"], f["tags"] = "The wren.", list{"bird"}
			w.all(role, op("note", id, hlcAt(now, "a"), f))
			return id
		}
		shared := add("owner", open, "Shared")
		add("owner", closed, "Hidden")
		add("owner", nil, "Unfiled of the owner")
		add("member", nil, "Unfiled of the member")
		all := []syncer.Finding{{Query: "wren"}, {Query: "tag:bird"}, {Tag: "bird"}, {Query: "-nothing"}, {MadeFrom: "2020-01-01"}, {By: w.users["owner"]}, {Query: "by:owner"}}
		names := func(role string) []string {
			var out []string
			for _, f := range all {
				if got := w.finds(role, f); !slices.Contains(out, got) {
					out = append(out, got)
				}
			}
			return out
		}
		if got := names("guest"); !slices.Equal(got, []string{"Shared"}) && !slices.Equal(got, []string{"Shared", ""}) {
			t.Errorf("a guest finds %q", got)
		}
		for _, q := range []string{"in:closed", "in:unfiled", "hidden", "-shared", "by:me"} {
			if got := w.finds("guest", syncer.Finding{Query: q}); got != "" {
				t.Errorf("%q finds a guest %q", q, got)
			}
		}
		if got := w.finds("member", syncer.Finding{Query: "in:unfiled"}); got != "Unfiled of the member" {
			t.Errorf("a member finds %q in Unfiled", got)
		}
		// Moved out of sight, it is not found at once.
		w.all("owner", op("note", shared, hlcAt(now.Add(time.Second), "a"), map[string]any{"subnotebook_id": closed}))
		for _, f := range all {
			if got := w.finds("guest", f); got != "" {
				t.Errorf("%+v still finds a guest %q", f, got)
			}
		}
	})
}

// A saved search is its maker's alone, whoever else is in the notebook, and keeps the
// words as they were typed and what was picked.
func TestSavedSearches(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		house := w.subnotebook("House")
		after := w.seq()
		ids := map[string]string{}
		filters := []any{map[string]any{"kind": "in", "id": house}, map[string]any{"kind": "tag", "tag": "roof/flat"},
			map[string]any{"kind": "date", "on": "made", "from": "2026-01-31", "to": nil}, map[string]any{"kind": "by", "id": w.users["owner"]}}
		saved := func(role string) map[string]any {
			return map[string]any{"user_id": w.users[role], "name": "Of the " + role, "query": `glass "cold frame" later:on`, "filters": filters, "sort_key": "a0", "deleted_at": nil}
		}
		for _, role := range []string{"owner", "member", "guest"} {
			ids[role] = uuid.NewString()
			w.all(role, op("saved_search", ids[role], later(1), saved(role)))
		}
		for role := range ids {
			told := w.pulled(role, after)
			for of, id := range ids {
				_, err := w.svc.Get(ctx, w.users[role], w.ws, "saved_search", id)
				page, lerr := w.svc.List(ctx, w.users[role], w.ws, "saved_search", syncer.Query{})
				must(t, lerr)
				if mine := role == of; (w.sees(role)[id] != nil) != mine || strings.Contains(told, "Of the "+of) != mine || (err == nil) != mine || len(page.Rows) != 1 {
					t.Errorf("the %s and the search of the %s: read %v, listed %d, told %s", role, of, err, len(page.Rows), told)
				}
			}
			row := w.sees(role)[ids[role]]
			if row["query"] != `glass "cold frame" later:on` || !strings.Contains(string(mustJSON(t, row["filters"])), house) {
				t.Errorf("the %s has %v", role, row)
			}
		}
		// Nobody changes another's, or makes one for them, and is told no more than of one
		// that is not there.
		none := w.push("owner", op("saved_search", uuid.NewString(), later(2), map[string]any{"name": "Mine now"}))[0]
		theirs := w.push("owner", op("saved_search", ids["member"], later(2), map[string]any{"name": "Mine now"}))[0]
		if theirs.Status != "rejected" || theirs.Code != none.Code || theirs.Message != none.Message {
			t.Errorf("changing another's is answered %+v, and one that is not there %+v", theirs, none)
		}
		if res := w.push("owner", op("saved_search", uuid.NewString(), later(2), saved("member")))[0]; res.Status != "rejected" {
			t.Errorf("one made for another: %+v", res)
		}
		w.all("guest", op("saved_search", ids["guest"], later(3), map[string]any{"name": "Frames", "deleted_at": time.Now()}))
		for what, wrong := range map[string]any{
			"no list": map[string]any{}, "an unknown kind": list{map[string]any{"kind": "color"}}, "no ID": list{map[string]any{"kind": "in"}},
			"two of a kind": list{map[string]any{"kind": "in", "id": nil}, map[string]any{"kind": "in", "id": house}}, "no tag": list{map[string]any{"kind": "tag", "tag": "a b"}},
			"no day": list{map[string]any{"kind": "date", "on": "made", "from": "soon"}}, "no such time": list{map[string]any{"kind": "date", "on": "made", "when": "year"}},
			"neither": list{map[string]any{"kind": "date"}}, "nobody": list{map[string]any{"kind": "by", "id": nil}},
		} {
			if res := w.push("owner", op("saved_search", ids["owner"], later(4), map[string]any{"filters": wrong}))[0]; res.Status != "rejected" {
				t.Errorf("filters with %s: %+v", what, res)
			}
		}
	})
}

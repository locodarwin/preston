package syncer_test

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/syncer"
)

// bibles is what the devices of a convergence run do with bibles, notes,
// jots and words, beside the rest: pages made, moved between spaces and
// into one another, story bibles handed to the series and projects taken out
// of it, fields filled in, and private rows of each person's own.
type bibles struct {
	w        *world
	rng      *rand.Rand
	projects []string
	series   string
	pages    []string
	jots     []string
	template string
	did      map[string]int
	madeBy   func(id string, dev *replica)
}

var fuzzWords = []string{"Thaw", "thaw", "Korrin"}

// spaces are the spaces the run has: each project's two and the series'.
func (b *bibles) spaces() []string {
	var out []string
	for _, of := range append(slices.Clone(b.projects), b.series) {
		out = append(out, syncer.SpaceID(of, "bible"), syncer.SpaceID(of, "notes"))
	}
	return out
}

func pick(rng *rand.Rand, from []string) string { return from[rng.IntN(len(from))] }

// held is one of some rows that a device has, not in the trash, or "".
func (b *bibles) held(dev *replica, entity string, from []string) string {
	var have []string
	for _, id := range from {
		if row := dev.rows[key(entity, id)]; row != nil && row.values["deleted_at"] == nil {
			have = append(have, id)
		}
	}
	if len(have) == 0 {
		return ""
	}
	return pick(b.rng, have)
}

// withWords gives a move a new title as well, now and then: when the move
// can't be made, the title is kept.
func (b *bibles) withWords(move map[string]any) map[string]any {
	if b.rng.IntN(3) == 0 {
		move["title"] = fmt.Sprintf("Moved %d", b.rng.IntN(1000))
	}
	return move
}

func (b *bibles) act(dev *replica, ms int64) {
	rng := b.rng
	edit := func(what, entity, id string, fields map[string]any) {
		b.did[what]++
		dev.edit(ms, entity, id, fields)
	}
	var trashed any
	if rng.IntN(4) == 0 {
		trashed = time.UnixMilli(ms).UTC().Format(time.RFC3339Nano)
	}
	page, space := b.held(dev, "page", b.pages), b.held(dev, "space", b.spaces())
	switch roll := rng.IntN(100); {
	case roll < 12:
		// Whoever first writes in a space makes it, on several devices at
		// once as they race to.
		of := pick(rng, append(slices.Clone(b.projects), b.series))
		kind := pick(rng, []string{"bible", "notes"})
		id := syncer.SpaceID(of, kind)
		if dev.rows[key("space", id)] != nil || of == b.series && dev.role == "guest" {
			return
		}
		fields := newSpace(kind, of, nil)
		if of == b.series {
			fields = newSpace(kind, nil, of)
		}
		edit("space", "space", id, fields)
		b.madeBy(id, dev)
	case roll < 26:
		if space == "" || len(b.pages) > 14 {
			return
		}
		id := uuid.NewString()
		var parent any
		if page != "" && rng.IntN(2) == 0 {
			// The space it names may be another's, which the parent settles.
			parent = page
		}
		edit("page", "page", id, pageIn(space, parent, fmt.Sprintf("Page %d", len(b.pages))))
		b.pages = append(b.pages, id)
	case roll < 50:
		if page == "" {
			return
		}
		to := b.held(dev, "page", b.pages)
		switch {
		case rng.IntN(2) == 0 && to != page:
			edit("move", "page", page, b.withWords(map[string]any{"parent_id": to, "space_id": dev.rows[key("page", to)].values["space_id"]}))
		case space != "" && rng.IntN(4) > 0:
			edit("move", "page", page, b.withWords(map[string]any{"parent_id": nil, "space_id": space}))
		case space != "":
			// A page under another goes nowhere on its own.
			edit("move", "page", page, b.withWords(map[string]any{"space_id": space}))
		}
	case roll < 58:
		if page != "" {
			edit("rename", "page", page, map[string]any{"title": fmt.Sprintf("Renamed %d", rng.IntN(100)), "aliases": []any{fmt.Sprintf("Alias %d", rng.IntN(100))}, "recognized": rng.IntN(2) == 0})
		}
	case roll < 61:
		if len(b.pages) > 0 && dev.rows[key("page", b.pages[0])] != nil {
			edit("trash", "page", b.pages[0], map[string]any{"deleted_at": trashed})
		}
	case roll < 72:
		if page == "" {
			return
		}
		field := pick(rng, []string{"home", "born"})
		id := syncer.PageFieldID(page, field)
		if dev.rows[key("page_field", id)] != nil {
			edit("field", "page_field", id, map[string]any{"value": fmt.Sprintf("Said %d", rng.IntN(100)), "deleted_at": trashed})
			return
		}
		edit("field", "page_field", id, map[string]any{"page_id": page, "field_id": field, "name": field, "kind": "short_text",
			"value": fmt.Sprintf("First %d", rng.IntN(100)), "sort_key": "a0", "deleted_at": nil})
		b.madeBy(id, dev)
	case roll < 79:
		me := b.w.users[dev.role]
		if jot := b.held(dev, "jot", b.jots); jot != "" && rng.IntN(2) == 0 {
			edit("jot", "jot", jot, map[string]any{"body": fmt.Sprintf("Jot %d", rng.IntN(100)), "deleted_at": trashed})
			return
		}
		id := uuid.NewString()
		edit("jot", "jot", id, map[string]any{"project_id": nil, "created_by": me, "body": "Look up tides", "sort_key": "a0", "deleted_at": nil})
		b.jots = append(b.jots, id)
	case roll < 89:
		list := map[string]any{"user_id": nil, "project_id": nil, "series_id": nil}
		field := pick(rng, []string{"user_id", "project_id", "series_id"})
		owner := map[string]string{"user_id": b.w.users[dev.role], "project_id": pick(rng, b.projects), "series_id": b.series}[field]
		list[field] = owner
		word := pick(rng, fuzzWords)
		id := syncer.WordID(b.w.ws, owner, word)
		if dev.rows[key("dictionary_word", id)] != nil {
			edit("word", "dictionary_word", id, map[string]any{"ignored": rng.IntN(2) == 0, "deleted_at": trashed})
			return
		}
		edit("word", "dictionary_word", id, merge(list, map[string]any{"word": word, "ignored": false, "deleted_at": nil}))
		b.madeBy(id, dev)
	case roll < 94:
		// A story bible becomes the series', or a project leaves or joins.
		project := pick(rng, b.projects)
		from, to := syncer.SpaceID(project, "bible"), syncer.SpaceID(b.series, "bible")
		if dev.rows[key("space", from)] == nil || dev.rows[key("project", project)] == nil {
			return
		}
		if rng.IntN(3) == 0 {
			var series any
			if rng.IntN(2) == 0 {
				series = b.series
			}
			edit("series", "project", project, map[string]any{"series_id": series})
			return
		}
		edit("handed on", "space", from, map[string]any{"moved_to_id": to})
	case roll < 97:
		if dev.rows[key("page_template", b.template)] != nil {
			edit("template", "page_template", b.template, map[string]any{"name": fmt.Sprintf("Ship %d", rng.IntN(100)),
				"fields": []any{map[string]any{"id": "home", "name": fmt.Sprintf("Port %d", rng.IntN(100)), "kind": "link"}}})
		}
	default:
		user, bible := b.projects[1], syncer.SpaceID(b.projects[0], "bible")
		id := syncer.PairID(bible, user)
		if dev.role == "guest" || dev.rows[key("space", bible)] == nil {
			return
		}
		edit("link", "space_link", id, map[string]any{"space_id": bible, "project_id": user, "series_id": nil, "deleted_at": trashed})
	}
}

// movedByServer are the fields the server may set after the newest write a
// device made: where a page is, and what follows from it, and what a new row
// is under when there was no room where it was made.
func movedByServer(entity, name string) bool {
	return name == "parent_id" || entity == "page" && name == "space_id" || entity == "space" && (name == "moved_to_id" || name == "name") || entity == "space_link" && name == "deleted_at"
}

// check fails the run where the server's pages break their shape, or the run
// did too little to show anything.
func (b *bibles) check() {
	t := b.w.t
	t.Helper()
	d := b.w.st.DB()
	count := func(query string, args ...any) int {
		var n int
		must(t, d.QueryRowContext(context.Background(), rebind(d, query), args...).Scan(&n))
		return n
	}
	if n := count("SELECT COUNT(*) FROM pages c JOIN pages p ON p.id = c.parent_id WHERE c.library_id = ? AND c.space_id <> p.space_id", b.w.ws); n != 0 {
		t.Fatalf("%d pages are in another space than their parent", n)
	}
	if n := count(`SELECT COUNT(*) FROM pages p JOIN spaces s ON s.id = p.space_id JOIN spaces t ON t.id = s.moved_to_id
		WHERE p.library_id = ? AND t.deleted_at IS NULL`, b.w.ws); n != 0 {
		t.Fatalf("%d pages were left in a space whose pages moved", n)
	}
	if n := count(`SELECT COUNT(*) FROM spaces s JOIN projects p ON p.id = s.project_id JOIN spaces t ON t.id = s.moved_to_id
		WHERE s.library_id = ? AND (p.series_id IS NULL OR p.series_id <> t.series_id)`, b.w.ws); n != 0 {
		t.Fatalf("%d projects out of the series still hand their pages to it", n)
	}
	reached := count(`WITH RECURSIVE down(id) AS (SELECT id FROM pages WHERE library_id = ? AND parent_id IS NULL
		UNION SELECT c.id FROM pages c JOIN down ON c.parent_id = down.id) SELECT COUNT(*) FROM down`, b.w.ws)
	if all := count("SELECT COUNT(*) FROM pages WHERE library_id = ?", b.w.ws); all != reached || all < 5 {
		t.Fatalf("%d of %d pages are under the top of a space", reached, all)
	}
	for _, what := range []string{"space", "page", "move", "field", "jot", "word", "handed on", "series", "template", "link"} {
		if b.did[what] == 0 {
			t.Fatalf("the run never did %q: %v", what, b.did)
		}
	}
	if n := count("SELECT COUNT(*) FROM spaces WHERE library_id = ?", b.w.ws); n < 3 {
		t.Fatalf("%d spaces", n)
	}
}

// private fails the run where someone was sent a row of someone else's own,
// or a guest one of the members'.
func (b *bibles) private(role string, rows map[string]*localRow) {
	b.w.t.Helper()
	for k, row := range rows {
		for _, field := range []string{"created_by", "user_id"} {
			who, _ := row.values[field].(string)
			if (row.entity == "jot" || row.entity == "dictionary_word") && who != "" && who != b.w.users[role] {
				raw, _ := json.Marshal(row.values)
				b.w.t.Fatalf("the %s has %s of someone else's: %s", role, k, raw)
			}
		}
		if role == "guest" && slices.Contains([]string{"series", "space_link", "page_template"}, row.entity) {
			b.w.t.Fatalf("the guest has %s", k)
		}
	}
}

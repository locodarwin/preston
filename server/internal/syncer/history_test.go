package syncer_test

import (
	"context"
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

// However often a page is written whole in a day it keeps 500 versions, the
// newest of them, and of those no more than maxHistory bytes; the newest
// stays even when it alone is larger.
func TestAPagesHistoryIsBounded(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		project := w.project("House")
		start := time.Now().UTC().Truncate(24 * time.Hour).Add(-12 * time.Hour)
		now := start
		w.svc.SetNow(func() time.Time { return now })
		main := topPage(project)
		w.push("owner", op("page", main, hlcAt(now, "a"), newPage(project, nil, "")))
		write := func(i int, body string) {
			t.Helper()
			now = start.Add(time.Duration(i) * time.Second)
			wantStatus(t, w.push("owner", op("page", main, hlcAt(now, "a"), map[string]any{"body": body}))[0], "applied")
		}
		history := func() []syncer.DocVersion {
			t.Helper()
			v, err := w.svc.PageVersions(context.Background(), w.users["owner"], w.ws, main)
			must(t, err)
			return v
		}
		for i := range 520 {
			write(i, fmt.Sprintf("Version %d", i))
		}
		var kept int
		must(t, d.QueryRowContext(context.Background(), rebind(d, "SELECT COUNT(*) FROM doc_versions WHERE page_id = ?"), main).Scan(&kept))
		if v := history(); kept != 500 || v[0].Body != "Version 519" || v[499].Body != "Version 20" {
			t.Fatalf("kept %d, newest %q, oldest %q", kept, v[0].Body, v[len(v)-1].Body)
		}

		syncer.SetMaxHistory(t, 10_000)
		big := strings.Repeat("x", 3_000)
		for i := range 5 {
			write(600+i, fmt.Sprintf("%s %d", big, i))
		}
		v := history()
		if len(v) != 3 || !strings.HasSuffix(v[0].Body, " 4") || !strings.HasSuffix(v[2].Body, " 2") {
			t.Fatalf("with 10 KB of history kept %d versions, newest ending %q", len(v), v[0].Body[len(v[0].Body)-2:])
		}
		write(700, strings.Repeat("y", 20_000))
		if v := history(); len(v) != 1 || len(v[0].Body) != 20_000 {
			t.Fatalf("a version larger than the whole cap: kept %d", len(v))
		}
	})
}

// A text's history is one version for each editing session: a person's
// edits with short gaps, until someone else's. A section's and a page's go
// the same way.
func TestATextsHistoryIsOneVersionPerSession(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, kind := range []string{"page", "section"} {
			t.Run(kind, func(t *testing.T) {
				ctx := context.Background()
				w := newWorld(t, d)
				project := w.project("House")
				now := time.Now().UTC().Truncate(time.Millisecond)
				w.svc.SetNow(func() time.Time { return now })
				start := now
				id, fields, row, versionsOf := topPage(project), newPage(project, nil, ""), pageRow, w.svc.PageVersions
				if kind == "section" {
					id, fields, row, versionsOf = uuid.NewString(), newSection(project, ""), sectionRow, w.svc.SectionVersions
				}
				wantStatus(t, w.push("owner", op(kind, id, hlcAt(now, "a"), fields))[0], "applied")
				var updates [][]byte
				for i, s := range []struct {
					role string
					at   time.Duration
					md   string
				}{
					{"owner", 0, "One"}, {"owner", time.Minute, "One two"},
					{"member", 2 * time.Minute, "One two three"},
					{"owner", 10 * time.Minute, "Four"},
				} {
					now = start.Add(s.at)
					u := edit(t, uint64(50+i), s.md, updates...)
					updates = append(updates, u)
					wantStatus(t, w.push(s.role, op(kind+"_update", uuid.NewString(), hlcAt(now, s.role), row(id, u)))[0], "applied")
				}
				// A body written whole, as a restore writes it, is a version of
				// its own even within the owner's session.
				now = start.Add(11 * time.Minute)
				wantStatus(t, w.push("owner", op(kind, id, hlcAt(now, "a"), map[string]any{"body": "One two"}))[0], "applied")

				versions, err := versionsOf(ctx, w.users["owner"], w.ws, id)
				must(t, err)
				var got []string
				for _, v := range versions {
					got = append(got, v.ActorName+": "+v.Body)
				}
				want := []string{"owner: One two", "owner: Four", "member: One two three", "owner: One two"}
				if !slices.Equal(got, want) {
					t.Fatalf("history = %q, want %q", got, want)
				}
				// Someone who cannot see it, or a library it is not in, gets
				// the answer of one that does not exist.
				other := newWorld(t, d)
				for what, ask := range map[string][3]string{
					"one that does not exist": {w.users["owner"], w.ws, uuid.NewString()},
					"a guest without it":      {w.users["guest"], w.ws, id},
					"another library":         {other.users["owner"], other.ws, id},
				} {
					if _, err := versionsOf(ctx, ask[0], ask[1], ask[2]); apperr.KindOf(err) != apperr.NotFound {
						t.Errorf("the history of %s: %v", what, err)
					}
				}
				w.share(project, true)
				if v, err := versionsOf(ctx, w.users["guest"], w.ws, id); err != nil || len(v) != len(want) {
					t.Errorf("a guest with the project gets %d versions, %v", len(v), err)
				}
			})
		}
	})
}

// A section and a page are kept apart in the history whatever their IDs,
// which are one space only by the odds: the versions of one never answer
// for the other.
func TestASectionsAndAPagesHistoryNeverMix(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		project := w.project("House")
		main, id := topPage(project), uuid.NewString()
		for _, res := range w.push("owner",
			op("page", main, later(0), newPage(project, nil, "")),
			op("page", id, later(1), newPage(project, main, "Notes")),
			op("section", id, later(1), newSection(project, "Scene")),
			op("page", id, later(2), map[string]any{"body": "On the page"}),
			op("section", id, later(2), map[string]any{"body": "In the section"}),
		) {
			wantStatus(t, res, "applied")
		}
		pages, err := w.svc.PageVersions(ctx, w.users["owner"], w.ws, id)
		must(t, err)
		sections, err := w.svc.SectionVersions(ctx, w.users["owner"], w.ws, id)
		must(t, err)
		if len(pages) != 1 || pages[0].Body != "On the page" || len(sections) != 1 || sections[0].Body != "In the section" {
			t.Fatalf("the page's history %+v, the section's %+v", pages, sections)
		}
	})
}

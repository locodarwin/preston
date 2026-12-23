package syncer_test

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// kept is a world whose days pass, to see what the trash still holds.
type kept struct {
	*world
	at func(day float64) string
}

// purgeOn empties the trash on a day, and wants each of some rows to be
// there still, and listed in the trash where it was put there, or gone.
func (k *kept) purgeOn(day float64, there bool, rows ...[2]string) {
	k.t.Helper()
	ctx := context.Background()
	k.at(day)
	_, err := k.svc.Purge(ctx)
	must(k.t, err)
	trash, err := k.svc.Trash(ctx, k.users["owner"], k.ws)
	must(k.t, err)
	for _, r := range rows {
		table := map[string]string{"series": "series"}[r[0]]
		if table == "" {
			table = r[0] + "s"
		}
		if got := k.count(table, "id = ?", r[1]) == 1; got != there {
			k.t.Fatalf("day %v: the %s is there: %v, want %v", day, r[0], got, there)
		}
		deleted := k.count(table, "id = ? AND deleted_at IS NOT NULL", r[1]) == 1
		if listed := slices.ContainsFunc(trash, func(row syncer.Row) bool { return row.ID == r[1] }); listed != deleted {
			k.t.Fatalf("day %v: the %s is listed in the trash: %v, want %v", day, r[0], listed, deleted)
		}
	}
}

func linkTo(space string, project, series any) map[string]any {
	return map[string]any{"space_id": space, "project_id": project, "series_id": series, "deleted_at": nil}
}

// A series is a shelf: one in the trash keeps its bible while a book of it
// is live, and it goes with the last of them.
func TestASeriesBibleOutlivesTheShelf(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, what := range []string{"series", "space"} {
			t.Run(what, func(t *testing.T) {
				w := newWorld(t, d)
				k := &kept{w, w.atDay()}
				series, page, field := uuid.NewString(), uuid.NewString(), ""
				book, other := w.project("Book"), w.project("Other")
				bible := syncer.SpaceID(series, "bible")
				field = syncer.PageFieldID(page, "born")
				w.all("owner", op("series", series, k.at(0), newSeries("Saga")), seriesBibleOf(series, k.at(0)),
					op("page", page, k.at(0), pageIn(bible, nil, "Korrin")), op("page_field", field, k.at(0), fieldOn(page, "born", "Born", "short_text", "1961")),
					op("project", book, k.at(0), map[string]any{"series_id": series}), op("project", other, k.at(0), map[string]any{"series_id": series}))
				put := [2]string{what, map[string]string{"series": series, "space": bible}[what]}
				w.all("owner", op(put[0], put[1], k.at(1), deletedNow()), op("project", other, k.at(1), deletedNow()))
				all := [][2]string{{"series", series}, {"space", bible}, {"page", page}, {"page_field", field}}
				k.purgeOn(400, true, append(all, [2]string{"project", book})...)
				if got := w.rowFields("project", book)["series_id"]; got != series {
					t.Fatalf("the book is in series %v", got)
				}
				// The book goes to the trash as well: the bible stays as long.
				w.all("owner", op("project", book, k.at(400), deletedNow()))
				k.purgeOn(429, true, all...)
				k.purgeOn(431, false, all[1:]...)
				if what == "series" {
					k.purgeOn(431, false, all[0])
				}
			})
		}
	})
}

// A bible that others use stays while they do, whoever's it is. Two that
// are in the trash and only used by each other go.
func TestABibleOthersUseStays(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, c := range []struct {
			name string
			// uses are the project and the series linked to the bible, and
			// quit is the op that ends the use.
			of     string
			series bool
			quit   string
		}{
			{"a series' by a book", "series", false, "space_link"},
			{"a series' by a series", "series", true, "series"},
			{"a book's by a book", "project", false, "project"},
			{"a book's by a series", "project", true, "space_link"},
		} {
			t.Run(c.name, func(t *testing.T) {
				w := newWorld(t, d)
				k := &kept{w, w.atDay()}
				owner, page, user := w.project("Owner"), uuid.NewString(), w.project("User")
				if c.of == "series" {
					owner = uuid.NewString()
					w.all("owner", op("series", owner, k.at(0), newSeries("Saga")), seriesBibleOf(owner, k.at(0)))
				}
				var project, series any = user, nil
				if c.series {
					user = uuid.NewString()
					project, series = nil, user
					w.all("owner", op("series", user, k.at(0), newSeries("Users")))
				}
				bible := syncer.SpaceID(owner, "bible")
				link := syncer.PairID(bible, user)
				w.all("owner", op("page", page, k.at(0), pageIn(bible, nil, "Korrin")), op("space_link", link, k.at(0), linkTo(bible, project, series)),
					op(c.of, owner, k.at(0), deletedNow()))
				all := [][2]string{{c.of, owner}, {"space", bible}, {"page", page}}
				k.purgeOn(400, true, append(all, [2]string{"space_link", link})...)
				quit := map[string]string{"space_link": link}[c.quit]
				if quit == "" {
					quit = user
				}
				w.all("owner", op(c.quit, quit, k.at(400), deletedNow()))
				k.purgeOn(429, true, all...)
				k.purgeOn(431, false, all...)
			})
		}

		t.Run("a series in the trash whose book is live uses what it is linked to", func(t *testing.T) {
			w := newWorld(t, d)
			k := &kept{w, w.atDay()}
			owner, book, series, page := w.project("Owner"), w.project("Book"), uuid.NewString(), uuid.NewString()
			bible := syncer.SpaceID(owner, "bible")
			w.all("owner", op("series", series, k.at(0), newSeries("Saga")), op("project", book, k.at(0), map[string]any{"series_id": series}),
				op("page", page, k.at(0), pageIn(bible, nil, "Korrin")), op("space_link", syncer.PairID(bible, series), k.at(0), linkTo(bible, nil, series)),
				op("project", owner, k.at(0), deletedNow()))
			w.all("owner", seriesBibleOf(series, k.at(0)), op("page", uuid.NewString(), k.at(0), pageIn(syncer.SpaceID(series, "bible"), nil, "Its own")), op("series", series, k.at(0), deletedNow()))
			k.purgeOn(400, true, [2]string{"project", owner}, [2]string{"page", page})
		})

		t.Run("each other's", func(t *testing.T) {
			w := newWorld(t, d)
			k := &kept{w, w.atDay()}
			a, b := w.project("One"), w.project("Two")
			for _, two := range [][2]string{{a, b}, {b, a}} {
				bible := syncer.SpaceID(two[0], "bible")
				w.all("owner", op("page", uuid.NewString(), k.at(0), pageIn(bible, nil, "Korrin")), op("space_link", syncer.PairID(bible, two[1]), k.at(0), linkTo(bible, two[1], nil)))
			}
			w.all("owner", op("project", a, k.at(0), deletedNow()), op("project", b, k.at(3), deletedNow()))
			k.purgeOn(32, true, [2]string{"project", a}, [2]string{"project", b})
			k.purgeOn(34, false, [2]string{"project", a}, [2]string{"project", b})
		})
	})
}

// What someone wrote in a field keeps what it is on from the purge as what
// they type in the page does.
func TestAFieldWrittenKeepsItsPage(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		k := &kept{w, w.atDay()}
		book, gone, above, page, beside := w.project("Book"), w.project("Gone"), uuid.NewString(), uuid.NewString(), uuid.NewString()
		in := syncer.SpaceID(gone, "bible")
		w.all("owner", op("page", above, k.at(0), newPage(book, nil, "People")), op("page", page, k.at(0), newPage(book, above, "Korrin")),
			op("page", beside, k.at(0), pageIn(in, nil, "Her brother")))
		w.all("owner", op("page", page, k.at(0), deletedNow()), op("page", above, k.at(0), deletedNow()), op("project", gone, k.at(0), deletedNow()))
		for _, id := range []string{page, beside} {
			w.all("member", op("page_field", syncer.PageFieldID(id, "born"), k.at(20), fieldOn(id, "born", "Born", "short_text", "1961")))
		}
		all := [][2]string{{"page", page}, {"page", above}, {"project", gone}, {"page", beside}}
		k.purgeOn(49, true, all...)
		k.purgeOn(51, false, all...)
	})
}

// A book that leaves its series leaves the pages it gave the series' bible
// there, and is given a link to it, so that its writer still has them.
func TestLeavingASeriesLeavesALinkToItsBible(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newSaga(t, d)
		link := syncer.PairID(s.bible, s.project)
		notes, shared := syncer.SpaceID(s.project, "notes"), syncer.SpaceID(s.series, "notes")
		leave := func(at int) {
			t.Helper()
			s.all("member", op("project", s.project, s.at(at, "b"), map[string]any{"series_id": nil}))
		}
		joinAndGive := func(at int) {
			t.Helper()
			s.all("owner", op("project", s.project, s.at(at, "a"), map[string]any{"series_id": s.series}), op("space", s.story, s.at(at+1, "a"), map[string]any{"moved_to_id": s.bible}))
		}
		s.all("owner", seriesBibleOf(s.series, s.at(1, "a")),
			op("space", notes, s.at(1, "a"), newSpace("notes", s.project, nil)), op("space", shared, s.at(1, "a"), newSpace("notes", nil, s.series)),
			op("space", notes, s.at(2, "a"), map[string]any{"moved_to_id": shared}))
		joinAndGive(2)
		if _, ok := s.sees("member")[link]; ok {
			t.Fatal("a book in the series has a link to its bible")
		}
		member, guest := s.seq(), s.seq()
		leave(5)
		got := s.rowFields("space_link", link)
		if got["space_id"] != s.bible || got["project_id"] != s.project || got["deleted_at"] != nil {
			t.Fatalf("the book has the link %v", got)
		}
		if s.rowFields("page", s.page)["space_id"] != s.bible || s.rowFields("space", s.story)["moved_to_id"] != nil {
			t.Error("the pages did not stay with the series, or the book's own bible takes none")
		}
		if n := s.count("space_links", "project_id = ?", s.project); n != 1 {
			t.Errorf("%d links, want one: notes are not linked to", n)
		}
		if told := s.pulled("member", member); !strings.Contains(told, link) {
			t.Errorf("a member's device is told %s", told)
		}
		if told := s.pulled("guest", guest); strings.Contains(told, link) || strings.Contains(told, s.bible) {
			t.Errorf("a guest's device is told %s", told)
		}
		// Taken off by its writer, it is off; giving the series pages again
		// and leaving again brings it back.
		s.all("member", op("space_link", link, s.at(7, "b"), map[string]any{"deleted_at": s.now}))
		joinAndGive(9)
		if s.rowFields("space_link", link)["deleted_at"] == nil {
			t.Error("joining the series brought the link back")
		}
		leave(12)
		if s.rowFields("space_link", link)["deleted_at"] != nil {
			t.Error("leaving again did not bring the link back")
		}
		// A book that gave it nothing is given nothing.
		plain := s.world.project("Plain")
		s.all("owner", op("project", plain, s.at(13, "a"), map[string]any{"series_id": s.series}))
		s.all("owner", op("project", plain, s.at(14, "a"), map[string]any{"series_id": nil}))
		if n := s.count("space_links", "project_id = ?", plain); n != 0 {
			t.Errorf("a book that gave the series no pages has %d links", n)
		}
	})
}

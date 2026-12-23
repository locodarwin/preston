package syncer_test

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// moving is a library with a page in its owner's own Unfiled that has a row of
// every kind on it, and a page under it.
type moving struct {
	*world
	page, under, attachment string
	// on are the rows on the page, by ID, and what each is.
	on map[string]string
}

func newMoving(t *testing.T, d *db.DB) *moving {
	t.Helper()
	ctx := context.Background()
	m := &moving{world: newWorld(t, d), page: uuid.NewString(), under: uuid.NewString(), on: map[string]string{}}
	owner := m.users["owner"]
	up, err := m.svc.CreateFile(ctx, owner, m.ws, syncer.NewFile{Name: "map.png", Mime: "image/png", StorageKey: "bytes-1", Size: 1}, syncer.Limits{})
	must(t, err)
	m.all("owner", op("page", m.page, later(0), newPage(nil, nil, "Lanternfish")), op("page", m.under, later(1), newPage(nil, m.page, "Under it")))
	a, err := m.svc.CreateAttachment(ctx, owner, m.ws, syncer.NewAttachment{ID: uuid.NewString(), PageID: m.page, Filename: "fish.jpg", Mime: "image/jpeg", StorageKey: "bytes-2", Size: 1})
	must(t, err)
	m.attachment = a.ID
	drawing, shape, thread, comment, gone := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	field, file, update := syncer.PageFieldID(m.page, "home"), pairID(m.page, up.File.ID), uuid.NewString()
	m.all("owner",
		op("page_update", update, later(1), typed(t, m.page, 5, "It lights its own way.")),
		op("page_field", field, later(1), fieldOn(m.page, "home", "Home", "short_text", "Far down")),
		op("page_field", gone, later(1), fieldOn(m.page, nil, "Mood", "short_text", "Glum")),
		op("page_field", gone, later(2), deletedNow()),
		op("page_file", file, later(1), map[string]any{"page_id": m.page, "file_id": up.File.ID, "added_by": owner, "deleted_at": nil}),
		op("page_drawing", drawing, later(1), map[string]any{"page_id": m.page, "name": "Its teeth", "made_by": owner}),
		op("drawing_shape", shape, later(2), shapeRow(m.page, drawing, "rect", nil)),
	)
	m.all("owner", threadOn(owner, m.page, thread, comment, "How far down?", later(2))...)
	m.on = map[string]string{update: "page_update", field: "page_field", gone: "page_field", file: "page_file", drawing: "page_drawing", shape: "drawing_shape",
		thread: "page_thread", comment: "page_comment", m.attachment: "page_attachment"}
	return m
}

// moves moves pages through REST.
func (w *world) moves(role, project, parent string, pages ...string) {
	w.t.Helper()
	_, err := w.svc.MovePages(context.Background(), w.users[role], w.ws, syncer.PageMove{PageIDs: pages, ProjectID: project, ParentID: parent})
	must(w.t, err)
}

// changes are what a person's device is told after a change number.
func (w *world) changes(role string, after int64) []syncer.Change {
	w.t.Helper()
	got, err := w.svc.Pull(context.Background(), w.users[role], w.ws, after)
	must(w.t, err)
	return got.Changes
}

// told is what a device that had nothing of a page has of it after some
// changes: its rows whole, or that it is gone.
func told(changes []syncer.Change, page string) (rows map[string]syncer.Change, gone int) {
	rows = map[string]syncer.Change{}
	for _, c := range changes {
		switch {
		case c.Gone && c.ID == page:
			gone++
			rows = map[string]syncer.Change{}
		case c.ID == page || c.Fields["page_id"] == page:
			rows[c.ID] = c
		}
	}
	return rows, gone
}

// wholeAs wants a page to have come to someone's device as their own bootstrap
// has it, row for row.
func (m *moving) wholeAs(role string, after int64) {
	m.t.Helper()
	rows, gone := told(m.changes(role, after), m.page)
	if gone != 0 || len(rows) != len(m.on)+1 {
		m.t.Fatalf("the %s is sent %d rows of the page (gone %d), want %d", role, len(rows), gone, len(m.on)+1)
	}
	for id, c := range rows {
		want, ok := m.snapshotOf(role, c.Entity, id)
		if !ok || !reflect.DeepEqual(plain(c.Fields), plain(want.Fields)) || !reflect.DeepEqual(c.Clocks, want.Clocks) {
			m.t.Errorf("the %s is sent the %s %v at %v, and a new device would be sent %v at %v", role, c.Entity, c.Fields, c.Clocks, want.Fields, want.Clocks)
		}
	}
}

// Filed into a project, a page comes to those who see it there whole, with all
// that is on it, and with what is under it; taken out again, all they hear is
// that it is gone.
func TestAPageComesIntoSightWholeAndGoesWithoutAWord(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		m := newMoving(t, d)
		shared := m.project("Shared")
		start := m.seq()
		m.moves("owner", shared, "", m.page)
		m.wholeAs("member", start)
		if got := m.sees("member")[m.under]; got["project_id"] != shared || got["parent_id"] != m.page {
			t.Errorf("what is under it: %v", got)
		}
		// The parent comes before what is under it, and each page before what is
		// on it.
		seen := map[string]bool{}
		for _, c := range m.changes("member", start) {
			for _, name := range []string{"parent_id", "page_id", "thread_id", "drawing_id"} {
				if on, ok := c.Fields[name].(string); ok && !seen[on] {
					t.Errorf("a %s comes before its %s", c.Entity, name)
				}
			}
			seen[c.ID] = true
		}
		// A guest of nothing hears nothing, and the owner that it moved.
		if got := m.changes("guest", start); len(got) != 0 {
			t.Errorf("the guest hears %+v", got)
		}
		for _, c := range m.changes("owner", start) {
			if c.Gone || c.Entity != "page" {
				t.Errorf("the owner, who saw it all along, hears %+v", c)
			}
		}

		start = m.seq()
		m.moves("owner", "", "", m.page)
		got := m.changes("member", start)
		if len(got) != 2 || !got[0].Gone || !got[1].Gone || got[0].ID != m.page && got[1].ID != m.page {
			t.Fatalf("the member hears %+v, want that two pages are gone", got)
		}
		if raw := string(mustJSON(t, got)); strings.Contains(raw, "Lanternfish") || strings.Contains(raw, m.users["owner"]) || !strings.Contains(raw, `"gone":true`) {
			t.Errorf("which says %s", raw)
		}
	})
}

// A page that went from place to place between two pulls, for people who see
// each combination of the places.
func TestAPageThatMovedTwiceBetweenPulls(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for sees := range 8 {
			for _, back := range []bool{false, true} {
				t.Run(fmt.Sprintf("%03b back %t", sees, back), func(t *testing.T) {
					m := newMoving(t, d)
					var places []string
					for i, name := range []string{"A", "B", "C"} {
						p := m.project(name)
						places = append(places, p)
						if sees&(1<<i) != 0 {
							m.share(p, true)
						}
					}
					if back {
						places[2] = places[0]
					}
					m.moves("owner", places[0], "", m.page)
					start := m.seq()
					device := &replica{f: &fuzz{w: m.world, rng: newRand(1), did: map[string]int{}}, role: "guest", clock: clock{node: "g"}, rows: map[string]*localRow{}}
					device.bootstrap()
					m.moves("owner", places[1], "", m.page)
					m.all("owner", op("page", m.page, later(50), map[string]any{"title": "In between"}))
					m.moves("owner", places[2], "", m.page)

					visible := func(i int) bool { return sees&(1<<i) != 0 }
					end := visible(2)
					if back {
						end = visible(0)
					}
					rows, gone := told(m.changes("guest", start), m.page)
					switch {
					case end && (len(rows) == 0 || gone != 0 && len(rows) != len(m.on)+1):
						t.Errorf("they see it at the end and are sent %d rows (gone %d)", len(rows), gone)
					case !end && len(rows) != 0:
						t.Errorf("they don't see it at the end and are sent %v", rows)
					}
					if raw := m.pulled("guest", start); !end && (strings.Contains(raw, "In between") || strings.Contains(raw, "Lanternfish")) {
						t.Errorf("they are told %s", raw)
					}
					device.pull()
					fresh := device.f.view("guest")
					if got, want := len(device.live()), len(fresh.live()); got != want {
						t.Errorf("the device has %d rows, a new one %d", got, want)
					}
					for k, row := range fresh.live() {
						if h := device.rows[k]; h == nil || !reflect.DeepEqual(plain(h.values), plain(row.values)) {
							t.Errorf("the device has %s as %v, want %v", k, h, row.values)
						}
					}
				})
			}
		}
	})
}

// Two devices moved one page apart: the later move wins, in whichever order
// they arrive, and everyone comes to the same place.
func TestTwoMovesOfOnePage(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, olderFirst := range []bool{true, false} {
			m := newMoving(t, d)
			from, one, two := m.project("From"), m.project("One"), m.project("Two")
			m.moves("owner", from, "", m.page)
			at := func(n int) string { return later(10_000 + n) }
			older := []syncer.Op{op("page", m.page, at(1), map[string]any{"project_id": one, "unfiled_by": nil, "parent_id": nil}),
				op("page", m.under, at(1), map[string]any{"project_id": one, "unfiled_by": nil})}
			newer := []syncer.Op{op("page", m.page, at(2), map[string]any{"project_id": two, "unfiled_by": nil, "parent_id": nil}),
				op("page", m.under, at(2), map[string]any{"project_id": two, "unfiled_by": nil})}
			if olderFirst {
				m.all("owner", older...)
				m.all("member", newer...)
			} else {
				m.all("member", newer...)
				m.all("owner", older...)
			}
			for _, id := range []string{m.page, m.under} {
				if got := m.rowFields("page", id); got["project_id"] != two {
					t.Errorf("older first %t: %v is in %v, want %v", olderFirst, got["title"], got["project_id"], two)
				}
			}
			checkTree(t, m.world)
		}
	})
}

// All that is under a page goes along, what is in the trash too, which stays
// there as long as it would have; and a page that is locked, or has a locked
// one under it, does not go.
func TestWhatIsUnderAPageGoesAlong(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		m := newMoving(t, d)
		at := m.atDay()
		p := m.project("Shared")
		binned, deep := uuid.NewString(), uuid.NewString()
		m.all("owner", op("page", binned, at(0), newPage(nil, m.under, "Binned")), op("page", deep, at(0), newPage(nil, binned, "Deep")), op("page", binned, at(0), deletedNow()))
		at(20)
		m.moves("owner", p, "", m.page)
		for _, id := range []string{m.page, m.under, binned, deep} {
			if got := m.sees("member")[id]; got == nil || got["project_id"] != p || got["unfiled_by"] != nil {
				t.Errorf("%s is %v", id, got)
			}
		}
		at(31)
		_, err := m.svc.Purge(context.Background())
		must(t, err)
		// Its page is live, so it stays as anything in the trash with live
		// things under it does.
		if m.count("pages", "id = ?", binned) != 1 {
			t.Error("a page with a live one under it went")
		}
		m.all("owner", op("page", deep, at(31), deletedNow()))
		at(62)
		_, err = m.svc.Purge(context.Background())
		must(t, err)
		if m.count("pages", "id IN (?, ?)", binned, deep) != 0 {
			t.Error("the move started its days in the trash over")
		}

		// A lock below.
		m.all("owner", lockOp(m.under, m.users["owner"], 62*24*3600*1000))
	})
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		m := newMoving(t, d)
		p := m.project("Shared")
		start := m.seq()
		for what, locked := range map[string]string{"itself": m.page, "one under it": m.under} {
			m.all("owner", op("page", locked, later(20), map[string]any{"locked_by": m.users["owner"]}))
			_, err := m.svc.MovePages(context.Background(), m.users["owner"], m.ws, syncer.PageMove{PageIDs: []string{m.page}, ProjectID: p})
			if apperr.KindOf(err) != apperr.Conflict {
				t.Errorf("%s locked, a script moves it: %v", what, err)
			}
			// As a device sends it: the page, and what is under it.
			res := m.push("owner", op("page", m.page, later(21), map[string]any{"project_id": p, "unfiled_by": nil, "parent_id": nil, "title": "Moved"}),
				op("page", m.under, later(21), map[string]any{"project_id": p, "unfiled_by": nil}))
			if res[0].Status != "rejected" || res[0].Code != syncer.LockedCode {
				t.Errorf("%s locked, a device moves it: %+v", what, res[0])
			}
			for _, id := range []string{m.page, m.under} {
				if got := m.rowFields("page", id); got["project_id"] != nil || got["unfiled_by"] != m.users["owner"] || got["title"] == "Moved" {
					t.Errorf("%s locked: %v", what, got)
				}
			}
			m.all("owner", op("page", locked, later(30), map[string]any{"locked_by": nil}))
		}
		if got := m.changes("member", start); len(got) != 0 {
			t.Errorf("the member hears of moves that were not made: %+v", got)
		}
	})
}

// A move that is refused, or that stays put while the rest of its op is kept,
// changes nothing for what is under the page: the device that sent both is put
// right about both.
func TestARefusedMoveNeverPullsATreeApart(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		m := newMoving(t, d)
		from, hidden, binned := m.project("From"), m.project("Hidden"), m.project("Binned")
		m.moves("owner", from, "", m.page)
		m.share(from, true)
		m.all("owner", op("project", binned, later(1), deletedNow()))
		read := m.project("Read")
		m.gives("guest", read, "editor")
		m.gives("guest", read, "reader")
		n := 20
		for what, to := range map[string]map[string]any{
			"a hidden project":            {"project_id": hidden, "unfiled_by": nil, "parent_id": nil},
			"a project there is not":      {"project_id": uuid.NewString(), "unfiled_by": nil, "parent_id": nil},
			"a project in the trash":      {"project_id": binned, "unfiled_by": nil, "parent_id": nil},
			"a project they only read":    {"project_id": read, "unfiled_by": nil, "parent_id": nil},
			"under a page there is not":   {"project_id": read, "unfiled_by": nil, "parent_id": uuid.NewString()},
			"under what is under it":      {"project_id": from, "unfiled_by": nil, "parent_id": m.under},
			"someone else's Unfiled":      {"project_id": nil, "unfiled_by": m.users["owner"], "parent_id": nil},
			"a project, and with a title": {"project_id": hidden, "unfiled_by": nil, "parent_id": nil, "title": "Kept"},
		} {
			n += 10
			device := &replica{f: &fuzz{w: m.world, rng: newRand(3), did: map[string]int{}, newest: map[string]string{}}, role: "guest", clock: clock{node: "g"}, rows: map[string]*localRow{}}
			device.bootstrap()
			ms := hlcTime(later(n)).UnixMilli()
			device.edit(ms, "page", m.page, to)
			device.edit(ms, "page", m.under, map[string]any{"project_id": to["project_id"], "unfiled_by": to["unfiled_by"]})
			device.push(false)
			device.pull()
			for id, parent := range map[string]any{m.page: nil, m.under: m.page} {
				got, have := m.rowFields("page", id), device.rows[key("page", id)].values
				if got["project_id"] != from || got["unfiled_by"] != nil || got["parent_id"] != parent {
					t.Errorf("%s: %v is in %v under %v", what, got["title"], got["project_id"], got["parent_id"])
				}
				if have["project_id"] != from || have["unfiled_by"] != nil || have["parent_id"] != parent {
					t.Errorf("%s: the device has it in %v under %v", what, have["project_id"], have["parent_id"])
				}
			}
			if to["title"] != nil && m.rowFields("page", m.page)["title"] != "Kept" {
				t.Error("the title written with the move was lost")
			}
			checkTree(t, m.world)
		}
	})
}

// A new page that was made for a place that is not there for it.
func TestANewPageLandsWhereThereIsRoom(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		shared, hidden, read, binned := w.project("Shared"), w.project("Hidden"), w.project("Read"), w.project("Binned")
		w.share(shared, true)
		w.share(binned, true)
		w.gives("guest", read, "reader")
		inShared, inHidden, inRead, ownersOwn := w.page(shared, "Seen").ID, w.page(hidden, "Hidden").ID, w.page(read, "Read").ID, uuid.NewString()
		w.all("owner", op("page", ownersOwn, later(0), newPage(nil, nil, "Mine")), op("project", binned, later(1), deletedNow()))
		me := w.users["guest"]
		for _, c := range []struct {
			what            string
			project, parent any
			toProject       any
			toParent        any
		}{
			{"nowhere", nil, nil, nil, nil},
			{"a project", shared, nil, shared, nil},
			{"a page, and no project", nil, inShared, shared, inShared},
			{"a page, and another project", hidden, inShared, shared, inShared},
			{"a project in the trash", binned, nil, binned, nil},
			{"a project there is not", uuid.NewString(), nil, nil, nil},
			{"a hidden project", hidden, nil, nil, nil},
			{"a project they only read", read, nil, nil, nil},
			{"a page there is not", shared, uuid.NewString(), shared, nil},
			{"a hidden page", shared, inHidden, shared, nil},
			{"the owner's own page", shared, ownersOwn, shared, nil},
			{"the owner's own page, and no project", nil, ownersOwn, nil, nil},
			{"a page they only read", read, inRead, nil, nil},
		} {
			id := uuid.NewString()
			o := op("page", id, later(5), newPage(c.project, c.parent, "New"))
			got := w.takes("guest", o)
			var unfiled any
			if c.toProject == nil {
				unfiled = me
			}
			if got["project_id"] != c.toProject || got["parent_id"] != c.toParent || got["unfiled_by"] != unfiled {
				t.Errorf("made for %s: the device has it in %v under %v, unfiled by %v; want %v under %v", c.what, got["project_id"], got["parent_id"], got["unfiled_by"], c.toProject, c.toParent)
			}
			res := w.push("guest", op("page", uuid.NewString(), later(5), newPage(c.project, c.parent, "New")))[0]
			if elsewhere := c.project != c.toProject || c.parent != c.toParent; elsewhere && (res.Row == nil || res.Row.Fields["project_id"] != c.toProject) {
				t.Errorf("made for %s: the answer does not say where it went: %+v", c.what, res.Row)
			}
			wantStatus(t, w.push("guest", op("page_update", uuid.NewString(), later(6), typed(t, id, 9, "Kept.")))[0], "applied")
		}
		// The three places it could not have give one answer.
		var said []string
		for _, project := range []string{uuid.NewString(), hidden, read} {
			res := w.push("guest", op("page", uuid.NewString(), later(7), newPage(project, nil, "New")))[0]
			res.OpID, res.Row.ID, res.Row.Clocks = "", "", nil
			said = append(said, string(mustJSON(t, res)))
		}
		if said[0] != said[1] || said[1] != said[2] {
			t.Errorf("the answers differ: %q", said)
		}
	})
}

// A page that moves while its library is loaded, or while a pull reads it, is
// never sent to someone who does not see it by the time it was looked at last,
// and their device is right once it has pulled again.
func TestAPageMovedWhileItIsRead(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, out := range []bool{true, false} {
			name := map[bool]string{true: "out of sight", false: "into sight"}[out]
			loads := func(step int, read func(m *moving, device *replica)) (steps int) {
				m := newMoving(t, d)
				p := m.project("Shared")
				if out {
					m.moves("owner", p, "", m.page)
				}
				device := &replica{f: &fuzz{w: m.world, rng: newRand(1), did: map[string]int{}, newest: map[string]string{}}, role: "member", clock: clock{node: "m"}, rows: map[string]*localRow{}}
				if read != nil {
					device.bootstrap()
					// Something to hear of it.
					m.moves("owner", map[bool]string{true: "", false: p}[out], "", m.page)
					m.moves("owner", map[bool]string{true: p}[out], "", m.page)
				}
				to := map[bool]string{false: p}[out]
				m.svc.SetPause(t, func(string) {
					if steps++; steps == step {
						m.moves("owner", to, "", m.page)
					}
				})
				if read != nil {
					read(m, device)
				} else {
					snap, err := m.svc.Bootstrap(context.Background(), m.users["member"], m.ws)
					must(t, err)
					sent, on := false, 0
					for _, r := range snap.Rows {
						sent = sent || r.ID == m.page
						if r.Fields["page_id"] == m.page {
							on++
						}
						device.applyRemote(r.Entity, r.ID, r.Fields, r.Clocks)
					}
					if !sent && on != 0 {
						t.Errorf("%s at step %d: %d rows came of a page that didn't", name, step, on)
					}
					device.lastSeq = snap.Seq
				}
				m.svc.SetPause(t, nil)
				device.pull()
				fresh := device.f.view("member")
				for k, row := range fresh.live() {
					if h := device.rows[k]; h == nil || !reflect.DeepEqual(plain(h.values), plain(row.values)) {
						t.Errorf("%s at step %d: the device has %s as %v, want %v", name, step, k, h, row.values)
					}
				}
				if got, want := len(device.live()), len(fresh.live()); got != want {
					t.Errorf("%s at step %d: the device has %d rows, a new one %d", name, step, got, want)
				}
				return steps
			}
			// Between each two reads of a bootstrap.
			for step, steps := 1, 2; step <= steps; step++ {
				steps = loads(step, nil)
			}
			// And of a pull.
			for step, steps := 1, 2; step <= steps; step++ {
				steps = loads(step, func(_ *moving, device *replica) { device.pull() })
			}
		}
	})
}

// A pull holds about so much, ends after a whole page, and says there is more.
func TestAPullEndsAfterSoMuch(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		m := newMoving(t, d)
		p := m.project("Shared")
		start := m.seq()
		m.moves("owner", p, "", m.page)
		after := uuid.NewString()
		m.all("owner", op("page", after, later(20), newPage(p, nil, "After")))
		syncer.SetMaxPull(t, 1)
		var got []syncer.Change
		at, pulls := start, 0
		for more := true; more; pulls++ {
			c, err := m.svc.Pull(ctx, m.users["member"], m.ws, at)
			must(t, err)
			if c.More && c.Seq <= at {
				t.Fatalf("a pull after %d says there is more and ends at %d", at, c.Seq)
			}
			got, at, more = append(got, c.Changes...), c.Seq, c.More
		}
		rows, _ := told(got, m.page)
		if pulls < 3 || len(rows) != len(m.on)+1 || at != m.seq() || !slices.ContainsFunc(got, func(c syncer.Change) bool { return c.ID == after }) {
			t.Errorf("%d pulls brought %d rows of the page, up to %d of %d", pulls, len(rows), at, m.seq())
		}
	})
}

// MovePages: what a script is told.
func TestMovingPagesTogether(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		a, b, binned := w.project("A"), w.project("B"), w.project("Binned")
		read := w.project("Read")
		w.gives("guest", a, "editor")
		w.gives("guest", read, "reader")
		w.all("owner", op("project", binned, later(0), deletedNow()))
		one, two, three := w.page(a, "One").ID, w.page(a, "Two").ID, w.page(a, "Three").ID
		under, there := uuid.NewString(), w.page(b, "There").ID
		inRead := w.page(read, "Read").ID
		w.all("owner", op("page", under, later(0), newPage(a, one, "Under one")))
		move := func(role string, m syncer.PageMove) ([]syncer.Record, error) {
			return w.svc.MovePages(ctx, w.users[role], w.ws, m)
		}
		seq := w.seq()
		for _, c := range []struct {
			what, role string
			m          syncer.PageMove
			kind       apperr.Kind
			field      string
		}{
			{"no pages", "owner", syncer.PageMove{ProjectID: b}, apperr.Invalid, "page_ids"},
			{"one twice", "owner", syncer.PageMove{PageIDs: []string{one, one}, ProjectID: b}, apperr.Invalid, "page_ids"},
			{"a page there is not", "owner", syncer.PageMove{PageIDs: []string{two, uuid.NewString()}, ProjectID: b}, apperr.NotFound, ""},
			{"a project there is not", "owner", syncer.PageMove{PageIDs: []string{two}, ProjectID: uuid.NewString()}, apperr.NotFound, ""},
			{"a project in the trash", "owner", syncer.PageMove{PageIDs: []string{two}, ProjectID: binned}, apperr.NotFound, ""},
			{"a hidden project", "guest", syncer.PageMove{PageIDs: []string{two}, ProjectID: b}, apperr.NotFound, ""},
			{"a project they only read", "guest", syncer.PageMove{PageIDs: []string{two}, ProjectID: read}, apperr.Forbidden, ""},
			{"out of one they only read", "guest", syncer.PageMove{PageIDs: []string{inRead}}, apperr.Forbidden, ""},
			{"under one, in another project", "owner", syncer.PageMove{PageIDs: []string{two}, ParentID: there, ProjectID: a}, apperr.Invalid, "project_id"},
			{"under itself", "owner", syncer.PageMove{PageIDs: []string{one}, ParentID: one}, apperr.Invalid, "parent_id"},
			{"under what is under it, with another", "owner", syncer.PageMove{PageIDs: []string{two, one}, ParentID: under}, apperr.Invalid, "parent_id"},
		} {
			_, err := move(c.role, c.m)
			var field string
			if e, ok := err.(interface{ FieldName() string }); ok {
				field = e.FieldName()
			}
			if apperr.KindOf(err) != c.kind || field != "" && field != c.field {
				t.Errorf("%s: %v (kind %d, field %q)", c.what, err, apperr.KindOf(err), field)
			}
		}
		if w.seq() != seq {
			t.Error("a refused move of several changed some of them")
		}

		// In the order given, after what is there, with what is under each.
		got, err := move("owner", syncer.PageMove{PageIDs: []string{three, under, one}, ProjectID: b})
		must(t, err)
		var order []string
		for _, r := range got {
			order = append(order, r.ID)
			if r.Fields["project_id"] != b {
				t.Errorf("%v is in %v", r.Fields["title"], r.Fields["project_id"])
			}
		}
		if !slices.Equal(order, []string{three, one, under}) {
			t.Errorf("the answer lists %v, want %v", order, []string{three, one, under})
		}
		key := func(id string) string { return w.rowFields("page", id)["sort_key"].(string) }
		if key(there) >= key(three) || key(three) >= key(one) || w.rowFields("page", under)["parent_id"] != one {
			t.Errorf("the keys: %s, %s, %s", key(there), key(three), key(one))
		}
		// One that is there already stays as it is.
		was := key(three)
		if got, err = move("owner", syncer.PageMove{PageIDs: []string{three}, ProjectID: b}); err != nil || len(got) != 0 || key(three) != was {
			t.Errorf("moved to where it is: %v, %v", got, err)
		}
		// With neither, to the caller's own Unfiled.
		if got, err = move("member", syncer.PageMove{PageIDs: []string{one}}); err != nil || len(got) != 2 || got[0].Fields["unfiled_by"] != w.users["member"] {
			t.Errorf("taken into their own: %v, %v", got, err)
		}
		if w.sees("owner")[one] != nil || w.sees("owner")[under] != nil {
			t.Error("others still see it")
		}
	})
}

// A page a script moves by its own row goes with all under it, and must say
// what it means.
func TestMovingAPageByItsRow(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		m := newMoving(t, d)
		a, b := m.project("A"), m.project("B")
		patch := func(id string, values map[string]any) error {
			_, _, err := m.write("owner", syncer.Write{Entity: "page", ID: id, Mode: syncer.Update, Fields: fields(values)})
			return err
		}
		must(t, patch(m.page, map[string]any{"project_id": a}))
		if got := m.rowFields("page", m.under); got["project_id"] != a || got["parent_id"] != m.page {
			t.Errorf("what is under it: %v", got)
		}
		if err := patch(m.under, map[string]any{"project_id": b}); apperr.KindOf(err) != apperr.Invalid || !strings.Contains(err.Error(), "parent_id null") {
			t.Errorf("another project than its parent's: %v", err)
		}
		must(t, patch(m.under, map[string]any{"project_id": b, "parent_id": nil}))
		if got := m.rowFields("page", m.under); got["project_id"] != b || got["parent_id"] != nil {
			t.Errorf("moved out from under it: %v", got)
		}
		must(t, patch(m.under, map[string]any{"project_id": nil}))
		if got := m.rowFields("page", m.under); got["project_id"] != nil || got["unfiled_by"] != m.users["owner"] {
			t.Errorf("taken into Unfiled: %v", got)
		}
		must(t, patch(m.under, map[string]any{"parent_id": m.page}))
		if got := m.rowFields("page", m.under); got["project_id"] != a || got["unfiled_by"] != nil {
			t.Errorf("back under it: %v", got)
		}
		checkTree(t, m.world)
	})
}

// A purged page is told as gone, once, to whoever may have it, and to nobody
// else.
func TestAPurgedPageIsGone(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		at := w.atDay()
		p := w.project("Shared")
		in, own := uuid.NewString(), uuid.NewString()
		start := w.seq()
		w.all("owner", op("page", in, at(0), newPage(p, nil, "Lanternfish")), op("page", own, at(0), newPage(nil, nil, "Lanternfish")))
		w.all("owner", op("page_update", uuid.NewString(), at(0), typed(t, in, 4, "Lanternfish.")), op("page", in, at(0), deletedNow()), op("page", own, at(0), deletedNow()))
		at(31)
		_, err := w.svc.Purge(context.Background())
		must(t, err)
		for role, want := range map[string][]string{"owner": {in, own}, "member": {in}, "guest": nil} {
			var gone []string
			for _, c := range w.changes(role, start) {
				if !c.Gone {
					t.Errorf("the %s is told %+v", role, c)
				}
				gone = append(gone, c.ID)
			}
			slices.Sort(gone)
			slices.Sort(want)
			if !slices.Equal(gone, want) {
				t.Errorf("the %s is told that %v are gone, want %v", role, gone, want)
			}
		}
	})
}

// What is sent is what the app reads: gone only where it is.
func TestAChangeSaysGoneOnlyWhenItIs(t *testing.T) {
	raw, err := json.Marshal(syncer.Change{Seq: 1, Entity: "page", ID: "x", Fields: map[string]any{}, Clocks: map[string]string{}})
	must(t, err)
	if strings.Contains(string(raw), "gone") {
		t.Errorf("a change says %s", raw)
	}
}

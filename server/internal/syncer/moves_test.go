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

// moving is a notebook with a note in its owner's own Unfiled that has a row of
// every kind on it, and a note under it.
type moving struct {
	*world
	note, under, attachment string
	// on are the rows on the note, by ID, and what each is.
	on map[string]string
}

func newMoving(t *testing.T, d *db.DB) *moving {
	t.Helper()
	ctx := context.Background()
	m := &moving{world: newWorld(t, d), note: uuid.NewString(), under: uuid.NewString(), on: map[string]string{}}
	owner := m.users["owner"]
	up, err := m.svc.CreateFile(ctx, owner, m.ws, syncer.NewFile{Name: "map.png", Mime: "image/png", StorageKey: "bytes-1", Size: 1}, syncer.Limits{})
	must(t, err)
	m.all("owner", op("note", m.note, later(0), newNote(nil, nil, "Lanternfish")), op("note", m.under, later(1), newNote(nil, m.note, "Under it")))
	a, err := m.svc.CreateAttachment(ctx, owner, m.ws, syncer.NewAttachment{ID: uuid.NewString(), NoteID: m.note, Filename: "fish.jpg", Mime: "image/jpeg", StorageKey: "bytes-2", Size: 1})
	must(t, err)
	m.attachment = a.ID
	drawing, shape, thread, comment, gone := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	field, file, update := syncer.NoteFieldID(m.note, "home"), pairID(m.note, up.File.ID), uuid.NewString()
	m.all("owner",
		op("note_update", update, later(1), typed(t, m.note, 5, "It lights its own way.")),
		op("note_field", field, later(1), fieldOn(m.note, "home", "Home", "short_text", "Far down")),
		op("note_field", gone, later(1), fieldOn(m.note, nil, "Mood", "short_text", "Glum")),
		op("note_field", gone, later(2), deletedNow()),
		op("note_file", file, later(1), map[string]any{"note_id": m.note, "file_id": up.File.ID, "added_by": owner, "deleted_at": nil}),
		op("note_drawing", drawing, later(1), map[string]any{"note_id": m.note, "name": "Its teeth", "made_by": owner}),
		op("drawing_shape", shape, later(2), shapeRow(m.note, drawing, "rect", nil)),
	)
	m.all("owner", threadOn(owner, m.note, thread, comment, "How far down?", later(2))...)
	m.on = map[string]string{update: "note_update", field: "note_field", gone: "note_field", file: "note_file", drawing: "note_drawing", shape: "drawing_shape",
		thread: "note_thread", comment: "note_comment", m.attachment: "note_attachment"}
	return m
}

// moves moves notes through REST.
func (w *world) moves(role, subnotebook, parent string, notes ...string) {
	w.t.Helper()
	_, err := w.svc.MoveNotes(context.Background(), w.users[role], w.ws, syncer.NoteMove{NoteIDs: notes, SubnotebookID: subnotebook, ParentID: parent})
	must(w.t, err)
}

// changes are what a person's device is told after a change number.
func (w *world) changes(role string, after int64) []syncer.Change {
	w.t.Helper()
	got, err := w.svc.Pull(context.Background(), w.users[role], w.ws, after)
	must(w.t, err)
	return got.Changes
}

// told is what a device that had nothing of a note has of it after some
// changes: its rows whole, or that it is gone.
func told(changes []syncer.Change, note string) (rows map[string]syncer.Change, gone int) {
	rows = map[string]syncer.Change{}
	for _, c := range changes {
		switch {
		case c.Gone && c.ID == note:
			gone++
			rows = map[string]syncer.Change{}
		case c.ID == note || c.Fields["note_id"] == note:
			rows[c.ID] = c
		}
	}
	return rows, gone
}

// wholeAs wants a note to have come to someone's device as their own bootstrap
// has it, row for row.
func (m *moving) wholeAs(role string, after int64) {
	m.t.Helper()
	rows, gone := told(m.changes(role, after), m.note)
	if gone != 0 || len(rows) != len(m.on)+1 {
		m.t.Fatalf("the %s is sent %d rows of the note (gone %d), want %d", role, len(rows), gone, len(m.on)+1)
	}
	for id, c := range rows {
		want, ok := m.snapshotOf(role, c.Entity, id)
		if !ok || !reflect.DeepEqual(plain(c.Fields), plain(want.Fields)) || !reflect.DeepEqual(c.Clocks, want.Clocks) {
			m.t.Errorf("the %s is sent the %s %v at %v, and a new device would be sent %v at %v", role, c.Entity, c.Fields, c.Clocks, want.Fields, want.Clocks)
		}
	}
}

// Filed into a subnotebook, a note comes to those who see it there whole, with all
// that is on it, and with what is under it; taken out again, all they hear is
// that it is gone.
func TestANoteComesIntoSightWholeAndGoesWithoutAWord(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		m := newMoving(t, d)
		shared := m.subnotebook("Shared")
		start := m.seq()
		m.moves("owner", shared, "", m.note)
		m.wholeAs("member", start)
		if got := m.sees("member")[m.under]; got["subnotebook_id"] != shared || got["parent_id"] != m.note {
			t.Errorf("what is under it: %v", got)
		}
		// The parent comes before what is under it, and each note before what is
		// on it.
		seen := map[string]bool{}
		for _, c := range m.changes("member", start) {
			for _, name := range []string{"parent_id", "note_id", "thread_id", "drawing_id"} {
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
			if c.Gone || c.Entity != "note" {
				t.Errorf("the owner, who saw it all along, hears %+v", c)
			}
		}

		start = m.seq()
		m.moves("owner", "", "", m.note)
		got := m.changes("member", start)
		if len(got) != 2 || !got[0].Gone || !got[1].Gone || got[0].ID != m.note && got[1].ID != m.note {
			t.Fatalf("the member hears %+v, want that two notes are gone", got)
		}
		if raw := string(mustJSON(t, got)); strings.Contains(raw, "Lanternfish") || strings.Contains(raw, m.users["owner"]) || !strings.Contains(raw, `"gone":true`) {
			t.Errorf("which says %s", raw)
		}
	})
}

// A note that went from place to place between two pulls, for people who see
// each combination of the places.
func TestANoteThatMovedTwiceBetweenPulls(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for sees := range 8 {
			for _, back := range []bool{false, true} {
				t.Run(fmt.Sprintf("%03b back %t", sees, back), func(t *testing.T) {
					m := newMoving(t, d)
					var places []string
					for i, name := range []string{"A", "B", "C"} {
						p := m.subnotebook(name)
						places = append(places, p)
						if sees&(1<<i) != 0 {
							m.share(p, true)
						}
					}
					if back {
						places[2] = places[0]
					}
					m.moves("owner", places[0], "", m.note)
					start := m.seq()
					device := &replica{f: &fuzz{w: m.world, rng: newRand(1), did: map[string]int{}}, role: "guest", clock: clock{node: "g"}, rows: map[string]*localRow{}}
					device.bootstrap()
					m.moves("owner", places[1], "", m.note)
					m.all("owner", op("note", m.note, later(50), map[string]any{"title": "In between"}))
					m.moves("owner", places[2], "", m.note)

					visible := func(i int) bool { return sees&(1<<i) != 0 }
					end := visible(2)
					if back {
						end = visible(0)
					}
					rows, gone := told(m.changes("guest", start), m.note)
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

// Two devices moved one note apart: the later move wins, in whichever order
// they arrive, and everyone comes to the same place.
func TestTwoMovesOfOneNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, olderFirst := range []bool{true, false} {
			m := newMoving(t, d)
			from, one, two := m.subnotebook("From"), m.subnotebook("One"), m.subnotebook("Two")
			m.moves("owner", from, "", m.note)
			at := func(n int) string { return later(10_000 + n) }
			older := []syncer.Op{op("note", m.note, at(1), map[string]any{"subnotebook_id": one, "unfiled_by": nil, "parent_id": nil}),
				op("note", m.under, at(1), map[string]any{"subnotebook_id": one, "unfiled_by": nil})}
			newer := []syncer.Op{op("note", m.note, at(2), map[string]any{"subnotebook_id": two, "unfiled_by": nil, "parent_id": nil}),
				op("note", m.under, at(2), map[string]any{"subnotebook_id": two, "unfiled_by": nil})}
			if olderFirst {
				m.all("owner", older...)
				m.all("member", newer...)
			} else {
				m.all("member", newer...)
				m.all("owner", older...)
			}
			for _, id := range []string{m.note, m.under} {
				if got := m.rowFields("note", id); got["subnotebook_id"] != two {
					t.Errorf("older first %t: %v is in %v, want %v", olderFirst, got["title"], got["subnotebook_id"], two)
				}
			}
			checkTree(t, m.world)
		}
	})
}

// All that is under a note goes along, what is in the trash too, which stays
// there as long as it would have; and a note that is locked, or has a locked
// one under it, does not go.
func TestWhatIsUnderANoteGoesAlong(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		m := newMoving(t, d)
		at := m.atDay()
		p := m.subnotebook("Shared")
		binned, deep := uuid.NewString(), uuid.NewString()
		m.all("owner", op("note", binned, at(0), newNote(nil, m.under, "Binned")), op("note", deep, at(0), newNote(nil, binned, "Deep")), op("note", binned, at(0), deletedNow()))
		at(20)
		m.moves("owner", p, "", m.note)
		for _, id := range []string{m.note, m.under, binned, deep} {
			if got := m.sees("member")[id]; got == nil || got["subnotebook_id"] != p || got["unfiled_by"] != nil {
				t.Errorf("%s is %v", id, got)
			}
		}
		at(31)
		_, err := m.svc.Purge(context.Background())
		must(t, err)
		// Its note is live, so it stays as anything in the trash with live
		// things under it does.
		if m.count("notes", "id = ?", binned) != 1 {
			t.Error("a note with a live one under it went")
		}
		m.all("owner", op("note", deep, at(31), deletedNow()))
		at(62)
		_, err = m.svc.Purge(context.Background())
		must(t, err)
		if m.count("notes", "id IN (?, ?)", binned, deep) != 0 {
			t.Error("the move started its days in the trash over")
		}

		// A lock below.
		m.all("owner", lockOp(m.under, m.users["owner"], 62*24*3600*1000))
	})
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		m := newMoving(t, d)
		p := m.subnotebook("Shared")
		start := m.seq()
		for what, locked := range map[string]string{"itself": m.note, "one under it": m.under} {
			m.all("owner", op("note", locked, later(20), map[string]any{"locked_by": m.users["owner"]}))
			_, err := m.svc.MoveNotes(context.Background(), m.users["owner"], m.ws, syncer.NoteMove{NoteIDs: []string{m.note}, SubnotebookID: p})
			if apperr.KindOf(err) != apperr.Conflict {
				t.Errorf("%s locked, a script moves it: %v", what, err)
			}
			// As a device sends it: the note, and what is under it.
			res := m.push("owner", op("note", m.note, later(21), map[string]any{"subnotebook_id": p, "unfiled_by": nil, "parent_id": nil, "title": "Moved"}),
				op("note", m.under, later(21), map[string]any{"subnotebook_id": p, "unfiled_by": nil}))
			if res[0].Status != "rejected" || res[0].Code != syncer.LockedCode {
				t.Errorf("%s locked, a device moves it: %+v", what, res[0])
			}
			for _, id := range []string{m.note, m.under} {
				if got := m.rowFields("note", id); got["subnotebook_id"] != nil || got["unfiled_by"] != m.users["owner"] || got["title"] == "Moved" {
					t.Errorf("%s locked: %v", what, got)
				}
			}
			m.all("owner", op("note", locked, later(30), map[string]any{"locked_by": nil}))
		}
		if got := m.changes("member", start); len(got) != 0 {
			t.Errorf("the member hears of moves that were not made: %+v", got)
		}
	})
}

// A move that is refused, or that stays put while the rest of its op is kept,
// changes nothing for what is under the note: the device that sent both is put
// right about both.
func TestARefusedMoveNeverPullsATreeApart(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		m := newMoving(t, d)
		from, hidden, binned := m.subnotebook("From"), m.subnotebook("Hidden"), m.subnotebook("Binned")
		m.moves("owner", from, "", m.note)
		m.share(from, true)
		m.all("owner", op("subnotebook", binned, later(1), deletedNow()))
		read := m.subnotebook("Read")
		m.gives("guest", read, "editor")
		m.gives("guest", read, "reader")
		n := 20
		for what, to := range map[string]map[string]any{
			"a hidden subnotebook":            {"subnotebook_id": hidden, "unfiled_by": nil, "parent_id": nil},
			"a subnotebook there is not":      {"subnotebook_id": uuid.NewString(), "unfiled_by": nil, "parent_id": nil},
			"a subnotebook in the trash":      {"subnotebook_id": binned, "unfiled_by": nil, "parent_id": nil},
			"a subnotebook they only read":    {"subnotebook_id": read, "unfiled_by": nil, "parent_id": nil},
			"under a note there is not":       {"subnotebook_id": read, "unfiled_by": nil, "parent_id": uuid.NewString()},
			"under what is under it":          {"subnotebook_id": from, "unfiled_by": nil, "parent_id": m.under},
			"someone else's Unfiled":          {"subnotebook_id": nil, "unfiled_by": m.users["owner"], "parent_id": nil},
			"a subnotebook, and with a title": {"subnotebook_id": hidden, "unfiled_by": nil, "parent_id": nil, "title": "Kept"},
		} {
			n += 10
			device := &replica{f: &fuzz{w: m.world, rng: newRand(3), did: map[string]int{}, newest: map[string]string{}}, role: "guest", clock: clock{node: "g"}, rows: map[string]*localRow{}}
			device.bootstrap()
			ms := hlcTime(later(n)).UnixMilli()
			device.edit(ms, "note", m.note, to)
			device.edit(ms, "note", m.under, map[string]any{"subnotebook_id": to["subnotebook_id"], "unfiled_by": to["unfiled_by"]})
			device.push(false)
			device.pull()
			for id, parent := range map[string]any{m.note: nil, m.under: m.note} {
				got, have := m.rowFields("note", id), device.rows[key("note", id)].values
				if got["subnotebook_id"] != from || got["unfiled_by"] != nil || got["parent_id"] != parent {
					t.Errorf("%s: %v is in %v under %v", what, got["title"], got["subnotebook_id"], got["parent_id"])
				}
				if have["subnotebook_id"] != from || have["unfiled_by"] != nil || have["parent_id"] != parent {
					t.Errorf("%s: the device has it in %v under %v", what, have["subnotebook_id"], have["parent_id"])
				}
			}
			if to["title"] != nil && m.rowFields("note", m.note)["title"] != "Kept" {
				t.Error("the title written with the move was lost")
			}
			checkTree(t, m.world)
		}
	})
}

// A new note that was made for a place that is not there for it.
func TestANewNoteLandsWhereThereIsRoom(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		shared, hidden, read, binned := w.subnotebook("Shared"), w.subnotebook("Hidden"), w.subnotebook("Read"), w.subnotebook("Binned")
		w.share(shared, true)
		w.share(binned, true)
		w.gives("guest", read, "reader")
		inShared, inHidden, inRead, ownersOwn := w.note(shared, "Seen").ID, w.note(hidden, "Hidden").ID, w.note(read, "Read").ID, uuid.NewString()
		w.all("owner", op("note", ownersOwn, later(0), newNote(nil, nil, "Mine")), op("subnotebook", binned, later(1), deletedNow()))
		me := w.users["guest"]
		for _, c := range []struct {
			what                string
			subnotebook, parent any
			toSubnotebook       any
			toParent            any
		}{
			{"nowhere", nil, nil, nil, nil},
			{"a subnotebook", shared, nil, shared, nil},
			{"a note, and no subnotebook", nil, inShared, shared, inShared},
			{"a note, and another subnotebook", hidden, inShared, shared, inShared},
			{"a subnotebook in the trash", binned, nil, binned, nil},
			{"a subnotebook there is not", uuid.NewString(), nil, nil, nil},
			{"a hidden subnotebook", hidden, nil, nil, nil},
			{"a subnotebook they only read", read, nil, nil, nil},
			{"a note there is not", shared, uuid.NewString(), shared, nil},
			{"a hidden note", shared, inHidden, shared, nil},
			{"the owner's own note", shared, ownersOwn, shared, nil},
			{"the owner's own note, and no subnotebook", nil, ownersOwn, nil, nil},
			{"a note they only read", read, inRead, nil, nil},
		} {
			id := uuid.NewString()
			o := op("note", id, later(5), newNote(c.subnotebook, c.parent, "New"))
			got := w.takes("guest", o)
			var unfiled any
			if c.toSubnotebook == nil {
				unfiled = me
			}
			if got["subnotebook_id"] != c.toSubnotebook || got["parent_id"] != c.toParent || got["unfiled_by"] != unfiled {
				t.Errorf("made for %s: the device has it in %v under %v, unfiled by %v; want %v under %v", c.what, got["subnotebook_id"], got["parent_id"], got["unfiled_by"], c.toSubnotebook, c.toParent)
			}
			res := w.push("guest", op("note", uuid.NewString(), later(5), newNote(c.subnotebook, c.parent, "New")))[0]
			if elsewhere := c.subnotebook != c.toSubnotebook || c.parent != c.toParent; elsewhere && (res.Row == nil || res.Row.Fields["subnotebook_id"] != c.toSubnotebook) {
				t.Errorf("made for %s: the answer does not say where it went: %+v", c.what, res.Row)
			}
			wantStatus(t, w.push("guest", op("note_update", uuid.NewString(), later(6), typed(t, id, 9, "Kept.")))[0], "applied")
		}
		// The three places it could not have give one answer.
		var said []string
		for _, subnotebook := range []string{uuid.NewString(), hidden, read} {
			res := w.push("guest", op("note", uuid.NewString(), later(7), newNote(subnotebook, nil, "New")))[0]
			res.OpID, res.Row.ID, res.Row.Clocks = "", "", nil
			said = append(said, string(mustJSON(t, res)))
		}
		if said[0] != said[1] || said[1] != said[2] {
			t.Errorf("the answers differ: %q", said)
		}
	})
}

// A note that moves while its notebook is loaded, or while a pull reads it, is
// never sent to someone who does not see it by the time it was looked at last,
// and their device is right once it has pulled again.
func TestANoteMovedWhileItIsRead(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, out := range []bool{true, false} {
			name := map[bool]string{true: "out of sight", false: "into sight"}[out]
			loads := func(step int, read func(m *moving, device *replica)) (steps int) {
				m := newMoving(t, d)
				p := m.subnotebook("Shared")
				if out {
					m.moves("owner", p, "", m.note)
				}
				device := &replica{f: &fuzz{w: m.world, rng: newRand(1), did: map[string]int{}, newest: map[string]string{}}, role: "member", clock: clock{node: "m"}, rows: map[string]*localRow{}}
				if read != nil {
					device.bootstrap()
					// Something to hear of it.
					m.moves("owner", map[bool]string{true: "", false: p}[out], "", m.note)
					m.moves("owner", map[bool]string{true: p}[out], "", m.note)
				}
				to := map[bool]string{false: p}[out]
				m.svc.SetPause(t, func(string) {
					if steps++; steps == step {
						m.moves("owner", to, "", m.note)
					}
				})
				if read != nil {
					read(m, device)
				} else {
					snap, err := m.svc.Bootstrap(context.Background(), m.users["member"], m.ws)
					must(t, err)
					sent, on := false, 0
					for _, r := range snap.Rows {
						sent = sent || r.ID == m.note
						if r.Fields["note_id"] == m.note {
							on++
						}
						device.applyRemote(r.Entity, r.ID, r.Fields, r.Clocks)
					}
					if !sent && on != 0 {
						t.Errorf("%s at step %d: %d rows came of a note that didn't", name, step, on)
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

// A pull holds about so much, ends after a whole note, and says there is more.
func TestAPullEndsAfterSoMuch(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		m := newMoving(t, d)
		p := m.subnotebook("Shared")
		start := m.seq()
		m.moves("owner", p, "", m.note)
		after := uuid.NewString()
		m.all("owner", op("note", after, later(20), newNote(p, nil, "After")))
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
		rows, _ := told(got, m.note)
		if pulls < 3 || len(rows) != len(m.on)+1 || at != m.seq() || !slices.ContainsFunc(got, func(c syncer.Change) bool { return c.ID == after }) {
			t.Errorf("%d pulls brought %d rows of the note, up to %d of %d", pulls, len(rows), at, m.seq())
		}
	})
}

// MoveNotes: what a script is told.
func TestMovingNotesTogether(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		a, b, binned := w.subnotebook("A"), w.subnotebook("B"), w.subnotebook("Binned")
		read := w.subnotebook("Read")
		w.gives("guest", a, "editor")
		w.gives("guest", read, "reader")
		w.all("owner", op("subnotebook", binned, later(0), deletedNow()))
		one, two, three := w.note(a, "One").ID, w.note(a, "Two").ID, w.note(a, "Three").ID
		under, there := uuid.NewString(), w.note(b, "There").ID
		inRead := w.note(read, "Read").ID
		w.all("owner", op("note", under, later(0), newNote(a, one, "Under one")))
		move := func(role string, m syncer.NoteMove) ([]syncer.Record, error) {
			return w.svc.MoveNotes(ctx, w.users[role], w.ws, m)
		}
		seq := w.seq()
		for _, c := range []struct {
			what, role string
			m          syncer.NoteMove
			kind       apperr.Kind
			field      string
		}{
			{"no notes", "owner", syncer.NoteMove{SubnotebookID: b}, apperr.Invalid, "note_ids"},
			{"one twice", "owner", syncer.NoteMove{NoteIDs: []string{one, one}, SubnotebookID: b}, apperr.Invalid, "note_ids"},
			{"a note there is not", "owner", syncer.NoteMove{NoteIDs: []string{two, uuid.NewString()}, SubnotebookID: b}, apperr.NotFound, ""},
			{"a subnotebook there is not", "owner", syncer.NoteMove{NoteIDs: []string{two}, SubnotebookID: uuid.NewString()}, apperr.NotFound, ""},
			{"a subnotebook in the trash", "owner", syncer.NoteMove{NoteIDs: []string{two}, SubnotebookID: binned}, apperr.NotFound, ""},
			{"a hidden subnotebook", "guest", syncer.NoteMove{NoteIDs: []string{two}, SubnotebookID: b}, apperr.NotFound, ""},
			{"a subnotebook they only read", "guest", syncer.NoteMove{NoteIDs: []string{two}, SubnotebookID: read}, apperr.Forbidden, ""},
			{"out of one they only read", "guest", syncer.NoteMove{NoteIDs: []string{inRead}}, apperr.Forbidden, ""},
			{"under one, in another subnotebook", "owner", syncer.NoteMove{NoteIDs: []string{two}, ParentID: there, SubnotebookID: a}, apperr.Invalid, "subnotebook_id"},
			{"under itself", "owner", syncer.NoteMove{NoteIDs: []string{one}, ParentID: one}, apperr.Invalid, "parent_id"},
			{"under what is under it, with another", "owner", syncer.NoteMove{NoteIDs: []string{two, one}, ParentID: under}, apperr.Invalid, "parent_id"},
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
		got, err := move("owner", syncer.NoteMove{NoteIDs: []string{three, under, one}, SubnotebookID: b})
		must(t, err)
		var order []string
		for _, r := range got {
			order = append(order, r.ID)
			if r.Fields["subnotebook_id"] != b {
				t.Errorf("%v is in %v", r.Fields["title"], r.Fields["subnotebook_id"])
			}
		}
		if !slices.Equal(order, []string{three, one, under}) {
			t.Errorf("the answer lists %v, want %v", order, []string{three, one, under})
		}
		key := func(id string) string { return w.rowFields("note", id)["sort_key"].(string) }
		if key(there) >= key(three) || key(three) >= key(one) || w.rowFields("note", under)["parent_id"] != one {
			t.Errorf("the keys: %s, %s, %s", key(there), key(three), key(one))
		}
		// One that is there already stays as it is.
		was := key(three)
		if got, err = move("owner", syncer.NoteMove{NoteIDs: []string{three}, SubnotebookID: b}); err != nil || len(got) != 0 || key(three) != was {
			t.Errorf("moved to where it is: %v, %v", got, err)
		}
		// With neither, to the caller's own Unfiled.
		if got, err = move("member", syncer.NoteMove{NoteIDs: []string{one}}); err != nil || len(got) != 2 || got[0].Fields["unfiled_by"] != w.users["member"] {
			t.Errorf("taken into their own: %v, %v", got, err)
		}
		if w.sees("owner")[one] != nil || w.sees("owner")[under] != nil {
			t.Error("others still see it")
		}
	})
}

// A note a script moves by its own row goes with all under it, and must say
// what it means.
func TestMovingANoteByItsRow(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		m := newMoving(t, d)
		a, b := m.subnotebook("A"), m.subnotebook("B")
		patch := func(id string, values map[string]any) error {
			_, _, err := m.write("owner", syncer.Write{Entity: "note", ID: id, Mode: syncer.Update, Fields: fields(values)})
			return err
		}
		must(t, patch(m.note, map[string]any{"subnotebook_id": a}))
		if got := m.rowFields("note", m.under); got["subnotebook_id"] != a || got["parent_id"] != m.note {
			t.Errorf("what is under it: %v", got)
		}
		if err := patch(m.under, map[string]any{"subnotebook_id": b}); apperr.KindOf(err) != apperr.Invalid || !strings.Contains(err.Error(), "parent_id null") {
			t.Errorf("another subnotebook than its parent's: %v", err)
		}
		must(t, patch(m.under, map[string]any{"subnotebook_id": b, "parent_id": nil}))
		if got := m.rowFields("note", m.under); got["subnotebook_id"] != b || got["parent_id"] != nil {
			t.Errorf("moved out from under it: %v", got)
		}
		must(t, patch(m.under, map[string]any{"subnotebook_id": nil}))
		if got := m.rowFields("note", m.under); got["subnotebook_id"] != nil || got["unfiled_by"] != m.users["owner"] {
			t.Errorf("taken into Unfiled: %v", got)
		}
		must(t, patch(m.under, map[string]any{"parent_id": m.note}))
		if got := m.rowFields("note", m.under); got["subnotebook_id"] != a || got["unfiled_by"] != nil {
			t.Errorf("back under it: %v", got)
		}
		checkTree(t, m.world)
	})
}

// A purged note is told as gone, once, to whoever may have it, and to nobody
// else.
func TestAPurgedNoteIsGone(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		at := w.atDay()
		p := w.subnotebook("Shared")
		in, own := uuid.NewString(), uuid.NewString()
		start := w.seq()
		w.all("owner", op("note", in, at(0), newNote(p, nil, "Lanternfish")), op("note", own, at(0), newNote(nil, nil, "Lanternfish")))
		w.all("owner", op("note_update", uuid.NewString(), at(0), typed(t, in, 4, "Lanternfish.")), op("note", in, at(0), deletedNow()), op("note", own, at(0), deletedNow()))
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
	raw, err := json.Marshal(syncer.Change{Seq: 1, Entity: "note", ID: "x", Fields: map[string]any{}, Clocks: map[string]string{}})
	must(t, err)
	if strings.Contains(string(raw), "gone") {
		t.Errorf("a change says %s", raw)
	}
}

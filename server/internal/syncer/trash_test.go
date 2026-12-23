package syncer_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// A deletion stays in the trash for its full time, counted by the server's
// clock from when it took the deletion, whatever deleted_at says. A member's
// push, a REST write and a guest's push naming a time long past or far
// ahead all leave the row listed and kept, and so does a delete made on a
// device that was offline for days; only once the server's own time has
// passed does Purge take them, with what is under them.
func TestTheTrashKeepsWhatClientsBackdate(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		start := time.Now().UTC().Truncate(time.Millisecond)
		clock := start
		w.svc.SetNow(func() time.Time { return clock })
		tick := func() string {
			clock = clock.Add(time.Second)
			return hlcAt(clock, "dev")
		}
		const past, future = "2000-01-01T00:00:00Z", "2999-01-01T00:00:00Z"

		home, shared, emptied := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.push("owner",
			op("subnotebook", home, tick(), newSubnotebook("Home")),
			op("subnotebook", shared, tick(), newSubnotebook("Shared")),
			op("subnotebook", emptied, tick(), newSubnotebook("Old")),
		)
		w.share(shared, true)
		// The device that goes offline has the note from before then.
		offlineAt := clock.Add(-5 * 24 * time.Hour)
		made := map[string]string{"offline": uuid.NewString()}
		wantStatus(t, w.push("owner", op("note", made["offline"], hlcAt(offlineAt.Add(-time.Hour), "away"), newNote(home, nil, "offline")))[0], "applied")
		for _, name := range []string{"pushed", "pushedAhead", "patched", "patchedAhead", "guest", "under"} {
			subnotebook := home
			switch name {
			case "guest":
				subnotebook = shared
			case "under":
				subnotebook = emptied
			}
			made[name] = uuid.NewString()
			wantStatus(t, w.push("owner", op("note", made[name], tick(), newNote(subnotebook, nil, name)))[0], "applied")
		}

		// Deleted far ahead first, so the list is seen to go by when the
		// server took each deletion rather than by what it says.
		wantStatus(t, w.push("member", op("note", made["pushedAhead"], tick(), map[string]any{"deleted_at": future}))[0], "applied")
		wantStatus(t, w.push("member", op("note", made["pushed"], tick(), map[string]any{"deleted_at": past}))[0], "applied")
		wantStatus(t, w.push("owner", op("subnotebook", emptied, tick(), map[string]any{"deleted_at": past}))[0], "applied")
		wantStatus(t, w.push("guest", op("note", made["guest"], tick(), map[string]any{"deleted_at": past}))[0], "applied")
		tick()
		w.mustWrite("member", syncer.Write{Entity: "note", ID: made["patched"], Mode: syncer.Update, Fields: fields(map[string]any{"deleted_at": past})})
		tick()
		w.mustWrite("member", syncer.Write{Entity: "note", ID: made["patchedAhead"], Mode: syncer.Update, Fields: fields(map[string]any{"deleted_at": future})})
		// Deleted on a device five days ago, sent only now: the device's
		// time is kept as it said, and the stay counts from now.
		wantStatus(t, w.push("member", op("note", made["offline"], hlcAt(offlineAt, "away"), map[string]any{"deleted_at": offlineAt.Format(time.RFC3339Nano)}))[0], "applied")
		if got := w.rowFields("note", made["offline"])["deleted_at"]; got != offlineAt.Format(time.RFC3339Nano) {
			t.Fatalf("the offline delete is stored as %v, want the device's %s", got, offlineAt.Format(time.RFC3339Nano))
		}
		deleted := []string{made["pushed"], made["pushedAhead"], made["patched"], made["patchedAhead"], made["offline"], made["guest"], emptied}

		inTrash := func(role string) map[string]bool {
			t.Helper()
			trash, err := w.svc.Trash(ctx, w.users[role], w.ws)
			must(t, err)
			out := map[string]bool{}
			for _, r := range trash {
				out[r.ID] = true
			}
			return out
		}
		kept := func(when string) {
			t.Helper()
			listed := inTrash("owner")
			for _, id := range deleted {
				if !listed[id] {
					t.Fatalf("%s: %s is not in the trash", when, id)
				}
			}
			if !inTrash("guest")[made["guest"]] {
				t.Fatalf("%s: the guest's deletion is not in their trash", when)
			}
			n, err := w.svc.Purge(ctx)
			must(t, err)
			if n != 0 {
				t.Fatalf("%s: purged %d rows, want none", when, n)
			}
			for _, id := range append(deleted, made["under"]) {
				table := "notes"
				if id == emptied {
					table = "subnotebooks"
				}
				if w.count(table, "id = ?", id) != 1 {
					t.Fatalf("%s: %s is gone", when, id)
				}
			}
		}
		kept("just deleted")

		trash, err := w.svc.Trash(ctx, w.users["owner"], w.ws)
		must(t, err)
		var notes []string
		for _, r := range trash {
			if r.Entity == "note" {
				notes = append(notes, r.ID)
			}
		}
		if len(notes) == 0 || notes[0] != made["offline"] || notes[len(notes)-1] != made["pushedAhead"] {
			t.Fatalf("trash order %v: want the last deletion taken (%s) first and the first (%s) last", notes, made["offline"], made["pushedAhead"])
		}

		// Brought back from the trash it is live again, and stays so.
		w.push("member", op("note", made["pushed"], tick(), map[string]any{"deleted_at": nil}))
		deleted = deleted[1:]

		taken := clock
		clock = taken.Add(syncer.TrashDays*24*time.Hour - time.Minute)
		kept("a minute short of the full time")

		clock = taken.Add(syncer.TrashDays*24*time.Hour + time.Minute)
		n, err := w.svc.Purge(ctx)
		must(t, err)
		if n != int64(len(deleted)) {
			t.Fatalf("purged %d rows, want %d", n, len(deleted))
		}
		if len(inTrash("owner")) != 0 {
			t.Fatal("the trash still lists what was purged")
		}
		for _, id := range deleted {
			if w.count("notes", "id = ?", id)+w.count("subnotebooks", "id = ?", id) != 0 {
				t.Fatalf("%s survived the purge", id)
			}
		}
		if w.count("notes", "id = ?", made["under"]) != 0 {
			t.Fatal("the note in the purged subnotebook survived it")
		}
		if w.count("notes", "id = ? AND deleted_at IS NULL", made["pushed"]) != 1 {
			t.Fatal("the note brought back was purged")
		}
	})
}

// A note brought back and deleted again, with a deleted_at as old as
// before, is in the trash for its full time from the second deletion.
func TestDeletingAgainStartsTheTrashTimeAgain(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		start := time.Now().UTC().Truncate(time.Millisecond)
		clock := start
		w.svc.SetNow(func() time.Time { return clock })
		const past = "2000-01-01T00:00:00Z"
		note := w.note(w.subnotebook("Home"), "Fence").ID
		put := func(deletedAt any) {
			t.Helper()
			w.mustWrite("owner", syncer.Write{Entity: "note", ID: note, Mode: syncer.Update, Fields: fields(map[string]any{"deleted_at": deletedAt})})
		}
		clock = clock.Add(time.Second)
		put(past)
		clock = clock.Add(time.Second)
		put(nil)
		clock = clock.Add(20 * 24 * time.Hour)
		put(past)
		if got := w.rowFields("note", note)["deleted_at"]; got != past {
			t.Fatalf("deleted_at = %v, want %s", got, past)
		}
		again := clock
		for _, at := range []time.Time{again, again.Add(syncer.TrashDays*24*time.Hour - time.Minute)} {
			clock = at
			trash, err := w.svc.Trash(ctx, w.users["owner"], w.ws)
			must(t, err)
			if len(trash) != 1 || trash[0].ID != note {
				t.Fatalf("trash at %s = %+v", at, trash)
			}
			// The trash says when the server took it, which the purge goes
			// by, not the deleted_at the device sent.
			if trash[0].TrashedAt == nil || !trash[0].TrashedAt.Equal(again) {
				t.Fatalf("trashed at %v, want %s", trash[0].TrashedAt, again)
			}
			if n, err := w.svc.Purge(ctx); err != nil || n != 0 {
				t.Fatalf("purge at %s: %d, %v", at, n, err)
			}
		}
		clock = again.Add(syncer.TrashDays*24*time.Hour + time.Minute)
		if n, err := w.svc.Purge(ctx); err != nil || n != 1 {
			t.Fatalf("purge after the full time: %d, %v", n, err)
		}
	})
}

// atDay is a clock for a test of what days bring: it starts now, and day
// moves it that many days on and gives an HLC of then.
func (w *world) atDay() func(day float64) string {
	start := time.Now().UTC().Truncate(time.Millisecond)
	now := start
	w.svc.SetNow(func() time.Time { return now })
	n := 0
	return func(day float64) string {
		n++
		now = start.Add(time.Duration(day*24*float64(time.Hour)) + time.Duration(n)*time.Millisecond)
		return hlcAt(now, "a")
	}
}

// What nobody put in the trash is never taken with what is above it: a
// note in the trash stays, and is listed there, while one under it that
// a device sent later is live, and goes when that one has had its own time.
// So for a folder with a live folder or file in it.
func TestPurgeLeavesWhatHoldsLiveRows(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		for _, kind := range []string{"note", "folder", "file"} {
			t.Run(kind, func(t *testing.T) {
				w := newWorld(t, d)
				at := w.atDay()
				p := uuid.NewString()
				w.push("owner", op("subnotebook", p, at(0), newSubnotebook("House")))
				entity, in := kind, "parent_id"
				row := func(parent any) map[string]any { return newNote(p, parent, "One") }
				switch kind {
				case "folder", "file":
					entity = "folder"
					row = func(parent any) map[string]any {
						return merge(w.newFolder("owner", p, "One"), map[string]any{"parent_id": parent})
					}
				}
				top, middle, under := uuid.NewString(), uuid.NewString(), uuid.NewString()
				wantStatus(t, w.push("owner", op(entity, top, at(0), row(nil)))[0], "applied")
				wantStatus(t, w.push("owner", op(entity, middle, at(0), row(top)))[0], "applied")
				for _, id := range []string{top, middle} {
					wantStatus(t, w.push("owner", op(entity, id, at(0), deletedNow()))[0], "applied")
				}
				// The member's device was offline when they went.
				if kind == "file" {
					up, err := w.svc.CreateFile(ctx, w.users["member"], w.ws, syncer.NewFile{SubnotebookID: p, Name: "map.png", Mime: "image/png", StorageKey: "k", Size: 1}, syncer.Limits{})
					must(t, err)
					under, in = up.File.ID, "folder_id"
					wantStatus(t, w.push("member", op("file", under, at(0.1), map[string]any{in: middle}))[0], "applied")
				} else {
					late := row(middle)
					if kind == "folder" {
						late["made_by"] = w.users["member"]
					}
					wantStatus(t, w.push("member", op(entity, under, at(0), late))[0], "applied")
				}
				left := func(day float64, trashed, live int) {
					t.Helper()
					at(day)
					_, err := w.svc.Purge(ctx)
					must(t, err)
					table := entity + "s"
					if n := w.count(table, "id IN (?, ?)", top, middle); n != trashed {
						t.Fatalf("day %v: %d of the two in the trash are left, want %d", day, n, trashed)
					}
					if n := w.count(kind+"s", "id = ? AND "+in+" = ?", under, middle); n != live {
						t.Fatalf("day %v: %d of what is under them, want %d", day, n, live)
					}
					trash, err := w.svc.Trash(ctx, w.users["owner"], w.ws)
					must(t, err)
					listed := 0
					for _, r := range trash {
						if r.ID == top || r.ID == middle {
							listed++
						}
					}
					if listed != trashed {
						t.Fatalf("day %v: %d of the two are listed in the trash, want %d", day, listed, trashed)
					}
				}
				left(29, 2, 1)
				left(60, 2, 1)
				wantStatus(t, w.push("member", op(kind, under, at(60), deletedNow()))[0], "applied")
				left(89, 2, 1)
				left(91, 0, 0)
			})
		}
	})
}

// A deleted subnotebook goes with what is in it, but not while someone who had
// it on their device still writes there.
func TestPurgeLeavesASubnotebookBeingWrittenIn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		at := w.atDay()
		p, s := uuid.NewString(), uuid.NewString()
		w.push("owner", op("subnotebook", p, at(0), newSubnotebook("House")), op("note", s, at(0), newNote(p, nil, "One")), op("subnotebook", p, at(0), deletedNow()))
		wantStatus(t, w.push("member", op("note_update", uuid.NewString(), at(20), noteRow(s, edit(t, 11, "Written on the train."))))[0], "applied")
		for _, c := range []struct {
			day  float64
			left int
		}{{31, 1}, {49, 1}, {51, 0}} {
			at(c.day)
			_, err := w.svc.Purge(ctx)
			must(t, err)
			trash, err := w.svc.Trash(ctx, w.users["owner"], w.ws)
			must(t, err)
			if n := w.count("notes", "id = ?", s) + w.count("subnotebooks", "id = ?", p); n != 2*c.left || len(trash) != c.left {
				t.Fatalf("day %v: %d of the subnotebook and its note left, %d in the trash; want %d each", c.day, n, len(trash), c.left)
			}
		}
	})
}

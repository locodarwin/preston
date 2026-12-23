package syncer_test

import (
	"context"
	"errors"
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

// lockWorld is a subnotebook with a note holding a drawing, a thread
// with a comment by the member, and a note under it.
type lockWorld struct {
	subnotebook, main, note, sub, drawing, shape, thread, comment string
}

func newLockWorld(t *testing.T, w *world) lockWorld {
	t.Helper()
	l := lockWorld{subnotebook: uuid.NewString(), note: uuid.NewString(), sub: uuid.NewString(),
		drawing: uuid.NewString(), shape: uuid.NewString(), thread: uuid.NewString(), comment: uuid.NewString()}
	l.main = topNote(l.subnotebook)
	member := w.users["member"]
	for _, r := range w.push("owner", op("subnotebook", l.subnotebook, later(0), newSubnotebook("Garden")),
		op("note", l.main, later(1), newNote(l.subnotebook, nil, "Garden")),
		op("note", l.note, later(2), newNote(l.subnotebook, l.main, "Plan")),
		op("note", l.sub, later(3), newNote(l.subnotebook, l.note, "Beds"))) {
		wantStatus(t, r, "applied")
	}
	for _, r := range w.push("member",
		op("note_drawing", l.drawing, later(4), map[string]any{"note_id": l.note, "name": "Beds", "made_by": member}),
		op("drawing_shape", l.shape, later(5), shapeRow(l.note, l.drawing, "rect", nil)),
		op("note_thread", l.thread, later(6), map[string]any{"note_id": l.note, "created_by": member, "quote": "the soil"}),
		op("note_comment", l.comment, later(7), map[string]any{"note_id": l.note, "thread_id": l.thread, "author_id": member, "body": "Which soil?"})) {
		wantStatus(t, r, "applied")
	}
	return l
}

func lockOp(id, who string, n int) syncer.Op {
	return op("note", id, later(n), map[string]any{"locked_by": who, "locked_at": time.Now().UTC().Format(time.RFC3339)})
}

func unlockOp(id string, n int) syncer.Op {
	return op("note", id, later(n), map[string]any{"locked_by": nil, "locked_at": nil})
}

func wantLocked(t *testing.T, what string, res syncer.Result) {
	t.Helper()
	if res.Status != "rejected" || res.Code != syncer.LockedCode {
		t.Errorf("%s: %s (%s, code %q), want refused for the lock", what, res.Status, res.Message, res.Code)
	}
}

// While a note is locked nothing about it changes, through any op, until
// someone who may edit it unlocks it.
func TestALockedNoteRefusesChanges(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		l := newLockWorld(t, w)
		member := w.users["member"]

		// Locking names who locked it.
		wantStatus(t, w.push("member", lockOp(l.note, w.users["owner"], 10))[0], "rejected")
		wantStatus(t, w.push("member", lockOp(l.note, member, 11))[0], "applied")
		if f := w.rowFields("note", l.note); f["locked_by"] != member || f["locked_at"] == nil {
			t.Fatalf("the lock: %v", f)
		}

		gone := "2026-12-05T00:00:00Z"
		refused := map[string]syncer.Op{
			"its title":          op("note", l.note, later(12), map[string]any{"title": "Renamed"}),
			"its body":           op("note", l.note, later(12), map[string]any{"body": "New words"}),
			"its place":          op("note", l.note, later(12), map[string]any{"parent_id": l.sub}),
			"its order":          op("note", l.note, later(12), map[string]any{"sort_key": "a5"}),
			"deleting it":        op("note", l.note, later(12), map[string]any{"deleted_at": gone}),
			"typing in it":       op("note_update", uuid.NewString(), later(12), noteRow(l.note, edit(t, 90, "Typed"))),
			"a new drawing":      op("note_drawing", uuid.NewString(), later(12), map[string]any{"note_id": l.note, "made_by": member}),
			"a drawing's shape":  op("drawing_shape", l.shape, later(12), map[string]any{"text": "Moved"}),
			"a new thread":       op("note_thread", uuid.NewString(), later(12), map[string]any{"note_id": l.note, "created_by": member, "quote": ""}),
			"a reply":            op("note_comment", uuid.NewString(), later(12), map[string]any{"note_id": l.note, "thread_id": l.thread, "author_id": member, "body": "Loam"}),
			"editing a comment":  op("note_comment", l.comment, later(12), map[string]any{"body": "Which loam?"}),
			"resolving a thread": op("note_thread", l.thread, later(12), map[string]any{"resolved_at": gone}),
		}
		for what, o := range refused {
			wantLocked(t, what, w.push("member", o)[0])
		}
		// Nor through REST, whose answer says the same.
		_, _, err := w.write("owner", syncer.Write{Entity: "note", ID: l.note, Mode: syncer.Update, Fields: fields(map[string]any{"title": "Mine"})})
		var e *apperr.Error
		if !errors.As(err, &e) || e.Kind != apperr.Conflict || e.Message != syncer.LockedMessage || e.Code != syncer.LockedCode {
			t.Errorf("a REST write to a locked note: %v", err)
		}
		// Nor its files.
		_, err = w.svc.CreateAttachment(ctx, member, w.ws, syncer.NewAttachment{ID: uuid.NewString(), NoteID: l.note, Filename: "a.png", Mime: "image/png", StorageKey: "k", Size: 1})
		if !errors.As(err, &e) || e.Code != syncer.LockedCode {
			t.Errorf("an upload to a locked note: %v", err)
		}
		up, err := w.svc.CreateFile(ctx, member, w.ws, syncer.NewFile{SubnotebookID: l.subnotebook, Name: "Plan.pdf", Mime: "application/pdf", StorageKey: "k2", Size: 1}, syncer.Limits{})
		must(t, err)
		wantLocked(t, "a file from Files", w.push("member", op("note_file", syncer.PairID(l.note, up.File.ID), later(13), map[string]any{"note_id": l.note, "file_id": up.File.ID, "added_by": member}))[0])

		// A note under it may still be made under it, which leaves it as it is.
		wantStatus(t, w.push("member", op("note", uuid.NewString(), later(14), newNote(l.subnotebook, l.note, "Seeds")))[0], "applied")

		// Unlocking, then changing, goes through; so does both in one op.
		wantStatus(t, w.push("owner", unlockOp(l.note, 15))[0], "applied")
		wantStatus(t, w.push("member", op("note", l.note, later(16), map[string]any{"title": "Plans"}))[0], "applied")
		wantStatus(t, w.push("member", lockOp(l.note, member, 17))[0], "applied")
		unlockAndRename := op("note", l.note, later(18), map[string]any{"locked_by": nil, "locked_at": nil, "title": "The plan"})
		wantStatus(t, w.push("owner", unlockAndRename)[0], "applied")
		wantStatus(t, w.push("member", op("note_comment", uuid.NewString(), later(19), map[string]any{"note_id": l.note, "thread_id": l.thread, "author_id": member, "body": "Loam"}))[0], "applied")

		// The history says who locked and unlocked it, and when.
		versions, err := w.svc.NoteVersions(ctx, member, w.ws, l.note)
		must(t, err)
		var events []string
		for _, v := range versions {
			if v.Event != "" {
				events = append(events, v.Event+" by "+v.ActorName)
				if v.Body != "" {
					t.Errorf("a lock's entry holds a body: %q", v.Body)
				}
			}
		}
		if got := strings.Join(events, ", "); got != "unlocked by owner, locked by member, unlocked by owner, locked by member" {
			t.Errorf("history: %s", got)
		}
	})
}

// A note with a locked note under it is not moved or deleted, since that
// would take the locked one along; the refusal names it.
func TestALockedNoteHoldsItsParents(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		l := newLockWorld(t, w)
		deep := uuid.NewString()
		wantStatus(t, w.push("owner", op("note", deep, later(9), newNote(l.subnotebook, l.sub, "Raised beds")))[0], "applied")
		wantStatus(t, w.push("member", lockOp(deep, w.users["member"], 10))[0], "applied")
		other := uuid.NewString()
		wantStatus(t, w.push("owner", op("note", other, later(11), newNote(l.subnotebook, l.main, "Other")))[0], "applied")

		for what, o := range map[string]syncer.Op{
			"deleting its grandparent": op("note", l.note, later(12), map[string]any{"deleted_at": "2026-12-05T00:00:00Z"}),
			"moving its grandparent":   op("note", l.note, later(12), map[string]any{"parent_id": other}),
			"moving its parent":        op("note", l.sub, later(12), map[string]any{"parent_id": other}),
		} {
			res := w.push("owner", o)[0]
			wantLocked(t, what, res)
			if !strings.Contains(res.Message, `"Raised beds"`) {
				t.Errorf("%s: %q names no locked note", what, res.Message)
			}
		}
		// A change that takes nothing along goes through.
		wantStatus(t, w.push("owner", op("note", l.note, later(13), map[string]any{"title": "Plans"}))[0], "applied")
		// Once it is in the trash it holds nothing up.
		wantStatus(t, w.push("owner", unlockOp(deep, 14))[0], "applied")
		wantStatus(t, w.push("owner", op("note", deep, later(15), map[string]any{"deleted_at": "2026-12-05T00:00:00Z"}))[0], "applied")
		wantStatus(t, w.push("owner", lockOp(deep, w.users["owner"], 16))[0], "applied")
		wantStatus(t, w.push("owner", op("note", l.note, later(17), map[string]any{"parent_id": other}))[0], "applied")
	})
}

// Anyone who may edit a note may lock or unlock it; a guest as for any
// edit to a note, only in a subnotebook they are given.
func TestWhoLocksANote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		l := newLockWorld(t, w)
		guest := w.users["guest"]
		wantStatus(t, w.push("guest", lockOp(l.note, guest, 10))[0], "rejected")
		w.share(l.subnotebook, true)
		wantStatus(t, w.push("guest", lockOp(l.note, guest, 11))[0], "applied")
		wantLocked(t, "a guest's edit", w.push("guest", op("note", l.note, later(12), map[string]any{"title": "Guest's"}))[0])
		wantStatus(t, w.push("member", unlockOp(l.note, 13))[0], "applied")
		// Another subnotebook's notes are not the guest's.
		ws := uuid.NewString()
		wantStatus(t, w.push("owner", op("note", topNote(w.ws), later(14), newNote(w.membersSubnotebook(), nil, "")),
			op("note", ws, later(15), newNote(w.membersSubnotebook(), topNote(w.ws), "Policies")))[1], "applied")
		wantStatus(t, w.push("guest", lockOp(ws, guest, 16))[0], "rejected")
	})
}

// The server's own follow-ups still reach a locked note: a link in it to a
// note renamed elsewhere follows the new name.
func TestLinksInALockedNoteFollowRenames(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		l := newLockWorld(t, w)
		other := uuid.NewString()
		wantStatus(t, w.push("owner", op("note", other, later(9), newNote(l.subnotebook, l.main, "Soil")))[0], "applied")
		href := "/subnotebooks/" + l.subnotebook + "?note=" + other
		wantStatus(t, w.push("owner", op("note_update", uuid.NewString(), later(10), noteRow(l.note, edit(t, 91, "See [Soil]("+href+")."))))[0], "applied")
		wantStatus(t, w.push("member", lockOp(l.note, w.users["member"], 11))[0], "applied")
		wantStatus(t, w.push("owner", op("note", other, later(12), map[string]any{"title": "Loam"}))[0], "applied")
		if body := w.rowFields("note", l.note)["body"]; body != "See [Loam]("+href+")." {
			t.Errorf("body = %v", body)
		}
	})
}

// The server says when a note was locked, whatever time a write gives: as
// locked_by comes to name someone, under the edit's own clock, and cleared
// with the lock.
func TestTheServerTimesALock(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		l := newLockWorld(t, w)
		member, owner := w.users["member"], w.users["owner"]
		lockedAt := func() any { return w.rowFields("note", l.note)["locked_at"] }
		near := func(what string, h string) {
			t.Helper()
			s, _ := lockedAt().(string)
			at, err := time.Parse(time.RFC3339Nano, s)
			if err != nil || !at.Equal(hlcTime(h).Truncate(time.Microsecond)) {
				t.Errorf("%s: locked_at = %v, want %v", what, lockedAt(), hlcTime(h))
			}
		}
		old := "2001-01-01T00:00:00Z"
		h := later(10)
		wantStatus(t, w.push("member", op("note", l.note, h, map[string]any{"locked_by": member, "locked_at": old}))[0], "applied")
		near("a lock giving its own time", h)
		// A time alone changes nothing; nor does the same lock again.
		wantStatus(t, w.push("member", op("note", l.note, later(11), map[string]any{"locked_at": old}))[0], "applied")
		near("a time alone", h)
		wantStatus(t, w.push("member", op("note", l.note, later(12), map[string]any{"locked_by": member, "locked_at": old}))[0], "applied")
		near("the same lock again", h)
		// Someone else's lock is theirs from then.
		h = later(13)
		wantStatus(t, w.push("owner", op("note", l.note, h, map[string]any{"locked_by": owner}))[0], "applied")
		near("someone else's lock", h)
		// Unlocking clears it, whatever the write says.
		wantStatus(t, w.push("owner", op("note", l.note, later(14), map[string]any{"locked_by": nil, "locked_at": old}))[0], "applied")
		if at := lockedAt(); at != nil {
			t.Errorf("unlocked, locked_at = %v", at)
		}
		// locked_by alone is a lock, timed.
		h = later(15)
		wantStatus(t, w.push("member", op("note", l.note, h, map[string]any{"locked_by": member}))[0], "applied")
		near("locked_by alone", h)
	})
}

// A note of another notebook is missing, locked or not: a refusal never
// says whether it is locked.
func TestALockIsNoClueAcrossNotebooks(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		l := newLockWorld(t, w)
		wantStatus(t, w.push("member", lockOp(l.note, w.users["member"], 10))[0], "applied")
		outsider := uuid.NewString()
		must(t, w.st.CreateUser(ctx, sqlitedb.CreateUserParams{ID: outsider, Email: "out-" + outsider[:8] + "@example.com", Name: "Out", Now: store.Now()}))
		elsewhere := newNotebook(t, w.st)
		must(t, w.st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{NotebookID: elsewhere, UserID: outsider, Role: "owner", Now: store.Now()}))
		var said []string
		for i, note := range []string{l.note, l.sub} {
			res, _, err := w.svc.Push(ctx, outsider, elsewhere, []syncer.Op{
				op("note_thread", uuid.NewString(), later(11+i), map[string]any{"note_id": note, "created_by": outsider, "quote": ""}),
			})
			must(t, err)
			if res[0].Status != "rejected" || res[0].Code == syncer.LockedCode {
				t.Fatalf("a thread on a note of another notebook: %+v", res[0])
			}
			said = append(said, res[0].Message)
		}
		if said[0] != said[1] {
			t.Errorf("a locked note and an unlocked one answer apart: %q, %q", said[0], said[1])
		}
	})
}

// On Postgres a lock made while a change to the note is on its way holds
// that change: the change waits for it, then is refused.
func TestALockMadeMeanwhileHolds(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		if d.Dialect != db.Postgres {
			t.Skip("SQLite's writes take turns")
		}
		ctx := context.Background()
		w := newWorld(t, d)
		l := newLockWorld(t, w)
		member := w.users["member"]
		for what, change := range map[string]syncer.Op{
			"a new title":   op("note", l.note, later(20), map[string]any{"title": "Meanwhile"}),
			"a new comment": op("note_comment", uuid.NewString(), later(20), map[string]any{"note_id": l.note, "thread_id": l.thread, "author_id": member, "body": "Meanwhile"}),
			"moving it":     op("note", l.main, later(20), map[string]any{"sort_key": "a9"}),
		} {
			target := l.note
			if what == "moving it" {
				// A lock under a note being moved holds it too.
				target = l.sub
			}
			tx, err := d.BeginTx(ctx, nil)
			must(t, err)
			// As every write to a notebook does, it holds the notebook's row first.
			_, err = tx.ExecContext(ctx, "UPDATE notebooks SET change_seq = change_seq WHERE id = $1", w.ws)
			must(t, err)
			_, err = tx.ExecContext(ctx, "UPDATE notes SET locked_by = $1, locked_at = now() WHERE id = $2", member, target)
			must(t, err)
			done := make(chan syncer.Result, 1)
			go func() {
				res, _, err := w.svc.Push(ctx, member, w.ws, []syncer.Op{change})
				if err != nil {
					res = []syncer.Result{{Status: "error", Message: err.Error()}}
				}
				done <- res[0]
			}()
			// Once the change waits on the lock, or is done, the lock lands.
			var res *syncer.Result
			for deadline := time.Now().Add(10 * time.Second); res == nil && time.Now().Before(deadline); {
				var waiting int
				must(t, d.QueryRowContext(ctx, "SELECT COUNT(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()").Scan(&waiting))
				if waiting > 0 {
					break
				}
				select {
				case r := <-done:
					res = &r
				case <-time.After(10 * time.Millisecond):
				}
			}
			must(t, tx.Commit())
			if res == nil {
				r := <-done
				res = &r
			}
			wantLocked(t, what, *res)
			_, err = d.ExecContext(ctx, "UPDATE notes SET locked_by = NULL, locked_at = NULL WHERE id = $1", target)
			must(t, err)
		}
	})
}

// Locking and unlocking are kept apart from the note's versions: however
// often a note is locked, what it said before stays in its history.
func TestLocksNeverCrowdOutVersions(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		l := newLockWorld(t, w)
		member := w.users["member"]
		n := 10
		for _, body := range []string{"First", "Second", "Third"} {
			wantStatus(t, w.push("member", op("note", l.note, later(n), map[string]any{"body": body}))[0], "applied")
			n++
		}
		for range 5 {
			var ops []syncer.Op
			for range 50 {
				ops = append(ops, lockOp(l.note, member, n), unlockOp(l.note, n+1))
				n += 2
			}
			for _, res := range w.push("member", ops...) {
				wantStatus(t, res, "applied")
			}
		}
		wantStatus(t, w.push("member", op("note", l.note, later(n), map[string]any{"body": "Fourth"}))[0], "applied")
		versions, err := w.svc.NoteVersions(ctx, member, w.ws, l.note)
		must(t, err)
		var bodies []string
		events := 0
		for _, v := range versions {
			if v.Event == "" {
				bodies = append(bodies, v.Body)
			} else {
				events++
			}
		}
		if strings.Join(bodies, ",") != "Fourth,Third,Second,First" {
			t.Errorf("versions of the body: %q", bodies)
		}
		if events != 100 {
			t.Errorf("%d locks and unlocks kept, want the newest 100", events)
		}
		var stored int
		query := "SELECT COUNT(*) FROM note_versions WHERE note_id = ? AND event <> ''"
		if d.Dialect == db.Postgres {
			query = strings.Replace(query, "?", "$1", 1)
		}
		must(t, d.QueryRowContext(ctx, query, l.note).Scan(&stored))
		if stored != 100 {
			t.Errorf("%d locks and unlocks stored, want 100", stored)
		}
	})
}

// hlcTime is the time an op's clock says.
func hlcTime(h string) time.Time {
	ms := int64(0)
	for _, c := range h[:13] {
		ms = ms*10 + int64(c-'0')
	}
	return time.UnixMilli(ms).UTC()
}

package syncer_test

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func later(n int) string { return hlcAt(time.Now().Add(time.Duration(n)*time.Millisecond), "a") }

func wantRefused(t *testing.T, what string, res syncer.Result, message string) {
	t.Helper()
	if res.Status != "rejected" || !strings.Contains(res.Message, message) {
		t.Errorf("%s: %s (%s), want refused with %q", what, res.Status, res.Message, message)
	}
}

// chain makes notes each inside the one before, n of them, and returns
// their IDs from the top down.
func (w *world) chain(subnotebook string, n int) []string {
	w.t.Helper()
	ids := make([]string, n)
	for i := range ids {
		ids[i] = uuid.NewString()
		row := newNote(subnotebook, nil, fmt.Sprintf("Level %d", i+1))
		if i > 0 {
			row["parent_id"] = ids[i-1]
		}
		wantStatus(w.t, w.push("owner", op("note", ids[i], later(0), row))[0], "applied")
	}
	return ids
}

// Notes make a tree: none is in itself, however far down, nor under a note of
// another notebook.
func TestNotesMakeATree(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, elsewhere := newWorld(t, d), newWorld(t, d)
		p, other := w.subnotebook("One"), w.subnotebook("Two")
		tree := w.chain(p, 4)
		stray, theirs := uuid.NewString(), elsewhere.chain(elsewhere.subnotebook("Theirs"), 1)[0]
		wantStatus(t, w.push("owner", op("note", stray, later(0), newNote(other, nil, "Elsewhere")))[0], "applied")

		into := func(n int, id string, parent any) syncer.Result {
			return w.push("owner", op("note", id, later(n), map[string]any{"parent_id": parent}))[0]
		}
		wantRefused(t, "a note in itself", into(5, tree[0], tree[0]), "cannot go inside its own")
		wantRefused(t, "a note in one it holds", into(5, tree[0], tree[1]), "cannot go inside its own")
		wantRefused(t, "a note deep in itself", into(5, tree[0], tree[3]), "cannot go inside its own")
		// One made in itself is made at the top.
		self := uuid.NewString()
		wantStatus(t, w.push("owner", op("note", self, later(5), newNote(p, self, "Ouroboros")))[0], "applied")
		if got := w.rowFields("note", self); got["parent_id"] != nil || got["subnotebook_id"] != p {
			t.Errorf("a note made in itself: %v", got)
		}
		missing := into(5, tree[0], uuid.NewString())
		wantRefused(t, "a note in none", missing, "does not exist")
		if res := into(5, tree[0], theirs); res.Status != "rejected" || res.Message != missing.Message {
			t.Errorf("a note of another notebook answers %q, a missing one %q", res.Message, missing.Message)
		}
		// A note under another goes nowhere by its subnotebook alone: it is where
		// that one is.
		wantStatus(t, w.push("owner", op("note", tree[1], later(5), map[string]any{"subnotebook_id": other}))[0], "applied")
		// Nothing moved.
		for i, id := range tree {
			want := any(nil)
			if i > 0 {
				want = tree[i-1]
			}
			if got := w.rowFields("note", id); got["parent_id"] != want || got["subnotebook_id"] != p {
				t.Errorf("level %d: %v", i+1, got)
			}
		}
		// Moves that keep a tree go through: up, down and to the top.
		wantStatus(t, into(6, tree[3], tree[0]), "applied")
		wantStatus(t, into(7, tree[1], tree[3]), "applied")
		wantStatus(t, into(8, tree[2], nil), "applied")
		// A swap in one push, in the order that keeps a tree at every step.
		for _, res := range w.push("owner",
			op("note", tree[1], later(9), map[string]any{"parent_id": nil}),
			op("note", tree[0], later(9), map[string]any{"parent_id": tree[1]}),
		) {
			wantStatus(t, res, "applied")
		}
		// Under a note of another subnotebook it goes there, with all it holds.
		wantStatus(t, into(10, tree[1], stray), "applied")
		for _, id := range tree {
			if got := w.rowFields("note", id)["subnotebook_id"]; got != map[bool]string{true: p, false: other}[id == tree[2]] {
				t.Errorf("%s is in %v", id, got)
			}
		}
		checkTree(t, w)
	})
}

// 64 levels under the first at most, whether a note is made, moved with what it holds,
// or brought back from the trash.
func TestNotesGoSixtyFourDeep(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.subnotebook("One")
		tree := w.chain(p, 65)
		move := func(n int, id string, fields map[string]any) syncer.Result {
			return w.push("owner", op("note", id, later(n), fields))[0]
		}
		if _, _, err := w.write("owner", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(newNote(p, tree[64], "Too deep"))}); err == nil || !strings.Contains(err.Error(), "64 deep") {
			t.Errorf("a note past the depth: %v", err)
		}

		// Two levels move under the last but two, not under the last but one.
		pair := w.chain(p, 2)
		wantRefused(t, "two levels past the depth", move(2, pair[0], map[string]any{"parent_id": tree[63]}), "has others under it")
		wantStatus(t, move(3, pair[0], map[string]any{"parent_id": tree[62]}), "applied")
		// A lone one goes under the last but one.
		lone := w.chain(p, 1)[0]
		wantStatus(t, move(3, lone, map[string]any{"parent_id": tree[63]}), "applied")

		// What is in the trash takes room too, so that it can come back where
		// it was.
		wantStatus(t, move(4, pair[1], deletedNow()), "applied")
		wantRefused(t, "one that holds another in the trash", move(5, pair[0], map[string]any{"parent_id": tree[63]}), "64 deep")
		wantStatus(t, move(6, pair[1], map[string]any{"deleted_at": nil}), "applied")
		// An edit that moves nothing is not asked about the tree.
		wantStatus(t, move(8, tree[64], map[string]any{"title": "Deepest"}), "applied")
		checkTree(t, w)
	})
}

// Moves at once never put two notes or folders inside each other:
// of two that would, one is refused (on Postgres, where pushes run side by
// side).
func TestMovesAtOnceKeepATree(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p := w.subnotebook("One")
		main := w.mainNote(p)
		for entity, row := range map[string]map[string]any{
			"note":   newNote(p, main, "Crossing"),
			"folder": w.newFolder("owner", p, "Crossing"),
		} {
			for round := range 8 {
				a, b := uuid.NewString(), uuid.NewString()
				for _, res := range w.push("owner", op(entity, a, later(0), row), op(entity, b, later(0), row)) {
					wantStatus(t, res, "applied")
				}
				moves := []syncer.Op{
					op(entity, a, later(5), map[string]any{"parent_id": b}),
					op(entity, b, later(5), map[string]any{"parent_id": a}),
				}
				results := make([]syncer.Result, 2)
				errs := make([]error, 2)
				var wg sync.WaitGroup
				for i := range moves {
					wg.Go(func() {
						res, _, err := w.svc.Push(ctx, w.users["member"], w.ws, moves[i:i+1])
						if errs[i] = err; err == nil {
							results[i] = res[0]
						}
					})
				}
				wg.Wait()
				applied := 0
				for i, res := range results {
					must(t, errs[i])
					if res.Status == "applied" {
						applied++
					} else {
						wantRefused(t, "the second move of a "+entity, res, "cannot go inside")
					}
				}
				if applied != 1 {
					t.Fatalf("%s, round %d: %d of two crossing moves went through", entity, round, applied)
				}
			}
		}
		checkTree(t, w)
	})
}

// Deleting a note leaves those in it as they are, so bringing it back
// brings back the lot; its subnotebook's guests work on it as members do.
func TestADeletedNoteKeepsWhatItHolds(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.subnotebook("One")
		w.share(p, true)
		tree := w.chain(p, 3)
		wantStatus(t, w.push("guest", op("note", tree[0], later(1), map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}))[0], "applied")
		for _, id := range tree[1:] {
			if w.rowFields("note", id)["deleted_at"] != nil {
				t.Fatal("deleting a note deleted what it holds")
			}
		}
		wantStatus(t, w.push("guest", op("note", tree[0], later(2), map[string]any{"deleted_at": nil}))[0], "applied")
		if got := w.rowFields("note", tree[2]); got["parent_id"] != tree[1] {
			t.Fatalf("the deepest: %v", got)
		}
	})
}

// A subnotebook's language is a BCP 47 tag, or empty.
func TestASubnotebooksLanguageIsATag(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.subnotebook("One")
		n := 0
		set := func(tag string) syncer.Result {
			n++
			return w.push("owner", op("subnotebook", p, later(n), map[string]any{"language": tag}))[0]
		}
		for _, tag := range []string{"", "en", "en-US", "en-GB", "pt-BR", "zh-Hant-TW", "es-419", "sr-Latn"} {
			wantStatus(t, set(tag), "applied")
		}
		for _, tag := range []string{"en_US", "e", "-", "en-", "en US", "en-US; x", "<script>", "français"} {
			if res := set(tag); res.Status != "rejected" {
				t.Errorf("the language %q was %s", tag, res.Status)
			}
		}
	})
}

func TestTrashAndPurge(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p, note := w.subnotebook("Home"), uuid.NewString()
		w.all("owner", op("note", note, later(1), newNote(p, nil, "Paint")), op("note", note, later(4), deletedNow()))
		trash, err := w.svc.Trash(ctx, w.users["owner"], w.ws)
		must(t, err)
		if len(trash) != 1 || trash[0].ID != note {
			t.Fatalf("trash = %+v", trash)
		}
		w.all("owner", op("note", note, later(5), map[string]any{"deleted_at": nil}))

		// Purge removes only what has been in the trash long enough, by the
		// server's clock.
		gone := uuid.NewString()
		w.all("owner", op("note", gone, later(6), merge(newNote(p, nil, "Old"), deletedNow())))
		if n, err := w.svc.Purge(ctx); err != nil || n != 0 {
			t.Fatalf("purged %d rows (%v) at once, want none", n, err)
		}
		w.svc.SetNow(func() time.Time { return time.Now().Add((syncer.TrashDays*24 + 1) * time.Hour).UTC() })
		n, err := w.svc.Purge(ctx)
		must(t, err)
		if n != 1 {
			t.Fatalf("purged %d rows, want 1", n)
		}
		snap, _ := w.svc.Bootstrap(ctx, w.users["owner"], w.ws)
		if got := counts(snap.Rows); got["subnotebook"] != 1 || got["note"] != 1 {
			t.Fatalf("after purge %v, want the subnotebook and the restored note", got)
		}
	})
}

func TestStorageKeysIncludePictures(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p := w.subnotebook("One")
		note := topNote(p)
		wantStatus(t, w.push("owner", op("note", note, later(1), newNote(p, nil, "Has a file")))[0], "applied")
		if _, err := w.svc.CreateAttachment(ctx, w.users["owner"], w.ws, syncer.NewAttachment{
			ID: uuid.NewString(), NoteID: note, Filename: "a.txt", Mime: "text/plain", StorageKey: "file-key", Size: 1,
		}); err != nil {
			t.Fatal(err)
		}
		must(t, w.st.SetUserAvatar(ctx, sqlitedb.SetUserAvatarParams{
			ID: w.users["member"], Avatar: sql.NullString{String: "picture-key", Valid: true}, Now: store.Now(),
		}))
		keys, err := w.svc.StorageKeys(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(keys) != 2 || !keys["file-key"] || !keys["picture-key"] {
			t.Fatalf("StorageKeys = %v", keys)
		}
	})
}

// A guest sees the names of members and of guests they share a subnotebook with in
// a note's versions, and "Someone", without an ID, for a guest they share none
// with.
func TestGuestsSeeNames(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p, other, note := w.subnotebook("Shared"), w.subnotebook("Other"), uuid.NewString()
		w.joins("second", "guest")
		w.share(p, true)
		w.gives("second", p, "editor")
		w.all("owner", op("note", note, later(1), newNote(p, nil, "Paint")), op("note", note, later(2), map[string]any{"body": "Red."}))
		w.all("guest", op("note", note, later(3), map[string]any{"body": "Blue."}))
		w.all("second", op("note", note, later(4), map[string]any{"body": "Green."}))
		named := func(role, want string) {
			t.Helper()
			versions, err := w.svc.NoteVersions(ctx, w.users[role], w.ws, note)
			must(t, err)
			names := map[string]string{}
			for _, v := range versions {
				names[v.Body] = v.ActorName + " " + v.ActorID
			}
			secondID := w.users["second"]
			if want == syncer.Someone {
				secondID = "" // left out with their name
			}
			if names["Red."] != "owner "+w.users["owner"] || names["Blue."] != "guest "+w.users["guest"] || names["Green."] != want+" "+secondID {
				t.Errorf("the versions the %s sees are by %v, want the second guest as %q", role, names, want)
			}
		}
		named("guest", "second")

		// Moved to another subnotebook, they share none with the first guest.
		w.gives("second", p, "")
		w.gives("second", other, "editor")
		named("guest", syncer.Someone)
		named("member", "second")
	})
}

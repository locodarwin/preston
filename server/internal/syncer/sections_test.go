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

// chain makes sections each inside the one before, n of them, and returns
// their IDs from the top down.
func (w *world) chain(project string, n int) []string {
	w.t.Helper()
	ids := make([]string, n)
	for i := range ids {
		ids[i] = uuid.NewString()
		row := newSection(project, fmt.Sprintf("Level %d", i+1))
		if i > 0 {
			row["parent_id"] = ids[i-1]
		}
		wantStatus(w.t, w.push("owner", op("section", ids[i], later(0), row))[0], "applied")
	}
	return ids
}

// Sections make a tree: none is in itself, however far down, nor in a
// section of another project or library.
func TestSectionsMakeATree(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w, elsewhere := newWorld(t, d), newWorld(t, d)
		p, other := w.project("One"), w.project("Two")
		tree := w.chain(p, 4)
		stray, theirs := uuid.NewString(), elsewhere.chain(elsewhere.project("Theirs"), 1)[0]
		wantStatus(t, w.push("owner", op("section", stray, later(0), newSection(other, "Elsewhere")))[0], "applied")

		into := func(n int, id string, parent any) syncer.Result {
			return w.push("owner", op("section", id, later(n), map[string]any{"parent_id": parent}))[0]
		}
		wantRefused(t, "a section in itself", into(5, tree[0], tree[0]), "cannot go inside itself")
		wantRefused(t, "a section in one it holds", into(5, tree[0], tree[1]), "cannot go inside itself")
		wantRefused(t, "a section deep in itself", into(5, tree[0], tree[3]), "cannot go inside itself")
		wantRefused(t, "a section in another project's", into(5, tree[0], stray), "same project")
		wantRefused(t, "a new section in another project's", w.push("owner", op("section", uuid.NewString(), later(5), sectionIn(other, tree[0], "Stray")))[0], "same project")
		wantRefused(t, "a new section made in itself", func() syncer.Result {
			id := uuid.NewString()
			return w.push("owner", op("section", id, later(5), sectionIn(p, id, "Ouroboros")))[0]
		}(), "")
		missing := into(5, tree[0], uuid.NewString())
		wantRefused(t, "a section in none", missing, "does not exist")
		if res := into(5, tree[0], theirs); res.Status != "rejected" || res.Message != missing.Message {
			t.Errorf("a section of another library answers %q, a missing one %q", res.Message, missing.Message)
		}
		// Its project is fixed, so its tree is in one project.
		wantRefused(t, "a section moved to another project", w.push("owner", op("section", tree[0], later(5), map[string]any{"project_id": other}))[0], "cannot be changed")
		// Nothing moved.
		for i, id := range tree {
			want := any(nil)
			if i > 0 {
				want = tree[i-1]
			}
			if got := w.rowFields("section", id); got["parent_id"] != want || got["project_id"] != p {
				t.Errorf("level %d: %v", i+1, got)
			}
		}
		// Moves that keep a tree go through: up, down and to the top.
		wantStatus(t, into(6, tree[3], tree[0]), "applied")
		wantStatus(t, into(7, tree[1], tree[3]), "applied")
		wantStatus(t, into(8, tree[2], nil), "applied")
		// A swap in one push, in the order that keeps a tree at every step.
		for _, res := range w.push("owner",
			op("section", tree[1], later(9), map[string]any{"parent_id": nil}),
			op("section", tree[0], later(9), map[string]any{"parent_id": tree[1]}),
		) {
			wantStatus(t, res, "applied")
		}
		checkTree(t, w)
	})
}

// Six levels at most, whether a section is made, moved with what it holds,
// or brought back from the trash.
func TestSectionsGoSixDeep(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.project("One")
		tree := w.chain(p, 6)
		move := func(n int, id string, fields map[string]any) syncer.Result {
			return w.push("owner", op("section", id, later(n), fields))[0]
		}
		if _, _, err := w.write("owner", syncer.Write{Entity: "section", Mode: syncer.Create, Fields: fields(sectionIn(p, tree[5], "Level 7"))}); err == nil || !strings.Contains(err.Error(), "6 deep") {
			t.Errorf("a seventh level: %v", err)
		}

		// Two levels move under the fourth, not under the fifth.
		pair := w.chain(p, 2)
		wantRefused(t, "two levels under the fifth", move(2, pair[0], map[string]any{"parent_id": tree[4]}), "this one holds others")
		wantStatus(t, move(3, pair[0], map[string]any{"parent_id": tree[3]}), "applied")
		// A lone one goes under the fifth.
		lone := w.chain(p, 1)[0]
		wantStatus(t, move(3, lone, map[string]any{"parent_id": tree[4]}), "applied")

		// What is in the trash takes no room, but is held to the depth when
		// it comes back.
		gone := map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}
		wantStatus(t, move(4, pair[1], gone), "applied")
		wantStatus(t, move(5, pair[0], map[string]any{"parent_id": tree[4]}), "applied")
		wantRefused(t, "a restore to a seventh level", move(6, pair[1], map[string]any{"deleted_at": nil}), "6 deep")
		if got := w.rowFields("section", pair[1]); got["deleted_at"] == nil {
			t.Error("the refused restore came back")
		}
		// Brought back and moved in one write, it fits.
		wantStatus(t, move(7, pair[1], map[string]any{"deleted_at": nil, "parent_id": tree[0]}), "applied")
		// An edit that moves nothing is not asked about the tree.
		wantStatus(t, move(8, tree[5], map[string]any{"title": "Deepest"}), "applied")
		checkTree(t, w)
	})
}

// Moves at once never put two sections, pages or folders inside each other:
// of two that would, one is refused (on Postgres, where pushes run side by
// side).
func TestMovesAtOnceKeepATree(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p := w.project("One")
		main := w.mainPage(p)
		for entity, row := range map[string]map[string]any{
			"section": newSection(p, "Crossing"),
			"page":    newPage(p, main, "Crossing"),
			"folder":  w.newFolder("owner", p, "Crossing"),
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

// Deleting a section leaves those in it as they are, so bringing it back
// brings back the lot; its project's guests work on it as members do.
func TestADeletedSectionKeepsWhatItHolds(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.project("One")
		w.share(p, true)
		tree := w.chain(p, 3)
		wantStatus(t, w.push("guest", op("section", tree[0], later(1), map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}))[0], "applied")
		for _, id := range tree[1:] {
			if w.rowFields("section", id)["deleted_at"] != nil {
				t.Fatal("deleting a section deleted what it holds")
			}
		}
		wantStatus(t, w.push("guest", op("section", tree[0], later(2), map[string]any{"deleted_at": nil}))[0], "applied")
		if got := w.rowFields("section", tree[2]); got["parent_id"] != tree[1] {
			t.Fatalf("the deepest: %v", got)
		}
	})
}

// A project's language is a BCP 47 tag, or empty.
func TestAProjectsLanguageIsATag(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.project("One")
		n := 0
		set := func(tag string) syncer.Result {
			n++
			return w.push("owner", op("project", p, later(n), map[string]any{"language": tag}))[0]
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

// Purging a series leaves its projects, in none.
func TestPurgingASeriesLeavesItsProjects(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		series, p := uuid.NewString(), uuid.NewString()
		w.push("owner", op("series", series, later(0), newSeries("Saga")),
			op("project", p, later(1), merge(newProject("One"), map[string]any{"series_id": series})),
			op("series", series, later(2), map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)}))
		w.svc.SetNow(func() time.Time { return time.Now().Add((syncer.TrashDays*24 + 1) * time.Hour).UTC() })
		if n, err := w.svc.Purge(ctx); err != nil || n != 1 {
			t.Fatalf("purged %d, %v", n, err)
		}
		if got := w.rowFields("project", p); got["series_id"] != nil || got["name"] != "One" {
			t.Fatalf("the project: %v", got)
		}
	})
}

func TestActivityTrashAndPurge(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p, section := uuid.NewString(), uuid.NewString()
		w.push("owner", op("project", p, later(0), newProject("Home")), op("section", section, later(1), newSection(p, "Paint")))
		w.push("member", op("section", section, later(2), map[string]any{"title": "Paint the fence", "synopsis": "By Friday"}))
		w.push("member", op("section", section, later(3), map[string]any{"sort_key": "b00"}))    // not news
		w.push("member", op("section", section, later(3), map[string]any{"body": "Two coats."})) // its versions are
		deleted := time.Now().UTC().Format(time.RFC3339Nano)
		w.push("owner", op("section", section, later(4), map[string]any{"deleted_at": deleted}))

		trash, err := w.svc.Trash(ctx, w.users["owner"], w.ws)
		must(t, err)
		if len(trash) != 1 || trash[0].ID != section {
			t.Fatalf("trash = %+v", trash)
		}
		w.push("owner", op("section", section, later(5), map[string]any{"deleted_at": nil}))

		events, err := w.svc.Activity(ctx, w.users["member"], w.ws, section)
		must(t, err)
		var kinds []string
		for _, e := range events {
			kinds = append(kinds, e.Kind)
		}
		want := []string{"restored", "deleted", "changed", "created"}
		if len(kinds) != len(want) {
			t.Fatalf("activity kinds = %v, want %v", kinds, want)
		}
		for i := range want {
			if kinds[i] != want[i] {
				t.Fatalf("activity kinds = %v, want %v", kinds, want)
			}
		}
		for _, e := range events {
			if _, ok := e.Fields["body"]; ok {
				t.Errorf("the history holds the text: %+v", e)
			}
		}
		if events[2].ActorName != "member" || events[2].Fields["title"] != "Paint the fence" {
			t.Fatalf("change event = %+v", events[2])
		}

		// Purge removes only what has been in the trash long enough, by the
		// server's clock.
		gone := uuid.NewString()
		w.push("owner", op("section", gone, later(6), merge(newSection(p, "Old"), map[string]any{"deleted_at": time.Now().UTC().Format(time.RFC3339Nano)})))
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
		if got := counts(snap.Rows); got["project"] != 1 || got["section"] != 1 {
			t.Fatalf("after purge %v, want the project and the restored section", got)
		}
	})
}

func TestStorageKeysIncludePictures(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p := w.project("One")
		page := topPage(p)
		wantStatus(t, w.push("owner", op("page", page, later(1), newPage(p, nil, "Has a file")))[0], "applied")
		if _, err := w.svc.CreateAttachment(ctx, w.users["owner"], w.ws, syncer.NewAttachment{
			ID: uuid.NewString(), PageID: page, Filename: "a.txt", Mime: "text/plain", StorageKey: "file-key", Size: 1,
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

// A guest sees the names of members and of guests they share a project
// with in a section's history and its versions, and "Someone", without an
// ID, for a guest they share none with.
func TestGuestsSeeNames(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p, other, section := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.push("owner", op("project", p, later(0), newProject("Shared")), op("section", section, later(1), newSection(p, "Paint")), bibleOf(p, later(1)),
			op("project", other, later(2), newProject("Other")))
		w.share(p, true)
		w.push("guest", op("section", section, later(3), map[string]any{"title": "Paint it blue"}))

		// A second guest works on the section while they have the project.
		now := store.Now()
		second := uuid.NewString()
		must(t, w.st.CreateUser(ctx, sqlitedb.CreateUserParams{ID: second, Email: "second-" + second[:8] + "@example.com", Name: "second", Now: now}))
		must(t, w.st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{LibraryID: w.ws, UserID: second, Role: "guest", Now: now}))
		err := w.st.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: p, UserID: second, Role: "co_author", Now: now})
		must(t, err)
		_, _, err = w.svc.Push(ctx, second, w.ws, []syncer.Op{op("section", section, later(4), map[string]any{"title": "Paint it green", "body": "Green."})})
		must(t, err)
		named := func(want string) {
			t.Helper()
			events, err := w.svc.Activity(ctx, w.users["guest"], w.ws, section)
			must(t, err)
			versions, err := w.svc.SectionVersions(ctx, w.users["guest"], w.ws, section)
			must(t, err)
			names := map[string]string{}
			for _, e := range events {
				names[e.ActorID] = e.ActorName
			}
			// Someone's ID is left out of history with their name.
			secondID := second
			if want == syncer.Someone {
				secondID = ""
				if _, ok := names[second]; ok {
					t.Errorf("history names the hidden guest by their ID: %v", names)
				}
			}
			if len(versions) != 1 || versions[0].ActorName != want || versions[0].ActorID != secondID {
				t.Errorf("the versions the guest sees: %+v, want one by %q", versions, want)
			}
			if names[w.users["owner"]] != "owner" || names[w.users["guest"]] != "guest" || names[secondID] != want {
				t.Errorf("names the guest sees = %v, want the second guest as %q", names, want)
			}
		}
		named("second")

		// Moved to another project, they share none with the first guest.
		_, err = w.st.DeleteProjectPerson(ctx, sqlitedb.DeleteProjectPersonParams{ProjectID: p, UserID: second})
		must(t, err)
		err = w.st.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: other, UserID: second, Role: "co_author", Now: now})
		must(t, err)
		named(syncer.Someone)

		events, err := w.svc.Activity(ctx, w.users["member"], w.ws, section)
		must(t, err)
		for _, e := range events {
			if e.ActorName == syncer.Someone {
				t.Errorf("a member sees %+v", e)
			}
		}
	})
}

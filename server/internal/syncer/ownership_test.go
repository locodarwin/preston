package syncer_test

import (
	"context"
	"encoding/json"
	"maps"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// house is a library with a book that its member "author" owns, with
// something of every kind in it, beside another that "owner" does.
type house struct {
	*world
	book, other, series                             string
	chapter, scene, picture, version                string
	bible, page, under, attachment, thread, notes   string
	link, jot, drawing, shape, folder, word, linked string
	told                                            []syncer.HandedOver
}

const secret = "Lanternfish"

func (w *world) join(role string, as string) {
	ctx, now := context.Background(), store.Now()
	id := uuid.NewString()
	must(w.t, w.st.CreateUser(ctx, sqlitedb.CreateUserParams{ID: id, Email: role + "-" + id[:8] + "@example.com", Name: role, Now: now}))
	must(w.t, w.st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{LibraryID: w.ws, UserID: id, Role: as, Now: now}))
	w.users[role] = id
	personal := "own-" + id
	must(w.t, w.st.CreateLibrary(ctx, sqlitedb.CreateLibraryParams{ID: personal, Name: "My Writing Projects", Slug: personal, IsPersonal: true, Now: now}))
	must(w.t, w.st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{LibraryID: personal, UserID: id, Role: "owner", Now: now}))
}

func (w *world) personal(role string) string { return "own-" + w.users[role] }

// in is the same people looking at another library.
func (w *world) in(library string) *world {
	c := *w
	c.ws = library
	return &c
}

func newHouse(t *testing.T, d *db.DB) *house {
	t.Helper()
	ctx := context.Background()
	h := &house{world: newWorld(t, d)}
	h.svc.SetHandOverNotice(func(_ context.Context, _ store.Queries, o syncer.HandedOver) error {
		h.told = append(h.told, o)
		return nil
	})
	h.join("admin", "admin")
	h.join("author", "member")
	h.join("co", "member")
	for _, id := range []*string{&h.book, &h.other, &h.series, &h.chapter, &h.scene, &h.page, &h.under, &h.thread, &h.jot, &h.drawing, &h.shape, &h.folder} {
		*id = uuid.NewString()
	}
	h.bible, h.notes = syncer.SpaceID(h.book, "bible"), syncer.SpaceID(h.book, "notes")
	author := h.users["author"]
	h.all("owner", op("project", h.other, later(0), newProject("The other")))
	h.all("author",
		op("series", h.series, later(0), newSeries("The tides")),
		op("project", h.book, later(0), merge(newProject(secret), map[string]any{"series_id": h.series, "series_number": "2"})),
		op("section", h.chapter, later(0), merge(newSection(h.book, secret+" one"), map[string]any{"kind": "chapter"})),
		op("folder", h.folder, later(0), merge(h.newFolder("author", h.book, "Maps "+secret), map[string]any{})),
	)
	h.picture, h.version = fileOf(t)(h.svc.CreateFile(ctx, author, h.ws,
		syncer.NewFile{ProjectID: h.book, FolderID: h.folder, Name: "coast.png", Mime: "image/png", StorageKey: "bytes-1", Size: 4000}, syncer.Limits{}))
	at := "![Coast](/api/v1/libraries/" + h.ws + "/file-versions/" + h.version + "/file)"
	h.all("author",
		op("section", h.scene, later(1), sectionIn(h.book, h.chapter, "Arrival")),
		op("section_update", uuid.NewString(), later(1), sectionRow(h.scene, edit(t, 7, "The "+secret+" sank.\n\n"+at))),
		bibleOf(h.book, later(1)),
		op("page", h.page, later(1), newPage(h.book, nil, "Korrin "+secret)),
		op("page", h.under, later(2), merge(newPage(h.book, h.page, "Her brother"), map[string]any{
			"body": "See [Korrin](/projects/" + h.book + "?tab=bible&page=" + h.page + ")."})),
		op("page_field", syncer.PageFieldID(h.page, "character-home"), later(2), fieldOn(h.page, "character-home", "Home", "short_text", secret)),
		op("page_drawing", h.drawing, later(3), map[string]any{"page_id": h.page, "name": secret, "made_by": author}),
		op("drawing_shape", h.shape, later(4), shapeRow(h.page, h.drawing, "rect", map[string]any{"text": secret})),
		op("space", h.notes, later(1), newSpace("notes", h.book, nil)),
		op("page", uuid.NewString(), later(2), pageIn(h.notes, nil, "Todo "+secret)),
	)
	a, err := h.svc.CreateAttachment(ctx, author, h.ws, syncer.NewAttachment{ID: uuid.NewString(), PageID: h.page, Filename: secret + ".jpg", Mime: "image/jpeg", StorageKey: "bytes-2", Size: 500})
	must(t, err)
	h.attachment = a.ID
	h.link = pairID(h.bible, h.other)
	h.linked = pairID(h.page, h.picture)
	h.word = syncer.WordID(h.ws, h.book, secret)
	h.all("author",
		op("page_file", h.linked, later(4), map[string]any{"page_id": h.page, "file_id": h.picture, "added_by": author, "deleted_at": nil}),
		op("dictionary_word", h.word, later(4), wordIn("project_id", h.book, secret, false)),
	)
	h.all("co", threadOn(h.users["co"], h.page, h.thread, uuid.NewString(), "Why a "+secret+"?", later(5))...)
	h.all("co", op("jot", h.jot, later(5), jotOf(h.users["co"], h.book, "Ask about it")))
	h.all("owner", op("space_link", h.link, later(5), map[string]any{"space_id": h.bible, "project_id": h.other, "series_id": nil, "deleted_at": nil}))
	return h
}

func (h *house) private(keep ...string) {
	h.t.Helper()
	ids := []string{}
	for _, role := range keep {
		ids = append(ids, h.users[role])
	}
	must(h.t, h.svc.SetPrivate(context.Background(), h.users["author"], h.ws, h.book, true, ids))
}

func (h *house) leaves(role string) {
	h.t.Helper()
	ctx := context.Background()
	must(h.t, h.st.DeleteMembership(ctx, sqlitedb.DeleteMembershipParams{LibraryID: h.ws, UserID: h.users[role]}))
	must(h.t, h.st.DeleteMemberProjectAccess(ctx, sqlitedb.DeleteMemberProjectAccessParams{LibraryID: h.ws, UserID: h.users[role]}))
}

// holds is all that a library's rows say, as one of its people sees them.
func (w *world) holds(role string) string {
	raw, err := json.Marshal(w.sees(role))
	must(w.t, err)
	return string(raw)
}

// ownerOf is whose a project is and the library it is in.
func (w *world) ownerOf(project string) (owner, library string, private bool) {
	w.t.Helper()
	p, err := w.st.GetProject(context.Background(), project)
	must(w.t, err)
	return p.OwnerID.String, p.LibraryID, p.Private
}

// tables with a column naming their library, which each row of a project's
// must agree on, and how a row of each is a project's.
var projectRows = map[string]string{
	"sections": "project_id = ?", "spaces": "project_id = ?", "folders": "project_id = ?", "files": "project_id = ?", "dictionary_words": "project_id = ?", "drafts": "project_id = ?",
	"section_updates": inSections, "pages": "space_id IN (SELECT id FROM spaces WHERE project_id = ?)",
	"page_updates": inPages, "page_fields": inPages, "page_threads": inPages, "page_comments": inPages, "page_attachments": inPages,
	"page_files": inPages, "page_drawings": inPages, "drawing_shapes": inPages,
	"file_versions": "file_id IN (SELECT id FROM files WHERE project_id = ?)",
}

const (
	inSections = "section_id IN (SELECT id FROM sections WHERE project_id = ?)"
	inPages    = "page_id IN (SELECT p.id FROM pages p JOIN spaces s ON s.id = p.space_id WHERE s.project_id = ?)"
)

// A book made private is gone for everyone in the library but its owner,
// whom they kept, and its guests: rows, changes and what others' rows said
// of it. Opened again it is there for all.
func TestAPrivateBookIsGoneForEveryoneElse(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		h := newHouse(t, d)
		must(t, h.st.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: h.book, UserID: h.users["guest"], Role: "commenter", Now: store.Now()}))

		for _, role := range []string{"owner", "admin", "co", "guest"} {
			if err := h.svc.SetPrivate(ctx, h.users[role], h.ws, h.book, true, nil); apperr.KindOf(err) != apperr.Forbidden {
				t.Errorf("the library's %s made it private: %v", role, err)
			}
		}
		if err := h.svc.SetPrivate(ctx, h.users["author"], h.ws, h.book, true, []string{h.users["guest"]}); apperr.KindOf(err) != apperr.Invalid {
			t.Errorf("keeping a guest as a co-author: %v", err)
		}
		lose, err := h.svc.WouldLose(ctx, h.users["author"], h.ws, h.book)
		must(t, err)
		worked := map[string]bool{}
		for _, l := range lose {
			worked[l.UserID] = l.Worked
		}
		if want := map[string]bool{h.users["owner"]: false, h.users["admin"]: false, h.users["member"]: false, h.users["co"]: true}; !maps.Equal(worked, want) {
			t.Errorf("they would lose it: %v, want %v", worked, want)
		}

		start := h.seq()
		h.private("co")
		for _, role := range []string{"owner", "admin", "member"} {
			if got := h.pulled(role, start); got != "reset" {
				t.Errorf("%s's device is not told to let go: %s", role, got)
			}
			if got := h.holds(role); strings.Contains(got, secret) || strings.Contains(got, h.book) || strings.Contains(got, h.bible) {
				t.Errorf("%s still holds something of it: %s", role, got)
			}
			res := h.push(role, op("section", h.scene, later(9), map[string]any{"title": "Mine"}))
			if res[0].Status != "rejected" || res[0].Code != syncer.NotAllowedCode {
				t.Errorf("%s changes a scene in it: %+v", role, res[0])
			}
		}
		// Nor does the log keep what others could still read in it.
		if n := h.count("change_log", "entity_id = ?", h.link); n != 0 {
			t.Errorf("the change log has %d lines about a link to its bible", n)
		}
		for _, role := range []string{"author", "co"} {
			if _, ok := h.sees(role)[h.scene]; !ok {
				t.Errorf("%s lost the book", role)
			}
		}
		guest := h.sees("guest")
		if _, ok := guest[h.scene]; !ok || guest[h.page] != nil {
			t.Errorf("the commenter sees the scene: %v, the bible page: %v", guest[h.scene] != nil, guest[h.page] != nil)
		}
		// Nobody can use its bible in another book now, its owner neither.
		if res := h.push("author", op("space_link", h.link, later(10), map[string]any{"space_id": h.bible, "project_id": h.other, "series_id": nil, "deleted_at": nil})); res[0].Status != "rejected" {
			t.Errorf("a link to a private bible: %+v", res[0])
		}
		books, bytes, err := h.svc.PrivateUse(ctx, h.users["admin"], h.ws)
		if err != nil || books != 1 || bytes < 4500 {
			t.Errorf("private books: %d, %d bytes, %v", books, bytes, err)
		}
		if _, _, err := h.svc.PrivateUse(ctx, h.users["member"], h.ws); apperr.KindOf(err) != apperr.Forbidden {
			t.Errorf("a member asks what private books take: %v", err)
		}

		// Whoever leaves the book without leaving the library is not brought
		// back by its being opened and closed again.
		must(t, h.svc.SetPrivate(ctx, h.users["author"], h.ws, h.book, false, nil))
		if _, ok := h.sees("member")[h.scene]; !ok {
			t.Error("the opened book is not there for a member")
		}
		h.private()
		if _, ok := h.sees("co")[h.scene]; ok {
			t.Error("someone kept the first time was kept the second, when they were not named")
		}
		if _, ok := h.sees("guest")[h.scene]; !ok {
			t.Error("its guest lost it")
		}
		events, err := h.svc.BookEvents(ctx, h.users["author"], h.ws, h.book)
		must(t, err)
		if len(events) != 3 || events[0].Kind != syncer.EventMadePrivate || events[1].Kind != syncer.EventMadeShared {
			t.Errorf("its history: %+v", events)
		}
		if _, err := h.svc.BookEvents(ctx, h.users["owner"], h.ws, h.book); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("its history to someone not in it: %v", err)
		}
	})
}

func TestAPersonalLibraryHasNoPrivateBooks(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		h := newHouse(t, d)
		own, id := h.in(h.personal("author")), uuid.NewString()
		own.all("author", op("project", id, later(0), newProject("Alone")))
		if err := h.svc.SetPrivate(context.Background(), h.users["author"], own.ws, id, true, nil); apperr.KindOf(err) != apperr.Invalid {
			t.Errorf("a private book in a personal library: %v", err)
		}
	})
}

func TestABookHandedOver(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		h := newHouse(t, d)
		h.private("co")
		for _, c := range []struct {
			by, to string
			want   apperr.Kind
		}{
			{"co", "co", apperr.Forbidden}, {"owner", "owner", apperr.NotFound}, {"author", "guest", apperr.Invalid},
		} {
			if err := h.svc.HandOver(ctx, h.users[c.by], h.ws, h.book, h.users[c.to]); apperr.KindOf(err) != c.want {
				t.Errorf("%s hands it to %s: %v", c.by, c.to, err)
			}
		}
		must(t, h.svc.HandOver(ctx, h.users["author"], h.ws, h.book, h.users["co"]))
		if owner, _, private := h.ownerOf(h.book); owner != h.users["co"] || !private {
			t.Errorf("it is %s's, private: %v", owner, private)
		}
		h.all("author", op("section", h.scene, later(9), map[string]any{"title": "Still a co-author"}))
		if res := h.push("author", op("project", h.book, later(9), deletedNow())); res[0].Status != "rejected" {
			t.Errorf("whose it was deleted it: %+v", res[0])
		}
		if len(h.told) != 1 || h.told[0].From != h.users["author"] || h.told[0].To != h.users["co"] || h.told[0].By != h.users["author"] || h.told[0].Name != secret {
			t.Errorf("told %+v", h.told)
		}
		// Whoever runs the server can give it to a member, whoever they are in it.
		must(t, h.svc.HandOverAsServer(ctx, h.book, h.users["admin"]))
		if owner, _, _ := h.ownerOf(h.book); owner != h.users["admin"] {
			t.Errorf("it is %s's after the command", owner)
		}
		if _, ok := h.sees("admin")[h.scene]; !ok {
			t.Error("its new owner does not see it")
		}
		events, err := h.svc.BookEvents(ctx, h.users["co"], h.ws, h.book)
		must(t, err)
		if len(events) != 3 || events[0].Kind != syncer.EventHandedOver || events[0].Fields["to"] != h.users["admin"] || events[0].ActorID != "" {
			t.Errorf("its history: %+v", events)
		}
	})
}

// Books whose owner left the library.
func TestBooksOfSomeoneWhoLeft(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()

		t.Run("open", func(t *testing.T) {
			h := newHouse(t, d)
			h.leaves("author")
			must(t, h.svc.SettleBooks(ctx, h.ws))
			if owner, library, _ := h.ownerOf(h.book); owner != h.users["owner"] || library != h.ws {
				t.Errorf("it is %s's in %s, want the first owner's", owner, library)
			}
			if len(h.told) != 1 || h.told[0].To != h.users["owner"] || h.told[0].By != "" {
				t.Errorf("told %+v", h.told)
			}
			seq := h.seq()
			must(t, h.svc.SettleBooks(ctx, h.ws))
			if h.seq() != seq || len(h.told) != 1 {
				t.Error("settling again did something")
			}
		})

		t.Run("of someone who is a guest now", func(t *testing.T) {
			h := newHouse(t, d)
			mine := uuid.NewString()
			h.all("author", op("project", mine, later(0), newProject("Mine alone")))
			must(t, h.svc.SetPrivate(ctx, h.users["author"], h.ws, mine, true, nil))
			must(t, h.st.UpdateMemberRole(ctx, sqlitedb.UpdateMemberRoleParams{LibraryID: h.ws, UserID: h.users["author"], Role: "guest"}))
			must(t, h.svc.SettleAllBooks(ctx))
			if owner, _, _ := h.ownerOf(h.book); owner != h.users["owner"] {
				t.Errorf("the open one is %s's", owner)
			}
			if owner, library, _ := h.ownerOf(mine); owner != h.users["author"] || library != h.ws {
				t.Errorf("the private one is %s's in %s", owner, library)
			}
			if got := h.sees("author"); got[h.scene] != nil || got[mine] == nil {
				t.Errorf("they see the open one: %v, their own: %v", got[h.scene] != nil, got[mine] != nil)
			}
		})

		t.Run("private, with a co-author", func(t *testing.T) {
			h := newHouse(t, d)
			h.private("co")
			before := h.holds("co")
			h.leaves("author")
			must(t, h.svc.SettleBooks(ctx, h.ws))
			if owner, library, private := h.ownerOf(h.book); owner != h.users["co"] || library != h.ws || !private {
				t.Errorf("it is %s's in %s, private: %v", owner, library, private)
			}
			if strings.Count(h.holds("co"), secret) != strings.Count(before, secret) {
				t.Error("the book the co-author has is not as it was")
			}
			if len(h.told) != 1 || h.told[0].Personal != h.personal("author") {
				t.Errorf("told %+v", h.told)
			}

			// The one who left has a copy of their own.
			own := h.in(h.personal("author"))
			got := own.holds("author")
			for _, id := range []string{h.ws, h.book, h.scene, h.page, h.under, h.picture, h.version, h.attachment, h.drawing, h.users["co"], h.series} {
				if strings.Contains(got, id) {
					t.Errorf("the copy names %s, which is the other book's", id)
				}
			}
			rows := map[string]map[string]any{}
			snap, err := h.svc.Bootstrap(ctx, h.users["author"], own.ws)
			must(t, err)
			count := map[string]int{}
			for _, r := range snap.Rows {
				count[r.Entity]++
				if r.Entity != "page" || strings.HasPrefix(r.Fields["title"].(string), "Korrin") {
					rows[r.Entity] = r.Fields
				}
				if r.Entity == "section" && r.Fields["title"] == "Arrival" {
					rows["scene"] = r.Fields
				}
				if r.Entity == "page" && r.Fields["title"] == "Her brother" {
					rows["under"] = r.Fields
				}
				rows[r.ID] = r.Fields
			}
			for entity, n := range map[string]int{"project": 1, "section": 2, "space": 2, "page": 3, "page_field": 1, "page_attachment": 1, "page_drawing": 1,
				"drawing_shape": 1, "folder": 1, "file": 1, "file_version": 1, "page_file": 1, "dictionary_word": 1, "page_thread": 0, "page_comment": 0, "space_link": 0, "series": 0, "jot": 0} {
				if count[entity] != n {
					t.Errorf("the copy has %d of %s, want %d", count[entity], entity, n)
				}
			}
			if t.Failed() {
				t.FailNow()
			}
			body, _ := rows["scene"]["body"].(string)
			if !strings.Contains(body, "The "+secret+" sank.") || rows[rows["scene"]["parent_id"].(string)]["title"] != secret+" one" {
				t.Errorf("the scene: %v", rows["scene"])
			}
			// Its picture is the copy's own file, seen in the copy.
			_, after, _ := strings.Cut(body, "/api/v1/libraries/"+own.ws+"/file-versions/")
			version, _, _ := strings.Cut(after, "/")
			file, _, err := h.svc.FileVersion(ctx, h.users["author"], own.ws, version)
			if err != nil || file.Fields["storage_key"] != "bytes-1" {
				t.Errorf("the scene's picture: %v, %v", file, err)
			}
			if link, _ := rows["under"]["body"].(string); !strings.Contains(link, "[Korrin](/projects/") || rows[rows["under"]["parent_id"].(string)]["title"] != "Korrin "+secret {
				t.Errorf("the page under: %v", rows["under"])
			}
			// It can be written in, from the words it has.
			var scene string
			for id, r := range rows {
				if r["title"] == "Arrival" && uuid.Validate(id) == nil {
					scene = id
				}
			}
			if own.count("section_updates", "section_id = ?", scene) == 0 {
				t.Error("the copied scene has no live document")
			}
			own.all("author", op("section", scene, later(20), map[string]any{"title": "Arrival again"}))
			if h.rowFieldsAs("co", "section", h.scene)["title"] != "Arrival" {
				t.Error("changing the copy changed the book")
			}
		})

		t.Run("private and theirs alone", func(t *testing.T) {
			h := newHouse(t, d)
			h.private()
			before, rows := map[string]int{}, 0
			for table, of := range projectRows {
				before[table] = h.count(table, of, h.book)
				rows += before[table]
			}
			if rows < 15 {
				t.Fatalf("the book has %d rows", rows)
			}
			h.leaves("author")
			must(t, h.svc.SettleBooks(ctx, h.ws))
			owner, library, private := h.ownerOf(h.book)
			if owner != h.users["author"] || library != h.personal("author") || private {
				t.Errorf("it is %s's in %s, private: %v", owner, library, private)
			}
			for table, of := range projectRows {
				if n := h.count(table, of, h.book); n != before[table] {
					t.Errorf("%s: %d rows, had %d", table, n, before[table])
				}
				if n := h.count(table, "library_id <> '"+library+"' AND "+of, h.book); n != 0 {
					t.Errorf("%s: %d rows are still the old library's", table, n)
				}
			}
			if n := h.count("change_log", "library_id = ? AND project_id LIKE ?", h.ws, h.book+"/%"); n != 0 {
				t.Errorf("the old library's log has %d lines about it", n)
			}
			if got := h.sees("co")[h.jot]; got == nil || got["project_id"] != nil {
				t.Errorf("a jot about it: %v", got)
			}
			own := h.in(library)
			mine := own.sees("author")
			if mine[h.book]["series_id"] != nil || mine[h.scene] == nil || mine[h.page] == nil {
				t.Errorf("it is not whole: %v", mine[h.book])
			}
			// Its pictures' addresses name the library it was in.
			for entity, id := range map[string]string{"file_version": h.version, "page_attachment": h.attachment} {
				if at, err := h.svc.Where(ctx, h.users["author"], h.ws, entity, id); err != nil || at != library {
					t.Errorf("%s is looked for in %s, %v", entity, at, err)
				}
				if at, err := h.svc.Where(ctx, h.users["owner"], h.ws, entity, id); err != nil || at != h.ws {
					t.Errorf("someone else finds %s in %s, %v", entity, at, err)
				}
			}
			// The same word again is the same row.
			own.all("author", op("dictionary_word", syncer.WordID(library, h.book, secret), later(20), wordIn("project_id", h.book, secret, false)))
			if n := h.count("dictionary_words", "project_id = ?", h.book); n != 1 {
				t.Errorf("%d words, want the one", n)
			}
			own.all("author", op("section_update", uuid.NewString(), later(20), sectionRow(h.scene, edit(t, 9, "More."))))
			if len(h.told) != 1 || h.told[0].To != h.told[0].From || h.told[0].Personal != library {
				t.Errorf("told %+v", h.told)
			}
		})

		t.Run("private, of a deleted account", func(t *testing.T) {
			h := newHouse(t, d)
			h.private()
			must(t, h.st.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: h.book, UserID: h.users["guest"], Role: "co_author", Now: store.Now()}))
			must(t, h.st.PurgeLibrary(ctx, h.personal("author")))
			h.leaves("author")
			start := h.seq()
			must(t, h.svc.SettleBooks(ctx, h.ws))
			if n := h.count("projects", "id = ?", h.book); n != 0 {
				t.Error("nobody's book is still there")
			}
			for table, of := range map[string]string{"sections": "id = '" + h.scene + "'", "pages": "id = '" + h.page + "'", "files": "id = '" + h.picture + "'", "change_log": "project_id LIKE '" + h.book + "/%'"} {
				if n := h.count(table, of); n != 0 {
					t.Errorf("%s: %d rows of it are left", table, n)
				}
			}
			if got := h.pulled("guest", start); got != "reset" {
				t.Errorf("its guest is told %s", got)
			}
		})
	})
}

// Deleting a library sends others' private books to their own.
func TestPrivateBooksOutliveTheirLibrary(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		h := newHouse(t, d)
		h.private("co")
		must(t, h.svc.ReturnPrivateBooks(ctx, h.ws, h.users["owner"]))
		if owner, library, _ := h.ownerOf(h.book); owner != h.users["author"] || library != h.personal("author") {
			t.Errorf("it is %s's in %s", owner, library)
		}
		if _, library, _ := h.ownerOf(h.other); library != h.ws {
			t.Error("an open book left the library")
		}
		if got := h.holds("co"); strings.Contains(got, secret) {
			t.Error("a co-author still holds it")
		}
	})
}

// rowFieldsAs is rowFields for someone else than the owner.
func (w *world) rowFieldsAs(role, entity, id string) map[string]any {
	r, ok := w.snapshotOf(role, entity, id)
	if !ok {
		w.t.Fatalf("%s sees no %s %s", role, entity, id)
	}
	return r.Fields
}

// A co-author made a reader in one of three books, with a week of writing
// waiting for all of them: their device loads afresh, sends it all, and what
// it may not change is refused one by one, while the rest lands.
func TestAChangedRoleStrandsNoDevice(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		var books, scenes []string
		for _, name := range []string{"First", "Second", "Third"} {
			p := w.project(name)
			books, scenes = append(books, p), append(scenes, w.section(p, "Scene").ID)
			w.share(p, true)
		}
		had, err := w.svc.Bootstrap(ctx, w.users["guest"], w.ws)
		must(t, err)
		var waiting []syncer.Op
		in := map[string]string{} // op -> book
		for day := range 7 {
			for i, p := range books {
				made := uuid.NewString()
				for _, o := range []syncer.Op{
					op("section", made, later(day), newSection(p, "New")),
					op("section", scenes[i], later(day), map[string]any{"title": "Renamed"}),
					op("section_update", uuid.NewString(), later(day), sectionRow(scenes[i], edit(t, uint64(100+10*day+i), "Written away."))),
					op("section_update", uuid.NewString(), later(day), sectionRow(made, edit(t, uint64(500+10*day+i), "In a new one."))),
				} {
					in[o.OpID] = p
					waiting = append(waiting, o)
				}
			}
		}
		must(t, w.st.InTx(ctx, func(q store.Queries) error {
			if err := q.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: books[1], UserID: w.users["guest"], Role: "reader", Now: store.Now()}); err != nil {
				return err
			}
			return store.ResetMember(ctx, q, w.ws, w.users["guest"])
		}))
		sections := w.count("sections", "project_id = ?", books[1])

		// On the copy from before, nothing at all is taken.
		if _, _, err := w.svc.PushFrom(ctx, w.users["guest"], w.ws, had.Seq, waiting); apperr.KindOf(err) != apperr.Gone {
			t.Fatalf("a push on the copy from before: %v", err)
		}
		if n := w.count("sections", "title = 'New'"); n != 0 {
			t.Fatalf("%d new sections landed with it", n)
		}
		now, err := w.svc.Bootstrap(ctx, w.users["guest"], w.ws)
		must(t, err)
		if now.Books[books[1]] != "reader" || now.Books[books[0]] != "co_author" {
			t.Errorf("the device is told of its roles: %v", now.Books)
		}
		res, _, err := w.svc.PushFrom(ctx, w.users["guest"], w.ws, now.Seq, waiting)
		must(t, err)
		if len(res) != len(waiting) {
			t.Fatalf("%d answers to %d ops", len(res), len(waiting))
		}
		for i, r := range res {
			if in[r.OpID] != books[1] {
				wantStatus(t, r, "applied")
			} else if r.Status != "rejected" || r.Code != syncer.NotAllowedCode {
				t.Errorf("%s in the book they only read: %s %s (%s)", waiting[i].Entity, r.Status, r.Code, r.Message)
			}
		}
		if n := w.count("sections", "project_id = ?", books[1]); n != sections {
			t.Errorf("the book they only read has %d sections, had %d", n, sections)
		}
		if got := w.rowFields("section", scenes[1]); got["title"] != "Scene" || got["body"] != "" {
			t.Errorf("its scene changed: %v", got)
		}
		if got := w.rowFields("section", scenes[2]); got["title"] != "Renamed" || !strings.Contains(got["body"].(string), "Written away.") {
			t.Errorf("the scene in a book they still write: %v", got)
		}
	})
}

// A picture in the text is seen with the text. Someone who can't see a file
// opens it to nobody by naming it in a scene.
func TestPicturesInTheText(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		h := newHouse(t, d)
		plan, planVersion := fileOf(t)(h.svc.CreateFile(ctx, h.users["author"], h.ws,
			syncer.NewFile{ProjectID: h.book, Name: "contract.pdf", Mime: "application/pdf", StorageKey: "bytes-3", Size: 10}, syncer.Limits{}))
		give := func(role string) {
			must(t, h.st.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: h.book, UserID: h.users["guest"], Role: role, Now: store.Now()}))
		}
		give("editor")
		see := h.sees("guest")
		if see[h.picture] == nil || see[h.version] == nil || see[plan] != nil || see[planVersion] != nil {
			t.Errorf("an editor sees the picture: %v, the contract: %v", see[h.picture] != nil, see[plan] != nil)
		}
		if _, _, err := h.svc.FileVersion(ctx, h.users["guest"], h.ws, planVersion); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("an editor opens the contract: %v", err)
		}
		// The editor may write, so may name it; that opens nothing.
		at := "![x](/api/v1/libraries/" + h.ws + "/file-versions/" + planVersion + "/file)"
		h.all("guest", op("section_update", uuid.NewString(), later(20), sectionRow(h.scene, edit(t, 77, at))))
		if !strings.Contains(h.rowFields("section", h.scene)["body"].(string), planVersion) {
			t.Fatal("the editor's words did not land")
		}
		if h.sees("guest")[plan] != nil {
			t.Error("naming a file in a scene opened it to the one who named it")
		}
		// A co-author who does so means it.
		seq := h.seq()
		h.all("author", op("section_update", uuid.NewString(), later(21), sectionRow(h.chapter, edit(t, 78, at))))
		if h.sees("guest")[plan] == nil {
			t.Error("a picture a co-author put in the text is not seen")
		}
		if got := h.pulled("guest", seq); !strings.Contains(got, plan) || !strings.Contains(got, planVersion) {
			t.Errorf("the editor's open device is not told of the picture: %s", got)
		}
		give("reader")
		if roles := h.sees("guest"); roles[plan] == nil || roles[h.page] != nil {
			t.Error("a reader sees the text with its pictures and not the bible")
		}
	})
}

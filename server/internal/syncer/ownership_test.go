package syncer_test

import (
	"context"
	"encoding/json"
	"fmt"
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

// house is a library with a project that its member "author" owns, with
// something of every kind in it, beside another that "owner" does.
type house struct {
	*world
	project, other                  string
	plan, picture, version          string
	page, under, attachment         string
	thread, drawing, shape, arrow   string
	folder, word, linked, elsewhere string
	told                            []syncer.HandedOver
}

const secret = "Lanternfish"

func newHouse(t *testing.T, d *db.DB) *house {
	t.Helper()
	ctx := context.Background()
	h := &house{world: newWorld(t, d)}
	h.svc.SetHandOverNotice(func(_ context.Context, _ store.Queries, o syncer.HandedOver) error {
		h.told = append(h.told, o)
		return nil
	})
	h.joins("admin", "admin")
	h.joins("author", "member")
	h.joins("co", "member")
	for _, id := range []*string{&h.project, &h.other, &h.plan, &h.page, &h.under, &h.thread, &h.drawing, &h.shape, &h.arrow, &h.folder, &h.elsewhere} {
		*id = uuid.NewString()
	}
	author := h.users["author"]
	h.all("owner", op("project", h.other, later(0), newProject("The other")),
		op("page", h.elsewhere, later(0), newPage(h.other, nil, "Charts")))
	h.all("author",
		op("project", h.project, later(0), newProject(secret)),
		op("folder", h.folder, later(0), h.newFolder("author", h.project, "Maps "+secret)),
	)
	h.picture, h.version = fileOf(t)(h.svc.CreateFile(ctx, author, h.ws,
		syncer.NewFile{ProjectID: h.project, FolderID: h.folder, Name: "coast.png", Mime: "image/png", StorageKey: "bytes-1", Size: 4000}, syncer.Limits{}))
	at := "![Coast](/api/v1/libraries/" + h.ws + "/file-versions/" + h.version + "/file)"
	h.all("author",
		op("page", h.page, later(1), newPage(h.project, nil, "Korrin "+secret)),
		op("page", h.plan, later(1), newPage(h.project, h.page, "Arrival")),
		op("page_update", uuid.NewString(), later(1), pageRow(h.plan, edit(t, 7, "The "+secret+" sank.\n\n"+at))),
		op("page", h.under, later(2), merge(newPage(h.project, h.page, "Her brother"), map[string]any{
			"body": "See [Korrin](/projects/" + h.project + "?page=" + h.page + ")."})),
		op("page_field", syncer.PageFieldID(h.page, "character-home"), later(2), fieldOn(h.page, "character-home", "Home", "short_text", secret)),
		op("page_drawing", h.drawing, later(3), map[string]any{"page_id": h.page, "name": secret, "made_by": author}),
		op("drawing_shape", h.shape, later(4), shapeRow(h.page, h.drawing, "rect", map[string]any{"text": secret})),
		op("drawing_shape", h.arrow, later(5), shapeRow(h.page, h.drawing, "arrow", map[string]any{"from_id": h.shape})),
	)
	a, err := h.svc.CreateAttachment(ctx, author, h.ws, syncer.NewAttachment{ID: uuid.NewString(), PageID: h.page, Filename: secret + ".jpg", Mime: "image/jpeg", StorageKey: "bytes-2", Size: 500})
	must(t, err)
	h.attachment = a.ID
	h.linked = pairID(h.page, h.picture)
	h.word = syncer.WordID(h.ws, h.project, secret)
	h.all("author",
		op("page", h.page, later(4), map[string]any{"picture_id": h.attachment}),
		op("page_file", h.linked, later(4), map[string]any{"page_id": h.page, "file_id": h.picture, "added_by": author, "deleted_at": nil}),
		op("dictionary_word", h.word, later(4), wordIn("project_id", h.project, secret, false)),
	)
	h.all("co", threadOn(h.users["co"], h.page, h.thread, uuid.NewString(), "Why a "+secret+"?", later(5))...)
	// A page of the other project shows a file of this one.
	h.all("owner", op("page_file", pairID(h.elsewhere, h.picture), later(5), map[string]any{"page_id": h.elsewhere, "file_id": h.picture, "added_by": h.users["owner"], "deleted_at": nil}))
	return h
}

func (h *house) private(keep ...string) {
	h.t.Helper()
	ids := []string{}
	for _, role := range keep {
		ids = append(ids, h.users[role])
	}
	must(h.t, h.svc.SetPrivate(context.Background(), h.users["author"], h.ws, h.project, true, ids))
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

// projectRows are the tables with a column naming their library, which each row
// of a project's must agree on, and how a row of each is a project's.
var projectRows = map[string]string{
	"pages": "project_id = ?", "folders": "project_id = ?", "files": "project_id = ?", "dictionary_words": "project_id = ?",
	"page_updates": inPages, "page_fields": inPages, "page_threads": inPages, "page_comments": inPages, "page_attachments": inPages,
	"page_files": inPages, "page_drawings": inPages, "drawing_shapes": inPages,
	"file_versions": "file_id IN (SELECT id FROM files WHERE project_id = ?)",
}

const inPages = "page_id IN (SELECT id FROM pages WHERE project_id = ?)"

// A project made private is gone for everyone in the library but its owner, whom
// they kept, and its guests: rows and changes. Opened again it is there for all.
func TestAPrivateProjectIsGoneForEveryoneElse(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		h := newHouse(t, d)
		must(t, h.st.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: h.project, UserID: h.users["guest"], Role: "commenter", Now: store.Now()}))

		for _, role := range []string{"owner", "admin", "co", "guest"} {
			if err := h.svc.SetPrivate(ctx, h.users[role], h.ws, h.project, true, nil); apperr.KindOf(err) != apperr.Forbidden {
				t.Errorf("the library's %s made it private: %v", role, err)
			}
		}
		if err := h.svc.SetPrivate(ctx, h.users["author"], h.ws, h.project, true, []string{h.users["guest"]}); apperr.KindOf(err) != apperr.Invalid {
			t.Errorf("keeping a guest as an editor: %v", err)
		}
		lose, err := h.svc.WouldLose(ctx, h.users["author"], h.ws, h.project)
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
			if got := h.holds(role); strings.Contains(got, secret) || strings.Contains(got, h.project) {
				t.Errorf("%s still holds something of it: %s", role, got)
			}
			res := h.push(role, op("page", h.plan, later(9), map[string]any{"title": "Mine"}))
			if res[0].Status != "rejected" || res[0].Code != syncer.NotAllowedCode {
				t.Errorf("%s changes a page in it: %+v", role, res[0])
			}
		}
		for _, role := range []string{"author", "co"} {
			if _, ok := h.sees(role)[h.plan]; !ok {
				t.Errorf("%s lost it", role)
			}
		}
		if guest := h.sees("guest"); guest[h.plan] == nil || guest[h.thread] == nil || guest[h.picture] == nil {
			t.Error("the commenter, its guest, does not see all of it")
		}
		projects, bytes, err := h.svc.PrivateUse(ctx, h.users["admin"], h.ws)
		if err != nil || projects != 1 || bytes < 4500 {
			t.Errorf("private projects: %d, %d bytes, %v", projects, bytes, err)
		}
		if _, _, err := h.svc.PrivateUse(ctx, h.users["member"], h.ws); apperr.KindOf(err) != apperr.Forbidden {
			t.Errorf("a member asks what private projects take: %v", err)
		}

		// Whoever leaves the project without leaving the library is not brought
		// back by its being opened and closed again.
		must(t, h.svc.SetPrivate(ctx, h.users["author"], h.ws, h.project, false, nil))
		if _, ok := h.sees("member")[h.plan]; !ok {
			t.Error("the opened project is not there for a member")
		}
		h.private()
		if _, ok := h.sees("co")[h.plan]; ok {
			t.Error("someone kept the first time was kept the second, when they were not named")
		}
		if _, ok := h.sees("guest")[h.plan]; !ok {
			t.Error("its guest lost it")
		}
		events, err := h.svc.ProjectEvents(ctx, h.users["author"], h.ws, h.project)
		must(t, err)
		if len(events) != 3 || events[0].Kind != syncer.EventMadePrivate || events[1].Kind != syncer.EventMadeShared {
			t.Errorf("its history: %+v", events)
		}
		if _, err := h.svc.ProjectEvents(ctx, h.users["owner"], h.ws, h.project); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("its history to someone not in it: %v", err)
		}
	})
}

func TestAPersonalLibraryHasNoPrivateProjects(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		h := newHouse(t, d)
		own, id := h.in(h.personal("author")), uuid.NewString()
		own.all("author", op("project", id, later(0), newProject("Alone")))
		if err := h.svc.SetPrivate(context.Background(), h.users["author"], own.ws, id, true, nil); apperr.KindOf(err) != apperr.Forbidden {
			t.Errorf("a private project in a personal library: %v", err)
		}
	})
}

func TestAProjectHandedOver(t *testing.T) {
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
			if err := h.svc.HandOver(ctx, h.users[c.by], h.ws, h.project, h.users[c.to]); apperr.KindOf(err) != c.want {
				t.Errorf("%s hands it to %s: %v", c.by, c.to, err)
			}
		}
		must(t, h.svc.HandOver(ctx, h.users["author"], h.ws, h.project, h.users["co"]))
		if owner, _, private := h.ownerOf(h.project); owner != h.users["co"] || !private {
			t.Errorf("it is %s's, private: %v", owner, private)
		}
		h.all("author", op("page", h.plan, later(9), map[string]any{"title": "Still an editor"}))
		if res := h.push("author", op("project", h.project, later(9), deletedNow())); res[0].Status != "rejected" {
			t.Errorf("whose it was deleted it: %+v", res[0])
		}
		if len(h.told) != 1 || h.told[0].From != h.users["author"] || h.told[0].To != h.users["co"] || h.told[0].By != h.users["author"] || h.told[0].Name != secret {
			t.Errorf("told %+v", h.told)
		}
		// Whoever runs the server can give it to a member, whoever they are in it.
		must(t, h.svc.HandOverAsServer(ctx, h.project, h.users["admin"]))
		if owner, _, _ := h.ownerOf(h.project); owner != h.users["admin"] {
			t.Errorf("it is %s's after the command", owner)
		}
		if _, ok := h.sees("admin")[h.plan]; !ok {
			t.Error("its new owner does not see it")
		}
		events, err := h.svc.ProjectEvents(ctx, h.users["co"], h.ws, h.project)
		must(t, err)
		if len(events) != 3 || events[0].Kind != syncer.EventHandedOver || events[0].Fields["to"] != h.users["admin"] || events[0].ActorID != "" {
			t.Errorf("its history: %+v", events)
		}
	})
}

// Projects whose owner left the library.
func TestProjectsOfSomeoneWhoLeft(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()

		t.Run("open", func(t *testing.T) {
			h := newHouse(t, d)
			h.leaves("author")
			must(t, h.svc.SettleProjects(ctx, h.ws))
			if owner, library, _ := h.ownerOf(h.project); owner != h.users["owner"] || library != h.ws {
				t.Errorf("it is %s's in %s, want the first owner's", owner, library)
			}
			if len(h.told) != 1 || h.told[0].To != h.users["owner"] || h.told[0].By != "" {
				t.Errorf("told %+v", h.told)
			}
			seq := h.seq()
			must(t, h.svc.SettleProjects(ctx, h.ws))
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
			must(t, h.svc.SettleAll(ctx))
			if owner, _, _ := h.ownerOf(h.project); owner != h.users["owner"] {
				t.Errorf("the open one is %s's", owner)
			}
			if owner, library, _ := h.ownerOf(mine); owner != h.users["author"] || library != h.ws {
				t.Errorf("the private one is %s's in %s", owner, library)
			}
			if got := h.sees("author"); got[h.plan] != nil || got[mine] == nil {
				t.Errorf("they see the open one: %v, their own: %v", got[h.plan] != nil, got[mine] != nil)
			}
		})

		t.Run("private, with an editor", func(t *testing.T) {
			h := newHouse(t, d)
			h.private("co")
			before := h.holds("co")
			h.leaves("author")
			must(t, h.svc.SettleProjects(ctx, h.ws))
			if owner, library, private := h.ownerOf(h.project); owner != h.users["co"] || library != h.ws || !private {
				t.Errorf("it is %s's in %s, private: %v", owner, library, private)
			}
			if strings.Count(h.holds("co"), secret) != strings.Count(before, secret) {
				t.Error("the project the editor has is not as it was")
			}
			if len(h.told) != 1 || h.told[0].Personal != h.personal("author") {
				t.Errorf("told %+v", h.told)
			}

			// The one who left has a copy of their own.
			own := h.in(h.personal("author"))
			got := own.holds("author")
			for _, id := range []string{h.ws, h.project, h.plan, h.page, h.under, h.picture, h.version, h.attachment, h.drawing, h.shape, h.users["co"]} {
				if strings.Contains(got, id) {
					t.Errorf("the copy names %s, which is the other project's", id)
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
				if r.Entity == "drawing_shape" {
					rows[r.Fields["kind"].(string)] = map[string]any{"id": r.ID, "from_id": r.Fields["from_id"]}
				}
				if r.Entity == "page" && r.Fields["title"] == "Arrival" {
					rows["plan"] = r.Fields
				}
				if r.Entity == "page" && r.Fields["title"] == "Her brother" {
					rows["under"] = r.Fields
				}
				rows[r.ID] = r.Fields
			}
			for entity, n := range map[string]int{"project": 1, "page": 3, "page_field": 1, "page_attachment": 1, "page_drawing": 1,
				"drawing_shape": 2, "folder": 1, "file": 1, "file_version": 1, "page_file": 1, "dictionary_word": 1, "page_thread": 0, "page_comment": 0} {
				if count[entity] != n {
					t.Errorf("the copy has %d of %s, want %d", count[entity], entity, n)
				}
			}
			if t.Failed() {
				t.FailNow()
			}
			body, _ := rows["plan"]["body"].(string)
			if !strings.Contains(body, "The "+secret+" sank.") || rows[rows["plan"]["parent_id"].(string)]["title"] != "Korrin "+secret {
				t.Errorf("the page with a picture: %v", rows["plan"])
			}
			// Its picture is the copy's own file, seen in the copy.
			_, after, _ := strings.Cut(body, "/api/v1/libraries/"+own.ws+"/file-versions/")
			version, _, _ := strings.Cut(after, "/")
			file, _, err := h.svc.FileVersion(ctx, h.users["author"], own.ws, version)
			if err != nil || file.Fields["storage_key"] != "bytes-1" {
				t.Errorf("the picture in the text: %v, %v", file, err)
			}
			if link, _ := rows["under"]["body"].(string); !strings.Contains(link, "[Korrin](/projects/") || rows[rows["under"]["parent_id"].(string)]["title"] != "Korrin "+secret {
				t.Errorf("the page under: %v", rows["under"])
			}
			// So is the page's own picture, and its arrow starts on the copied
			// shape.
			if rows["page"]["picture_id"] == nil || rows[fmt.Sprint(rows["page"]["picture_id"])]["storage_key"] != "bytes-2" {
				t.Errorf("the page's picture: %v", rows["page"]["picture_id"])
			}
			if rows["arrow"]["from_id"] == nil || rows["arrow"]["from_id"] != rows["rect"]["id"] {
				t.Errorf("the arrow starts on %v, want %v", rows["arrow"]["from_id"], rows["rect"]["id"])
			}
			// It can be written in, from the words it has.
			var plan string
			for id, r := range rows {
				if r["title"] == "Arrival" && uuid.Validate(id) == nil {
					plan = id
				}
			}
			if own.count("page_updates", "page_id = ?", plan) == 0 {
				t.Error("the copied page has no live document")
			}
			own.all("author", op("page", plan, later(20), map[string]any{"title": "Arrival again"}))
			if h.rowFieldsAs("co", "page", h.plan)["title"] != "Arrival" {
				t.Error("changing the copy changed the project")
			}
		})

		t.Run("private and theirs alone", func(t *testing.T) {
			h := newHouse(t, d)
			h.private()
			before, rows := map[string]int{}, 0
			for table, of := range projectRows {
				before[table] = h.count(table, of, h.project)
				rows += before[table]
			}
			if rows < 15 {
				t.Fatalf("the project has %d rows", rows)
			}
			h.leaves("author")
			must(t, h.svc.SettleProjects(ctx, h.ws))
			owner, library, private := h.ownerOf(h.project)
			if owner != h.users["author"] || library != h.personal("author") || private {
				t.Errorf("it is %s's in %s, private: %v", owner, library, private)
			}
			for table, of := range projectRows {
				if n := h.count(table, of, h.project); n != before[table] {
					t.Errorf("%s: %d rows, had %d", table, n, before[table])
				}
				if n := h.count(table, "library_id <> '"+library+"' AND "+of, h.project); n != 0 {
					t.Errorf("%s: %d rows are still the old library's", table, n)
				}
			}
			if n := h.count("change_log", "library_id = ? AND scope = ?", h.ws, h.project); n != 0 {
				t.Errorf("the old library's log has %d lines about it", n)
			}
			if n := h.count("page_files", "page_id = ?", h.elsewhere); n != 0 {
				t.Error("a page of the old library shows a file that left it")
			}
			own := h.in(library)
			mine := own.sees("author")
			if mine[h.project] == nil || mine[h.plan] == nil || mine[h.page] == nil {
				t.Errorf("it is not whole: %v", mine[h.project])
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
			own.all("author", op("dictionary_word", syncer.WordID(library, h.project, secret), later(20), wordIn("project_id", h.project, secret, false)))
			if n := h.count("dictionary_words", "project_id = ?", h.project); n != 1 {
				t.Errorf("%d words, want the one", n)
			}
			own.all("author", op("page_update", uuid.NewString(), later(20), pageRow(h.plan, edit(t, 9, "More."))))
			if len(h.told) != 1 || h.told[0].To != h.told[0].From || h.told[0].Personal != library {
				t.Errorf("told %+v", h.told)
			}
		})

		t.Run("private, of a deleted account", func(t *testing.T) {
			h := newHouse(t, d)
			h.private()
			must(t, h.st.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: h.project, UserID: h.users["guest"], Role: "editor", Now: store.Now()}))
			must(t, h.st.PurgeLibrary(ctx, h.personal("author")))
			h.leaves("author")
			start := h.seq()
			must(t, h.svc.SettleProjects(ctx, h.ws))
			if n := h.count("projects", "id = ?", h.project); n != 0 {
				t.Error("nobody's project is still there")
			}
			for table, of := range map[string]string{"pages": "id = '" + h.page + "'", "files": "id = '" + h.picture + "'", "change_log": "scope = '" + h.project + "'"} {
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

// Deleting a library sends others' private projects to their own.
func TestPrivateProjectsOutliveTheirLibrary(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		h := newHouse(t, d)
		h.private("co")
		must(t, h.svc.ReturnPrivateProjects(ctx, h.ws, h.users["owner"]))
		if owner, library, _ := h.ownerOf(h.project); owner != h.users["author"] || library != h.personal("author") {
			t.Errorf("it is %s's in %s", owner, library)
		}
		if _, library, _ := h.ownerOf(h.other); library != h.ws {
			t.Error("an open project left the library")
		}
		if got := h.holds("co"); strings.Contains(got, secret) {
			t.Error("an editor still holds it")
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

// An editor made a reader in one of three projects, with a week of writing
// waiting for all of them: their device loads afresh, sends it all, and what
// it may not change is refused one by one, while the rest lands.
func TestAChangedRoleStrandsNoDevice(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		var projects, pages []string
		for _, name := range []string{"First", "Second", "Third"} {
			p := w.project(name)
			projects, pages = append(projects, p), append(pages, w.page(p, "Plan").ID)
			w.share(p, true)
		}
		had, err := w.svc.Bootstrap(ctx, w.users["guest"], w.ws)
		must(t, err)
		var waiting []syncer.Op
		in, own := map[string]string{}, map[string]string{} // op -> project, and -> the new page it is about
		for day := range 7 {
			for i, p := range projects {
				made := uuid.NewString()
				for _, o := range []syncer.Op{
					op("page", made, later(day), newPage(p, nil, "New")),
					op("page", pages[i], later(day), map[string]any{"title": "Renamed"}),
					op("page_update", uuid.NewString(), later(day), pageRow(pages[i], edit(t, uint64(100+10*day+i), "Written away."))),
					op("page_update", uuid.NewString(), later(day), pageRow(made, edit(t, uint64(500+10*day+i), "In a new one."))),
				} {
					w.signed("guest", o)
					in[o.OpID] = p
					if i == 1 && (o.ID == made || o.Entity == "page_update" && strings.Contains(string(o.Fields["page_id"]), made)) {
						own[o.OpID] = made
					}
					waiting = append(waiting, o)
				}
			}
		}
		must(t, w.st.InTx(ctx, func(q store.Queries) error {
			if err := q.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: projects[1], UserID: w.users["guest"], Role: "reader", Now: store.Now()}); err != nil {
				return err
			}
			return store.ResetMember(ctx, q, w.ws, w.users["guest"])
		}))
		notes := w.count("pages", "project_id = ?", projects[1])

		// On the copy from before, nothing at all is taken.
		if _, _, err := w.svc.PushFrom(ctx, w.users["guest"], w.ws, had.Seq, waiting); apperr.KindOf(err) != apperr.Gone {
			t.Fatalf("a push on the copy from before: %v", err)
		}
		if n := w.count("pages", "title = 'New'"); n != 0 {
			t.Fatalf("%d new pages landed with it", n)
		}
		now, err := w.svc.Bootstrap(ctx, w.users["guest"], w.ws)
		must(t, err)
		if now.Projects[projects[1]] != "reader" || now.Projects[projects[0]] != "editor" {
			t.Errorf("the device is told of its roles: %v", now.Projects)
		}
		res, _, err := w.svc.PushFrom(ctx, w.users["guest"], w.ws, now.Seq, waiting)
		must(t, err)
		if len(res) != len(waiting) {
			t.Fatalf("%d answers to %d ops", len(res), len(waiting))
		}
		for i, r := range res {
			if in[r.OpID] != projects[1] || own[r.OpID] != "" {
				wantStatus(t, r, "applied")
			} else if r.Status != "rejected" || r.Code != syncer.NotAllowedCode {
				t.Errorf("%s in the project they only read: %s %s (%s)", waiting[i].Entity, r.Status, r.Code, r.Message)
			}
		}
		if n := w.count("pages", "project_id = ?", projects[1]); n != notes {
			t.Errorf("the project they only read has %d pages, had %d", n, notes)
		}
		// What was new there is kept with its words, as their own.
		for _, id := range own {
			if got := w.rowFields("page", id); got["project_id"] != nil || got["unfiled_by"] != w.users["guest"] || !strings.Contains(got["body"].(string), "In a new one.") {
				t.Errorf("a new page of theirs: %v", got)
			}
		}
		if got := w.rowFields("page", pages[1]); got["title"] != "Plan" || got["body"] != "" {
			t.Errorf("its page changed: %v", got)
		}
		if got := w.rowFields("page", pages[2]); got["title"] != "Renamed" || !strings.Contains(got["body"].(string), "Written away.") {
			t.Errorf("the page in a project they still write: %v", got)
		}
	})
}

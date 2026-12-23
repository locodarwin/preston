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

// house is a notebook with a subnotebook that its member "author" owns, with
// something of every kind in it, beside another that "owner" does.
type house struct {
	*world
	subnotebook, other              string
	plan, picture, version          string
	note, under, attachment         string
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
	for _, id := range []*string{&h.subnotebook, &h.other, &h.plan, &h.note, &h.under, &h.thread, &h.drawing, &h.shape, &h.arrow, &h.folder, &h.elsewhere} {
		*id = uuid.NewString()
	}
	author := h.users["author"]
	h.all("owner", op("subnotebook", h.other, later(0), newSubnotebook("The other")),
		op("note", h.elsewhere, later(0), newNote(h.other, nil, "Charts")))
	h.all("author",
		op("subnotebook", h.subnotebook, later(0), newSubnotebook(secret)),
		op("folder", h.folder, later(0), h.newFolder("author", h.subnotebook, "Maps "+secret)),
	)
	h.picture, h.version = fileOf(t)(h.svc.CreateFile(ctx, author, h.ws,
		syncer.NewFile{SubnotebookID: h.subnotebook, FolderID: h.folder, Name: "coast.png", Mime: "image/png", StorageKey: "bytes-1", Size: 4000}, syncer.Limits{}))
	at := "![Coast](/api/v1/notebooks/" + h.ws + "/file-versions/" + h.version + "/file)"
	h.all("author",
		op("note", h.note, later(1), newNote(h.subnotebook, nil, "Korrin "+secret)),
		op("note", h.plan, later(1), newNote(h.subnotebook, h.note, "Arrival")),
		op("note_update", uuid.NewString(), later(1), noteRow(h.plan, edit(t, 7, "The "+secret+" sank.\n\n"+at))),
		op("note", h.under, later(2), merge(newNote(h.subnotebook, h.note, "Her brother"), map[string]any{
			"body": "See [Korrin](/subnotebooks/" + h.subnotebook + "?note=" + h.note + ")."})),
		op("note_field", syncer.NoteFieldID(h.note, "character-home"), later(2), fieldOn(h.note, "character-home", "Home", "short_text", secret)),
		op("note_drawing", h.drawing, later(3), map[string]any{"note_id": h.note, "name": secret, "made_by": author}),
		op("drawing_shape", h.shape, later(4), shapeRow(h.note, h.drawing, "rect", map[string]any{"text": secret})),
		op("drawing_shape", h.arrow, later(5), shapeRow(h.note, h.drawing, "arrow", map[string]any{"from_id": h.shape})),
	)
	a, err := h.svc.CreateAttachment(ctx, author, h.ws, syncer.NewAttachment{ID: uuid.NewString(), NoteID: h.note, Filename: secret + ".jpg", Mime: "image/jpeg", StorageKey: "bytes-2", Size: 500})
	must(t, err)
	h.attachment = a.ID
	h.linked = pairID(h.note, h.picture)
	h.word = syncer.WordID(h.ws, h.subnotebook, secret)
	h.all("author",
		op("note", h.note, later(4), map[string]any{"picture_id": h.attachment}),
		op("note_file", h.linked, later(4), map[string]any{"note_id": h.note, "file_id": h.picture, "added_by": author, "deleted_at": nil}),
		op("dictionary_word", h.word, later(4), wordIn("subnotebook_id", h.subnotebook, secret, false)),
	)
	h.all("co", threadOn(h.users["co"], h.note, h.thread, uuid.NewString(), "Why a "+secret+"?", later(5))...)
	// A note of the other subnotebook shows a file of this one.
	h.all("owner", op("note_file", pairID(h.elsewhere, h.picture), later(5), map[string]any{"note_id": h.elsewhere, "file_id": h.picture, "added_by": h.users["owner"], "deleted_at": nil}))
	return h
}

func (h *house) private(keep ...string) {
	h.t.Helper()
	ids := []string{}
	for _, role := range keep {
		ids = append(ids, h.users[role])
	}
	must(h.t, h.svc.SetPrivate(context.Background(), h.users["author"], h.ws, h.subnotebook, true, ids))
}

func (h *house) leaves(role string) {
	h.t.Helper()
	ctx := context.Background()
	must(h.t, h.st.DeleteMembership(ctx, sqlitedb.DeleteMembershipParams{NotebookID: h.ws, UserID: h.users[role]}))
	must(h.t, h.st.DeleteMemberSubnotebookAccess(ctx, sqlitedb.DeleteMemberSubnotebookAccessParams{NotebookID: h.ws, UserID: h.users[role]}))
}

// holds is all that a notebook's rows say, as one of its people sees them.
func (w *world) holds(role string) string {
	raw, err := json.Marshal(w.sees(role))
	must(w.t, err)
	return string(raw)
}

// ownerOf is whose a subnotebook is and the notebook it is in.
func (w *world) ownerOf(subnotebook string) (owner, notebook string, private bool) {
	w.t.Helper()
	p, err := w.st.GetSubnotebook(context.Background(), subnotebook)
	must(w.t, err)
	return p.OwnerID.String, p.NotebookID, p.Private
}

// subnotebookRows are the tables with a column naming their notebook, which each row
// of a subnotebook's must agree on, and how a row of each is a subnotebook's.
var subnotebookRows = map[string]string{
	"notes": "subnotebook_id = ?", "folders": "subnotebook_id = ?", "files": "subnotebook_id = ?", "dictionary_words": "subnotebook_id = ?",
	"note_updates": inNotes, "note_fields": inNotes, "note_threads": inNotes, "note_comments": inNotes, "note_attachments": inNotes,
	"note_files": inNotes, "note_drawings": inNotes, "drawing_shapes": inNotes,
	"file_versions": "file_id IN (SELECT id FROM files WHERE subnotebook_id = ?)",
}

const inNotes = "note_id IN (SELECT id FROM notes WHERE subnotebook_id = ?)"

// A subnotebook made private is gone for everyone in the notebook but its owner, whom
// they kept, and its guests: rows and changes. Opened again it is there for all.
func TestAPrivateSubnotebookIsGoneForEveryoneElse(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		h := newHouse(t, d)
		must(t, h.st.PutSubnotebookPerson(ctx, sqlitedb.PutSubnotebookPersonParams{SubnotebookID: h.subnotebook, UserID: h.users["guest"], Role: "commenter", Now: store.Now()}))

		for _, role := range []string{"owner", "admin", "co", "guest"} {
			if err := h.svc.SetPrivate(ctx, h.users[role], h.ws, h.subnotebook, true, nil); apperr.KindOf(err) != apperr.Forbidden {
				t.Errorf("the notebook's %s made it private: %v", role, err)
			}
		}
		if err := h.svc.SetPrivate(ctx, h.users["author"], h.ws, h.subnotebook, true, []string{h.users["guest"]}); apperr.KindOf(err) != apperr.Invalid {
			t.Errorf("keeping a guest as an editor: %v", err)
		}
		lose, err := h.svc.WouldLose(ctx, h.users["author"], h.ws, h.subnotebook)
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
			if got := h.holds(role); strings.Contains(got, secret) || strings.Contains(got, h.subnotebook) {
				t.Errorf("%s still holds something of it: %s", role, got)
			}
			res := h.push(role, op("note", h.plan, later(9), map[string]any{"title": "Mine"}))
			if res[0].Status != "rejected" || res[0].Code != syncer.NotAllowedCode {
				t.Errorf("%s changes a note in it: %+v", role, res[0])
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
		subnotebooks, bytes, err := h.svc.PrivateUse(ctx, h.users["admin"], h.ws)
		if err != nil || subnotebooks != 1 || bytes < 4500 {
			t.Errorf("private subnotebooks: %d, %d bytes, %v", subnotebooks, bytes, err)
		}
		if _, _, err := h.svc.PrivateUse(ctx, h.users["member"], h.ws); apperr.KindOf(err) != apperr.Forbidden {
			t.Errorf("a member asks what private subnotebooks take: %v", err)
		}

		// Whoever leaves the subnotebook without leaving the notebook is not brought
		// back by its being opened and closed again.
		must(t, h.svc.SetPrivate(ctx, h.users["author"], h.ws, h.subnotebook, false, nil))
		if _, ok := h.sees("member")[h.plan]; !ok {
			t.Error("the opened subnotebook is not there for a member")
		}
		h.private()
		if _, ok := h.sees("co")[h.plan]; ok {
			t.Error("someone kept the first time was kept the second, when they were not named")
		}
		if _, ok := h.sees("guest")[h.plan]; !ok {
			t.Error("its guest lost it")
		}
		events, err := h.svc.SubnotebookEvents(ctx, h.users["author"], h.ws, h.subnotebook)
		must(t, err)
		if len(events) != 3 || events[0].Kind != syncer.EventMadePrivate || events[1].Kind != syncer.EventMadeShared {
			t.Errorf("its history: %+v", events)
		}
		if _, err := h.svc.SubnotebookEvents(ctx, h.users["owner"], h.ws, h.subnotebook); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("its history to someone not in it: %v", err)
		}
	})
}

func TestAPersonalNotebookHasNoPrivateSubnotebooks(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		h := newHouse(t, d)
		own, id := h.in(h.personal("author")), uuid.NewString()
		own.all("author", op("subnotebook", id, later(0), newSubnotebook("Alone")))
		if err := h.svc.SetPrivate(context.Background(), h.users["author"], own.ws, id, true, nil); apperr.KindOf(err) != apperr.Forbidden {
			t.Errorf("a private subnotebook in a personal notebook: %v", err)
		}
	})
}

func TestASubnotebookHandedOver(t *testing.T) {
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
			if err := h.svc.HandOver(ctx, h.users[c.by], h.ws, h.subnotebook, h.users[c.to]); apperr.KindOf(err) != c.want {
				t.Errorf("%s hands it to %s: %v", c.by, c.to, err)
			}
		}
		must(t, h.svc.HandOver(ctx, h.users["author"], h.ws, h.subnotebook, h.users["co"]))
		if owner, _, private := h.ownerOf(h.subnotebook); owner != h.users["co"] || !private {
			t.Errorf("it is %s's, private: %v", owner, private)
		}
		h.all("author", op("note", h.plan, later(9), map[string]any{"title": "Still an editor"}))
		if res := h.push("author", op("subnotebook", h.subnotebook, later(9), deletedNow())); res[0].Status != "rejected" {
			t.Errorf("whose it was deleted it: %+v", res[0])
		}
		if len(h.told) != 1 || h.told[0].From != h.users["author"] || h.told[0].To != h.users["co"] || h.told[0].By != h.users["author"] || h.told[0].Name != secret {
			t.Errorf("told %+v", h.told)
		}
		// Whoever runs the server can give it to a member, whoever they are in it.
		must(t, h.svc.HandOverAsServer(ctx, h.subnotebook, h.users["admin"]))
		if owner, _, _ := h.ownerOf(h.subnotebook); owner != h.users["admin"] {
			t.Errorf("it is %s's after the command", owner)
		}
		if _, ok := h.sees("admin")[h.plan]; !ok {
			t.Error("its new owner does not see it")
		}
		events, err := h.svc.SubnotebookEvents(ctx, h.users["co"], h.ws, h.subnotebook)
		must(t, err)
		if len(events) != 3 || events[0].Kind != syncer.EventHandedOver || events[0].Fields["to"] != h.users["admin"] || events[0].ActorID != "" {
			t.Errorf("its history: %+v", events)
		}
	})
}

// Subnotebooks whose owner left the notebook.
func TestSubnotebooksOfSomeoneWhoLeft(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()

		t.Run("open", func(t *testing.T) {
			h := newHouse(t, d)
			h.leaves("author")
			must(t, h.svc.SettleSubnotebooks(ctx, h.ws))
			if owner, notebook, _ := h.ownerOf(h.subnotebook); owner != h.users["owner"] || notebook != h.ws {
				t.Errorf("it is %s's in %s, want the first owner's", owner, notebook)
			}
			if len(h.told) != 1 || h.told[0].To != h.users["owner"] || h.told[0].By != "" {
				t.Errorf("told %+v", h.told)
			}
			seq := h.seq()
			must(t, h.svc.SettleSubnotebooks(ctx, h.ws))
			if h.seq() != seq || len(h.told) != 1 {
				t.Error("settling again did something")
			}
		})

		t.Run("of someone who is a guest now", func(t *testing.T) {
			h := newHouse(t, d)
			mine := uuid.NewString()
			h.all("author", op("subnotebook", mine, later(0), newSubnotebook("Mine alone")))
			must(t, h.svc.SetPrivate(ctx, h.users["author"], h.ws, mine, true, nil))
			must(t, h.st.UpdateMemberRole(ctx, sqlitedb.UpdateMemberRoleParams{NotebookID: h.ws, UserID: h.users["author"], Role: "guest"}))
			must(t, h.svc.SettleAll(ctx))
			if owner, _, _ := h.ownerOf(h.subnotebook); owner != h.users["owner"] {
				t.Errorf("the open one is %s's", owner)
			}
			if owner, notebook, _ := h.ownerOf(mine); owner != h.users["author"] || notebook != h.ws {
				t.Errorf("the private one is %s's in %s", owner, notebook)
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
			must(t, h.svc.SettleSubnotebooks(ctx, h.ws))
			if owner, notebook, private := h.ownerOf(h.subnotebook); owner != h.users["co"] || notebook != h.ws || !private {
				t.Errorf("it is %s's in %s, private: %v", owner, notebook, private)
			}
			if strings.Count(h.holds("co"), secret) != strings.Count(before, secret) {
				t.Error("the subnotebook the editor has is not as it was")
			}
			if len(h.told) != 1 || h.told[0].Personal != h.personal("author") {
				t.Errorf("told %+v", h.told)
			}

			// The one who left has a copy of their own.
			own := h.in(h.personal("author"))
			got := own.holds("author")
			for _, id := range []string{h.ws, h.subnotebook, h.plan, h.note, h.under, h.picture, h.version, h.attachment, h.drawing, h.shape, h.users["co"]} {
				if strings.Contains(got, id) {
					t.Errorf("the copy names %s, which is the other subnotebook's", id)
				}
			}
			rows := map[string]map[string]any{}
			snap, err := h.svc.Bootstrap(ctx, h.users["author"], own.ws)
			must(t, err)
			count := map[string]int{}
			for _, r := range snap.Rows {
				count[r.Entity]++
				if r.Entity != "note" || strings.HasPrefix(r.Fields["title"].(string), "Korrin") {
					rows[r.Entity] = r.Fields
				}
				if r.Entity == "drawing_shape" {
					rows[r.Fields["kind"].(string)] = map[string]any{"id": r.ID, "from_id": r.Fields["from_id"]}
				}
				if r.Entity == "note" && r.Fields["title"] == "Arrival" {
					rows["plan"] = r.Fields
				}
				if r.Entity == "note" && r.Fields["title"] == "Her brother" {
					rows["under"] = r.Fields
				}
				rows[r.ID] = r.Fields
			}
			for entity, n := range map[string]int{"subnotebook": 1, "note": 3, "note_field": 1, "note_attachment": 1, "note_drawing": 1,
				"drawing_shape": 2, "folder": 1, "file": 1, "file_version": 1, "note_file": 1, "dictionary_word": 1, "note_thread": 0, "note_comment": 0} {
				if count[entity] != n {
					t.Errorf("the copy has %d of %s, want %d", count[entity], entity, n)
				}
			}
			if t.Failed() {
				t.FailNow()
			}
			body, _ := rows["plan"]["body"].(string)
			if !strings.Contains(body, "The "+secret+" sank.") || rows[rows["plan"]["parent_id"].(string)]["title"] != "Korrin "+secret {
				t.Errorf("the note with a picture: %v", rows["plan"])
			}
			// Its picture is the copy's own file, seen in the copy.
			_, after, _ := strings.Cut(body, "/api/v1/notebooks/"+own.ws+"/file-versions/")
			version, _, _ := strings.Cut(after, "/")
			file, _, err := h.svc.FileVersion(ctx, h.users["author"], own.ws, version)
			if err != nil || file.Fields["storage_key"] != "bytes-1" {
				t.Errorf("the picture in the text: %v, %v", file, err)
			}
			if link, _ := rows["under"]["body"].(string); !strings.Contains(link, "[Korrin](/subnotebooks/") || rows[rows["under"]["parent_id"].(string)]["title"] != "Korrin "+secret {
				t.Errorf("the note under: %v", rows["under"])
			}
			// So is the note's own picture, and its arrow starts on the copied
			// shape.
			if rows["note"]["picture_id"] == nil || rows[fmt.Sprint(rows["note"]["picture_id"])]["storage_key"] != "bytes-2" {
				t.Errorf("the note's picture: %v", rows["note"]["picture_id"])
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
			if own.count("note_updates", "note_id = ?", plan) == 0 {
				t.Error("the copied note has no live document")
			}
			own.all("author", op("note", plan, later(20), map[string]any{"title": "Arrival again"}))
			if h.rowFieldsAs("co", "note", h.plan)["title"] != "Arrival" {
				t.Error("changing the copy changed the subnotebook")
			}
		})

		t.Run("private and theirs alone", func(t *testing.T) {
			h := newHouse(t, d)
			h.private()
			before, rows := map[string]int{}, 0
			for table, of := range subnotebookRows {
				before[table] = h.count(table, of, h.subnotebook)
				rows += before[table]
			}
			if rows < 15 {
				t.Fatalf("the subnotebook has %d rows", rows)
			}
			h.leaves("author")
			must(t, h.svc.SettleSubnotebooks(ctx, h.ws))
			owner, notebook, private := h.ownerOf(h.subnotebook)
			if owner != h.users["author"] || notebook != h.personal("author") || private {
				t.Errorf("it is %s's in %s, private: %v", owner, notebook, private)
			}
			for table, of := range subnotebookRows {
				if n := h.count(table, of, h.subnotebook); n != before[table] {
					t.Errorf("%s: %d rows, had %d", table, n, before[table])
				}
				if n := h.count(table, "notebook_id <> '"+notebook+"' AND "+of, h.subnotebook); n != 0 {
					t.Errorf("%s: %d rows are still the old notebook's", table, n)
				}
			}
			if n := h.count("change_log", "notebook_id = ? AND scope = ?", h.ws, h.subnotebook); n != 0 {
				t.Errorf("the old notebook's log has %d lines about it", n)
			}
			if n := h.count("note_files", "note_id = ?", h.elsewhere); n != 0 {
				t.Error("a note of the old notebook shows a file that left it")
			}
			own := h.in(notebook)
			mine := own.sees("author")
			if mine[h.subnotebook] == nil || mine[h.plan] == nil || mine[h.note] == nil {
				t.Errorf("it is not whole: %v", mine[h.subnotebook])
			}
			// Its pictures' addresses name the notebook it was in.
			for entity, id := range map[string]string{"file_version": h.version, "note_attachment": h.attachment} {
				if at, err := h.svc.Where(ctx, h.users["author"], h.ws, entity, id); err != nil || at != notebook {
					t.Errorf("%s is looked for in %s, %v", entity, at, err)
				}
				if at, err := h.svc.Where(ctx, h.users["owner"], h.ws, entity, id); err != nil || at != h.ws {
					t.Errorf("someone else finds %s in %s, %v", entity, at, err)
				}
			}
			// The same word again is the same row.
			own.all("author", op("dictionary_word", syncer.WordID(notebook, h.subnotebook, secret), later(20), wordIn("subnotebook_id", h.subnotebook, secret, false)))
			if n := h.count("dictionary_words", "subnotebook_id = ?", h.subnotebook); n != 1 {
				t.Errorf("%d words, want the one", n)
			}
			own.all("author", op("note_update", uuid.NewString(), later(20), noteRow(h.plan, edit(t, 9, "More."))))
			if len(h.told) != 1 || h.told[0].To != h.told[0].From || h.told[0].Personal != notebook {
				t.Errorf("told %+v", h.told)
			}
		})

		t.Run("private, of a deleted account", func(t *testing.T) {
			h := newHouse(t, d)
			h.private()
			must(t, h.st.PutSubnotebookPerson(ctx, sqlitedb.PutSubnotebookPersonParams{SubnotebookID: h.subnotebook, UserID: h.users["guest"], Role: "editor", Now: store.Now()}))
			must(t, h.st.PurgeNotebook(ctx, h.personal("author")))
			h.leaves("author")
			start := h.seq()
			must(t, h.svc.SettleSubnotebooks(ctx, h.ws))
			if n := h.count("subnotebooks", "id = ?", h.subnotebook); n != 0 {
				t.Error("nobody's subnotebook is still there")
			}
			for table, of := range map[string]string{"notes": "id = '" + h.note + "'", "files": "id = '" + h.picture + "'", "change_log": "scope = '" + h.subnotebook + "'"} {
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

// Deleting a notebook sends others' private subnotebooks to their own.
func TestPrivateSubnotebooksOutliveTheirNotebook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		h := newHouse(t, d)
		h.private("co")
		must(t, h.svc.ReturnPrivateSubnotebooks(ctx, h.ws, h.users["owner"]))
		if owner, notebook, _ := h.ownerOf(h.subnotebook); owner != h.users["author"] || notebook != h.personal("author") {
			t.Errorf("it is %s's in %s", owner, notebook)
		}
		if _, notebook, _ := h.ownerOf(h.other); notebook != h.ws {
			t.Error("an open subnotebook left the notebook")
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

// An editor made a reader in one of three subnotebooks, with a week of writing
// waiting for all of them: their device loads afresh, sends it all, and what
// it may not change is refused one by one, while the rest lands.
func TestAChangedRoleStrandsNoDevice(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		var subnotebooks, notes []string
		for _, name := range []string{"First", "Second", "Third"} {
			p := w.subnotebook(name)
			subnotebooks, notes = append(subnotebooks, p), append(notes, w.note(p, "Plan").ID)
			w.share(p, true)
		}
		had, err := w.svc.Bootstrap(ctx, w.users["guest"], w.ws)
		must(t, err)
		var waiting []syncer.Op
		in, own := map[string]string{}, map[string]string{} // op -> subnotebook, and -> the new note it is about
		for day := range 7 {
			for i, p := range subnotebooks {
				made := uuid.NewString()
				for _, o := range []syncer.Op{
					op("note", made, later(day), newNote(p, nil, "New")),
					op("note", notes[i], later(day), map[string]any{"title": "Renamed"}),
					op("note_update", uuid.NewString(), later(day), noteRow(notes[i], edit(t, uint64(100+10*day+i), "Written away."))),
					op("note_update", uuid.NewString(), later(day), noteRow(made, edit(t, uint64(500+10*day+i), "In a new one."))),
				} {
					w.signed("guest", o)
					in[o.OpID] = p
					if i == 1 && (o.ID == made || o.Entity == "note_update" && strings.Contains(string(o.Fields["note_id"]), made)) {
						own[o.OpID] = made
					}
					waiting = append(waiting, o)
				}
			}
		}
		must(t, w.st.InTx(ctx, func(q store.Queries) error {
			if err := q.PutSubnotebookPerson(ctx, sqlitedb.PutSubnotebookPersonParams{SubnotebookID: subnotebooks[1], UserID: w.users["guest"], Role: "reader", Now: store.Now()}); err != nil {
				return err
			}
			return store.ResetMember(ctx, q, w.ws, w.users["guest"])
		}))
		before := w.count("notes", "subnotebook_id = ?", subnotebooks[1])

		// On the copy from before, nothing at all is taken.
		if _, _, err := w.svc.PushFrom(ctx, w.users["guest"], w.ws, had.Seq, waiting); apperr.KindOf(err) != apperr.Gone {
			t.Fatalf("a push on the copy from before: %v", err)
		}
		if n := w.count("notes", "title = 'New'"); n != 0 {
			t.Fatalf("%d new notes landed with it", n)
		}
		now, err := w.svc.Bootstrap(ctx, w.users["guest"], w.ws)
		must(t, err)
		if now.Subnotebooks[subnotebooks[1]] != "reader" || now.Subnotebooks[subnotebooks[0]] != "editor" {
			t.Errorf("the device is told of its roles: %v", now.Subnotebooks)
		}
		res, _, err := w.svc.PushFrom(ctx, w.users["guest"], w.ws, now.Seq, waiting)
		must(t, err)
		if len(res) != len(waiting) {
			t.Fatalf("%d answers to %d ops", len(res), len(waiting))
		}
		for i, r := range res {
			if in[r.OpID] != subnotebooks[1] || own[r.OpID] != "" {
				wantStatus(t, r, "applied")
			} else if r.Status != "rejected" || r.Code != syncer.NotAllowedCode {
				t.Errorf("%s in the subnotebook they only read: %s %s (%s)", waiting[i].Entity, r.Status, r.Code, r.Message)
			}
		}
		if n := w.count("notes", "subnotebook_id = ?", subnotebooks[1]); n != before {
			t.Errorf("the subnotebook they only read has %d notes, had %d", n, before)
		}
		// What was new there is kept with its words, as their own.
		for _, id := range own {
			if got := w.rowFields("note", id); got["subnotebook_id"] != nil || got["unfiled_by"] != w.users["guest"] || !strings.Contains(got["body"].(string), "In a new one.") {
				t.Errorf("a new note of theirs: %v", got)
			}
		}
		if got := w.rowFields("note", notes[1]); got["title"] != "Plan" || got["body"] != "" {
			t.Errorf("its note changed: %v", got)
		}
		if got := w.rowFields("note", notes[2]); got["title"] != "Renamed" || !strings.Contains(got["body"].(string), "Written away.") {
			t.Errorf("the note in a subnotebook they still write: %v", got)
		}
	})
}

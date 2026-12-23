package syncer_test

import (
	"cmp"
	"context"
	"encoding/base64"
	"fmt"
	"maps"
	"math/rand/v2"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// afterDays sets the server's clock ahead and empties the trash of what is due.
func (w *world) afterDays(days int) {
	w.t.Helper()
	w.svc.SetNow(func() time.Time {
		return time.Now().Add(time.Duration(days) * 24 * time.Hour).UTC().Truncate(time.Microsecond)
	})
	_, err := w.svc.Purge(context.Background())
	must(w.t, err)
}

func (w *world) pictureOf(version string) string {
	return "![Coast](/api/v1/libraries/" + w.ws + "/file-versions/" + version + "/file)"
}

func (n *novel) role(who, role string) {
	n.t.Helper()
	must(n.t, n.st.PutProjectPerson(context.Background(), sqlitedb.PutProjectPersonParams{ProjectID: n.book, UserID: n.users[who], Role: role, Now: store.Now()}))
}

// history is every version of a section's text.
func (n *novel) history(id string) []string {
	n.t.Helper()
	versions, err := n.svc.SectionVersions(context.Background(), n.users["owner"], n.ws, id)
	must(n.t, err)
	var out []string
	for _, v := range versions {
		out = append(out, v.Body)
	}
	return out
}

// A restore writes over a scene that is in the trash too, and brings it back.
// What the scene said there is in the draft made first, and undoing the
// restore puts it back in the trash with its own text and synopsis.
func TestARestoreKeepsWhatIsInTheTrash(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		draft := n.freeze("Draft 1")
		n.types("owner", n.one, "She came ashore.\n\nNobody saw her.\n\nThe letter had a wax seal.")
		n.all("owner",
			op("section", n.one, later(1), map[string]any{"synopsis": "She finds the letter.", "title": "The letter"}),
			op("section", n.one, later(2), deletedNow()))
		book := n.text(n.book)
		row := n.rowFields("section", n.one)

		before := n.restore(draft)
		if f := n.rowFields("section", n.one); f["deleted_at"] != nil || f["body"] != "She came ashore.\n\nNobody saw her." || f["synopsis"] != "She lands." {
			t.Errorf("restored, the scene is %v", f)
		}
		sections, err := n.svc.DraftSections(ctx, n.users["owner"], n.ws, before)
		must(t, err)
		i := slices.IndexFunc(sections, func(x syncer.DraftSection) bool { return x.ID == n.one })
		if i < 0 || !sections[i].Trashed || sections[i].Synopsis != "She finds the letter." || !strings.Contains(n.contents(before), "wax seal") {
			t.Fatalf("the draft made first holds\n%s", n.contents(before))
		}
		if f := n.rowFields("draft", before); f["sections"] != int64(3) || f["words"] != int64(4) {
			t.Errorf("it counts what was in the trash: %v", f)
		}

		n.restore(before)
		f := n.rowFields("section", n.one)
		if f["deleted_at"] == nil {
			t.Error("undone, the scene is not in the trash")
		}
		delete(f, "deleted_at")
		delete(row, "deleted_at")
		if !maps.Equal(f, row) {
			t.Errorf("undone, the scene in the trash is\n%v, and was\n%v", f, row)
		}
		if got := n.text(n.book); got != book {
			t.Errorf("undone, the book is\n%s\nand was\n%s", got, book)
		}

		// It stays there for its whole time again, and is made anew after that.
		n.afterDays(29)
		if n.count("sections", "id = ?", n.one) != 1 {
			t.Error("the trash let it go early")
		}
		n.afterDays(31)
		if n.count("sections", "id = ?", n.one) != 0 {
			t.Fatal("it is still in the trash")
		}
		n.restore(before)
		if f := n.rowFields("section", n.one); f["deleted_at"] == nil || !strings.Contains(fmt.Sprint(f["body"]), "wax seal") {
			t.Errorf("gone for good and restored, the scene is %v", f)
		}
	})
}

// A scene in the trash comes with the chapter it is in there, and a live scene
// whose chapter is in the trash goes back under it.
func TestARestoreKeepsWhereThingsAreInTheTrash(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		draft := n.freeze("Draft 1")
		part := uuid.NewString()
		n.all("owner",
			op("section", part, later(1), merge(newSection(n.book, "Part One"), map[string]any{"kind": "part", "sort_key": "a2"})),
			op("section", n.chapter, later(2), map[string]any{"parent_id": part}),
			op("section", n.one, later(3), deletedNow()),
			op("section", part, later(4), deletedNow()))
		where := func() string {
			var out strings.Builder
			for _, id := range []string{part, n.chapter, n.one, n.two} {
				f := n.rowFields("section", id)
				_, _ = fmt.Fprintf(&out, "%v %v %v\n", f["title"], f["parent_id"], f["deleted_at"] != nil)
			}
			return out.String()
		}
		was := where()
		n.restore(n.restore(draft))
		if got := where(); got != was {
			t.Errorf("undone it is\n%s\nand was\n%s", got, was)
		}
	})
}

// One scene put back as it was minutes ago is an edit that its device says is
// a restore: what it wrote over is a version of its own, though it was typed
// in the same sitting.
func TestASceneRestoredWhileItIsWrittenKeepsItsHistory(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		var ps []string
		for i := range 20 {
			ps = append(ps, fmt.Sprintf("Paragraph %d. %s", i, strings.TrimSpace(strings.Repeat("The harbor lay quiet under rain and she waited. ", 6))))
		}
		was := strings.Join(ps, "\n\n")
		n.types("owner", n.one, was)
		at := time.Now().Add(24 * time.Hour)
		n.svc.SetNow(func() time.Time { return at.UTC().Truncate(time.Microsecond) })
		ps[7] = "She read the letter again by the lamp, and by morning only the wax seal was left."
		now := strings.Join(ps, "\n\n")
		n.types("owner", n.one, now)

		at = at.Add(time.Minute)
		back := n.typing("owner", n.one, was)
		back.Restore = true
		n.all("owner", back)
		if got := n.history(n.one); !slices.Equal(got[:3], []string{was, now, was}) {
			t.Errorf("after the restore its history has %d versions, and not the text it wrote over", len(got))
		}
		// Typing goes on in the version the restore began.
		at = at.Add(time.Minute)
		n.types("owner", n.one, was+"\n\nMore.")
		if got := n.history(n.one); !slices.Equal(got[:2], []string{was + "\n\nMore.", now}) {
			t.Errorf("after more typing its history has %d versions", len(got))
		}
	})
}

// A file of the project's that is no picture of its text stays its owner's and
// co-authors': an editor who names it in a scene does not get to read it by a
// draft of that scene, nor do readers once that is restored.
func TestADraftShowsNoPrivateFile(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		file, version := fileOf(t)(n.svc.CreateFile(ctx, n.users["owner"], n.ws,
			syncer.NewFile{ProjectID: n.book, Name: "contract.pdf", Mime: "application/pdf", StorageKey: "k", Size: 40}, syncer.Limits{}))
		n.role("guest", "editor")
		hidden := func(when string) {
			t.Helper()
			if _, _, err := n.svc.FileVersion(ctx, n.users["guest"], n.ws, version); apperr.KindOf(err) != apperr.NotFound {
				t.Errorf("%s, the file answers %v", when, err)
			}
			if f := n.rowFields("file", file); f["in_text"] != false {
				t.Errorf("%s, the file is part of the text", when)
			}
		}
		u := edit(t, 99, "The gate was *shut*.\n\n"+n.pictureOf(version), n.rows[n.two]...)
		n.rows[n.two] = append(n.rows[n.two], u)
		n.all("guest", op("section_update", uuid.NewString(), later(1), sectionRow(n.two, u)))
		hidden("named in a scene")
		draft := n.freeze("Draft 1")
		hidden("in a draft")
		n.types("owner", n.two, "The gate was *shut*.")
		n.restore(draft)
		hidden("in a draft that was restored, to an editor")
		n.role("guest", "reader")
		hidden("restored, to a reader")

		// Neither does the draft keep it once it is deleted, nor bring it back.
		n.all("owner", op("file", file, later(3), deletedNow()), op("section", n.two, later(4), map[string]any{"body": "The gate was *shut*."}))
		n.restore(draft)
		if n.rowFields("file", file)["deleted_at"] == nil {
			t.Error("the restore took it out of the trash")
		}
		n.afterDays(40)
		if n.count("files", "id = ?", file) != 0 {
			t.Error("the draft keeps it in the trash")
		}
	})
}

// A device may send a draft before the picture it shows: the file is the
// draft's all the same once it comes.
func TestAPictureThatComesAfterItsDraft(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		id := uuid.NewString()
		n.types("owner", n.one, "She came ashore.\n\n"+n.pictureOf(id))
		n.freeze("Draft 1")
		up, err := n.svc.CreateFile(ctx, n.users["owner"], n.ws,
			syncer.NewFile{ProjectID: n.book, FileID: uuid.NewString(), VersionID: id, Name: "coast.png", Mime: "image/png", StorageKey: "k", Size: 40}, syncer.Limits{})
		file, _ := fileOf(t)(up, err)
		n.types("owner", n.one, "She came ashore.")
		n.all("owner", op("file", file, later(1), deletedNow()))
		n.afterDays(40)
		if n.count("files", "id = ?", file) != 1 {
			t.Error("the purge took the picture of a draft")
		}
	})
}

// A draft in one library can name a file of another, and does not keep it.
func TestADraftHoldsNoOtherProjectsFile(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		file, version := fileOf(t)(n.svc.CreateFile(ctx, n.users["owner"], n.ws,
			syncer.NewFile{ProjectID: n.book, Name: "x.png", Mime: "image/png", StorageKey: "k", Size: 40}, syncer.Limits{}))
		n.types("owner", n.one, n.pictureOf(version)) // a picture of its own book
		n.join("stranger", "member")
		own := n.in(n.personal("stranger"))
		project := uuid.NewString()
		own.all("stranger", op("project", project, later(0), newProject("Mine")))
		text := own.pictureOf(version)
		must(t, own.svc.AddDraftTexts(ctx, own.users["stranger"], own.ws, project, []syncer.DraftText{{Hash: hashOf(text), Text: text}}))
		_, _, err := own.svc.MakeDraft(ctx, own.users["stranger"], own.ws, syncer.NewDraft{ProjectID: project, Name: "Hold",
			Sections: []syncer.DraftSection{{ID: uuid.NewString(), Kind: "scene", SortKey: "a0", Hash: hashOf(text)}}})
		must(t, err)
		n.all("owner", op("file", file, later(1), deletedNow()))
		n.afterDays(40)
		if n.count("files", "id = ?", file) != 0 {
			t.Error("the file is kept by a draft of someone else's project")
		}
	})
}

// Restoring what is there already makes one draft of it and not more, whoever
// lost an answer on the way, and a synopsis is kept once.
func TestRestoresOfTheSameBookAddNothing(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		n.all("owner", op("section", n.two, later(2), map[string]any{"synopsis": "She lands."}))
		draft := n.freeze("Draft 1")
		if got := n.count("draft_texts", "body = 'She lands.'"); got != 1 {
			t.Errorf("a synopsis of two scenes is kept %d times", got)
		}
		n.types("owner", n.one, "Written over.")
		n.restore(draft)
		last := n.restore(draft)
		drafts, rows := n.count("drafts", "1 = 1"), n.count("draft_sections", "1 = 1")
		asked := uuid.NewString()
		seq := n.seq()
		for range 3 {
			rec, err := n.svc.RestoreDraft(ctx, n.users["owner"], n.ws, draft, asked, nil)
			must(t, err)
			if rec.ID != last {
				t.Errorf("it answers %s, and the last draft of the same book is %s", rec.ID, last)
			}
		}
		if n.count("drafts", "1 = 1") != drafts || n.count("draft_sections", "1 = 1") != rows || n.seq() != seq {
			t.Error("restoring what is there already adds rows")
		}
		// Asked again under that ID after the book went on, it was done.
		n.types("owner", n.one, "Written since.")
		was := n.bodyOf(n.one)
		_, err := n.svc.RestoreDraft(ctx, n.users["owner"], n.ws, draft, asked, nil)
		must(t, err)
		if got := n.bodyOf(n.one); got != was || !strings.Contains(got, "Written since.") {
			t.Errorf("a restore sent twice was done twice: %q", got)
		}
		// Changed, or made by someone else, it is another.
		if again := n.restore(draft); again == last {
			t.Error("a changed book was not kept")
		}
		n.restore(draft)
		drafts = n.count("drafts", "1 = 1")
		_, err = n.svc.RestoreDraft(ctx, n.users["member"], n.ws, draft, "", nil)
		must(t, err)
		if n.count("drafts", "1 = 1") != drafts+1 {
			t.Error("someone was given another's draft for theirs")
		}
	})
}

// A restore asks to write what it writes: a few bytes where nothing differs,
// and more than the text where it does. Refused, it does nothing.
func TestARestoreIsChargedForWhatItWrites(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		long := strings.TrimSpace(strings.Repeat("The harbor lay quiet under rain. ", 2000))
		n.types("owner", n.one, long)
		draft := n.freeze("Draft 1")
		most := 0
		restore := func(limit int) error {
			most = 0
			_, err := n.svc.RestoreDraft(ctx, n.users["owner"], n.ws, draft, "", func(bytes int) error {
				if most = bytes; bytes > limit {
					return apperr.New(apperr.TooMany, "Enough.")
				}
				return nil
			})
			return err
		}
		must(t, restore(1<<30))
		if most > 10_000 {
			t.Errorf("a restore that changes nothing costs %d", most)
		}
		n.types("owner", n.one, "Short.")
		book, drafts := n.text(n.book), n.count("drafts", "1 = 1")
		if err := restore(len(long)); apperr.KindOf(err) != apperr.TooMany {
			t.Errorf("past what may be written it answers %v", err)
		}
		if n.text(n.book) != book || n.count("drafts", "1 = 1") != drafts {
			t.Error("a restore that was refused changed something")
		}
		must(t, restore(1<<30))
		if most < 3*len(long) || most > 6*len(long) {
			t.Errorf("a restore of %d characters costs %d", len(long), most)
		}
	})
}

// Every scene a restore changes may have a document that is full: each is
// merged in turn, and the restore is made at the first asking.
func TestARestoreWithSeveralFullScenes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		draft := n.freeze("Draft 1")
		was := n.text(n.book)
		for i, id := range []string{n.matter, n.one, n.two} {
			big := strings.Repeat("A long paragraph of a long scene that goes on and on. ", 8000)
			u := edit(t, uint64(77+i), "Changed since.\n\n"+big, n.rows[id]...)
			n.all("owner", op("section_update", uuid.NewString(), later(2), sectionRow(id, u)))
			// Copies of the same row weigh it down past its bound.
			for range 40 {
				_, err := d.ExecContext(ctx, rebind(d, "INSERT INTO section_updates (id, library_id, section_id, data, clocks, created_at, updated_at) VALUES (?, ?, ?, ?, '{}', ?, ?)"),
					uuid.NewString(), n.ws, id, encode(u), time.Now().UTC(), time.Now().UTC())
				must(t, err)
			}
		}
		n.restore(draft)
		if got := n.text(n.book); got != was {
			t.Errorf("restored it is %d characters long and was %d", len(got), len(was))
		}
	})
}

// A book past what a draft may hold can't be kept by name, but one that has a
// draft from when it was smaller can be restored, and that undone.
func TestARestoreOfABookTooLongForADraft(t *testing.T) {
	d := dbtest.Open(t)
	n := newNovel(t, d)
	draft := n.freeze("Draft 1")
	var ops []syncer.Op
	for i := range 5000 {
		ops = append(ops, op("section", uuid.NewString(), later(2), merge(newSection(n.book, fmt.Sprint(i)), map[string]any{"sort_key": fmt.Sprintf("b%05dV", i)})))
	}
	for part := range slices.Chunk(ops, 500) {
		n.all("owner", part...)
	}
	if _, err := n.make("owner", syncer.NewDraft{Name: "Too long"}); apperr.KindOf(err) != apperr.Invalid {
		t.Errorf("a draft of 5,004 sections: %v", err)
	}
	live := func() int { return n.count("sections", "deleted_at IS NULL") }
	before := n.restore(draft)
	if got := live(); got != 4 {
		t.Errorf("restored it has %d sections", got)
	}
	n.restore(before)
	if got := live(); got != 5004 {
		t.Errorf("undone it has %d sections", got)
	}
}

// A NUL in a live document is in no text the server keeps, nor in a draft's.
func TestADraftOfATextWithANUL(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		n := newNovel(t, d)
		n.all("owner", op("section_update", uuid.NewString(), later(1), sectionRow(n.two, edit(t, 31, "Dig\x00 first.", n.rows[n.two]...))))
		draft := n.freeze("Draft 1")
		if !strings.Contains(n.contents(draft), `"Dig first."`) {
			t.Errorf("it holds\n%s", n.contents(draft))
		}
		n.restore(draft)
	})
}

// bodyOf is a section's text as the database has it.
func (n *novel) bodyOf(id string) (s string) {
	n.t.Helper()
	must(n.t, n.st.DB().QueryRowContext(context.Background(), rebind(n.st.DB(), "SELECT body FROM sections WHERE id = ?"), id).Scan(&s))
	return s
}

// everywhere is every text the project has: live, in the trash, or in a draft.
// The history is left out, which thins.
func (n *novel) everywhere() string {
	n.t.Helper()
	return strings.Join(n.strings("SELECT body FROM sections UNION ALL SELECT synopsis FROM sections UNION ALL SELECT body FROM draft_texts"), " \n") + " "
}

func (n *novel) strings(query string, args ...any) []string {
	n.t.Helper()
	rows, err := n.st.DB().QueryContext(context.Background(), rebind(n.st.DB(), query), args...)
	must(n.t, err)
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var s string
		must(n.t, rows.Scan(&s))
		out = append(out, s)
	}
	must(n.t, rows.Err())
	return out
}

// shown is a book as the app shows it: what has no live parent is at the top,
// and of two with one key the one with the lower ID comes first.
func (w *world) shown(project string) string {
	w.t.Helper()
	inside := map[string][]map[string]any{}
	live := map[string]map[string]any{}
	for id, f := range w.sees("owner") {
		if f["project_id"] == project && f["kind"] != nil && f["synopsis"] != nil && f["deleted_at"] == nil {
			f["id"] = id
			live[id] = f
		}
	}
	for _, f := range live {
		parent, _ := f["parent_id"].(string)
		if live[parent] == nil {
			parent = ""
		}
		inside[parent] = append(inside[parent], f)
	}
	var out strings.Builder
	var walk func(parent string, depth int)
	walk = func(parent string, depth int) {
		list := inside[parent]
		slices.SortFunc(list, func(a, b map[string]any) int {
			return cmp.Or(strings.Compare(a["sort_key"].(string), b["sort_key"].(string)), strings.Compare(a["id"].(string), b["id"].(string)))
		})
		for _, f := range list {
			_, _ = fmt.Fprintf(&out, "%d %v %v/%v %q %q %v %v %v %q\n", depth, f["id"], f["kind"], f["role"], f["title"], f["synopsis"], f["numbered"], f["included"], f["sort_key"], f["body"])
			walk(f["id"].(string), depth+1)
		}
	}
	walk("", 1)
	return out.String()
}

// A long random walk of writing, moving, trashing, making, purging, freezing,
// restoring and undoing: a restore gives exactly what was frozen, and no word
// is ever nowhere. PRESTON_TEST_WALKS says how many to take, and
// PRESTON_TEST_WALK_FROM the first.
func TestNoRestoreLosesAWord(t *testing.T) {
	walks, _ := strconv.Atoi(os.Getenv("PRESTON_TEST_WALKS"))
	from, _ := strconv.Atoi(os.Getenv("PRESTON_TEST_WALK_FROM"))
	for seed := from; seed < from+cmp.Or(walks, 8); seed++ {
		t.Run(fmt.Sprint(seed), func(t *testing.T) {
			dbtest.Each(t, func(t *testing.T, d *db.DB) { newNovel(t, d).wander(uint64(seed)) })
		})
	}
}

func (n *novel) wander(seed uint64) {
	t := n.t
	t.Helper()
	ctx := context.Background()
	rng := rand.New(rand.NewPCG(seed, 7))
	at := time.Now()
	n.svc.SetNow(func() time.Time { return at.UTC().Truncate(time.Microsecond) })
	tick := func() string { at = at.Add(time.Second); return hlcAt(at, "a") }
	docOf := func(id string) (out [][]byte) {
		for _, data := range n.strings("SELECT data FROM section_updates WHERE section_id = ? AND deleted_at IS NULL ORDER BY created_at, id", id) {
			b, err := base64.StdEncoding.DecodeString(data)
			must(t, err)
			out = append(out, b)
		}
		return out
	}
	said := func(id string) string {
		rows := docOf(id)
		if len(rows) == 0 {
			return ""
		}
		doc, err := ydoc.Read(rows...)
		must(t, err)
		return ydoc.Markdown(doc)
	}
	type frozen struct{ id, text string }
	var drafts []frozen
	var words []string // all that the server took
	var late []syncer.Op
	purged := false
	did := "nothing"
	for step := range 60 {
		if !purged { // which takes words for good, as it should
			all := n.everywhere()
			for _, w := range words {
				if !strings.Contains(all, w+" ") {
					t.Fatalf("step %d, %s: %s is nowhere", step-1, did, w)
				}
			}
		}
		live := n.strings("SELECT id FROM sections WHERE project_id = ? AND deleted_at IS NULL ORDER BY id", n.book)
		some := func() string { return live[rng.IntN(len(live))] }
		word := func(kind string) string { return fmt.Sprintf("%s%dx%d", kind, seed, step) }
		switch k := rng.IntN(13); {
		case k < 4 && len(live) > 0:
			did = "typing"
			id := some()
			var ps []string
			if body := said(id); body != "" {
				ps = strings.Split(body, "\n\n")
			}
			w := word("word")
			ps = slices.Insert(ps, rng.IntN(len(ps)+1), w+" [to](/projects/x?section="+some()+")")
			o := op("section_update", uuid.NewString(), tick(), sectionRow(id, edit(t, uint64(1000+step), strings.Join(ps, "\n\n"), docOf(id)...)))
			if rng.IntN(4) == 0 {
				late = append(late, o) // on another device, away
			} else {
				words = append(words, w)
				n.all("owner", o)
			}
		case k == 4:
			did = "making"
			var parent any
			if len(live) > 0 && rng.IntN(2) == 0 {
				parent = some()
			}
			n.push("owner", op("section", uuid.NewString(), tick(), merge(newSection(n.book, fmt.Sprintf("T%d", step)), map[string]any{"parent_id": parent, "sort_key": fmt.Sprintf("c%dV", step)})))
		case k == 5 && len(live) > 0:
			did = "moving"
			n.push("owner", op("section", some(), tick(), map[string]any{"parent_id": some(), "title": fmt.Sprintf("R%d", step)}))
		case k == 6 && len(live) > 0:
			did = "deleting"
			n.push("owner", op("section", some(), tick(), map[string]any{"deleted_at": at}))
		case k == 7 && rng.IntN(3) == 0:
			did = "purging"
			at = at.Add(31 * 24 * time.Hour)
			_, err := n.svc.Purge(ctx)
			must(t, err)
			purged = true
		case k == 8 && len(late) > 0:
			did = "typing that was late"
			n.push("member", late...)
			late = nil
		case k == 9 && len(live) > 0:
			did = "freezing"
			drafts = append(drafts, frozen{n.freeze(fmt.Sprintf("D%d", step)), n.shown(n.book)})
		case k == 10 && len(live) > 0:
			did = "planning"
			id, w := some(), word("plan")
			words = append(words, w)
			was, _ := n.rowFields("section", id)["synopsis"].(string)
			n.all("owner", op("section", id, tick(), map[string]any{"synopsis": strings.TrimSpace(was + " " + w)}))
		case k >= 11 && len(drafts) > 0:
			f := drafts[rng.IntN(len(drafts))]
			did = "restoring " + f.id
			before := n.shown(n.book)
			id := n.restore(f.id)
			if got := n.shown(n.book); got != f.text {
				t.Fatalf("step %d: restored\n%s\nand it was\n%s", step, got, f.text)
			}
			drafts = append(drafts, frozen{id, before})
			for _, s := range n.strings("SELECT id FROM sections WHERE project_id = ? ORDER BY id", n.book) {
				if md := said(s); md != "" && md != n.bodyOf(s) {
					t.Fatalf("step %d: a document says %q and the section %q", step, md, n.bodyOf(s))
				}
			}
		}
	}
	checkTree(t, n.world)
}

// Restores, drafts and typing all at once lose nothing either.
func TestRestoresAndTypingAtOnce(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		n := newNovel(t, d)
		first := n.freeze("A")
		n.types("owner", n.one, "Another opening.\n\nNobody saw her.")
		second := n.freeze("B")
		var wg sync.WaitGroup
		errs := make([]error, 30)
		base := slices.Clone(n.rows[n.one])
		for i := range errs {
			wg.Go(func() {
				switch i % 3 {
				case 0:
					_, errs[i] = n.svc.RestoreDraft(ctx, n.users["owner"], n.ws, []string{first, second}[i/3%2], "", nil)
				case 1:
					_, _, errs[i] = n.svc.MakeDraft(ctx, n.users["member"], n.ws, syncer.NewDraft{ProjectID: n.book, Name: "x"})
				case 2:
					u, err := ydoc.Replace(base, ydoc.Parse(fmt.Sprintf("Another opening.\n\nNobody saw her.\n\ntoken%d.", i)), uint64(5000+i))
					if err != nil {
						errs[i] = err
						return
					}
					res, _, err := n.svc.Push(ctx, n.users["member"], n.ws, []syncer.Op{op("section_update", uuid.NewString(), later(i), sectionRow(n.one, u))})
					if err == nil && res[0].Status != "applied" {
						err = fmt.Errorf("%s", res[0].Message)
					}
					errs[i] = err
				}
			})
		}
		wg.Wait()
		for i, err := range errs {
			if err != nil {
				t.Errorf("%d: %v", i, err)
			}
		}
		all := n.everywhere()
		for i := 2; i < 30; i += 3 {
			if !strings.Contains(all, fmt.Sprintf("token%d.", i)) {
				t.Errorf("token%d is nowhere", i)
			}
		}
	})
}

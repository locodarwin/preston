package syncer_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/files"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// An entity or a field that is added has to be given a place in an export, or be left out
// of it on purpose.
func TestAnExportKnowsEveryField(t *testing.T) {
	known := syncer.Exchanged()
	for name, fields := range syncer.EntityFields() {
		for _, f := range fields {
			if _, ok := known[name][f]; !ok {
				t.Errorf("exchange.go says nothing of %s.%s: what becomes of it in an export and an import?", name, f)
			}
			delete(known[name], f)
		}
		if len(known[name]) > 0 {
			t.Errorf("exchange.go names fields that %s lacks: %v", name, known[name])
		}
		delete(known, name)
	}
	if len(known) > 0 {
		t.Errorf("exchange.go names entities that are none: %v", known)
	}
}

// packed is an export, as the bytes of its zip.
func (w *world) packed(role string, blobs *files.Store, of syncer.ExportOf) []byte {
	w.t.Helper()
	x, err := w.svc.Export(context.Background(), w.users[role], w.ws, of)
	must(w.t, err)
	var b bytes.Buffer
	z := syncer.NewZipSink(&b)
	must(w.t, x.Write(context.Background(), blobs, z))
	must(w.t, z.Close())
	return b.Bytes()
}

func opened(t *testing.T, zipped []byte) *syncer.ImportFile {
	t.Helper()
	f, err := syncer.OpenImport(context.Background(), bytes.NewReader(zipped), int64(len(zipped)))
	must(t, err)
	return f
}

func (w *world) imports(role string, blobs *files.Store, zipped []byte, into syncer.ImportInto) *syncer.Imported {
	w.t.Helper()
	did, err := w.svc.Import(context.Background(), w.users[role], w.ws, opened(w.t, zipped), into, blobs)
	must(w.t, err)
	return did
}

func unzipped(t *testing.T, zipped []byte) map[string]string {
	t.Helper()
	z, err := zip.NewReader(bytes.NewReader(zipped), int64(len(zipped)))
	must(t, err)
	out := map[string]string{}
	for _, f := range z.File {
		r, err := f.Open()
		must(t, err)
		b, err := io.ReadAll(r)
		must(t, err)
		out[f.Name] = string(b)
	}
	return out
}

type exportedRow struct {
	ID     string            `json:"id"`
	Made   string            `json:"made"`
	Change string            `json:"changed"`
	Path   string            `json:"path"`
	Doc    string            `json:"doc"`
	Hist   string            `json:"history"`
	Fields map[string]any    `json:"fields"`
	Clocks map[string]string `json:"clocks"`
}

type exportedHead struct {
	Notebook struct{ ID, Name string }
	By       struct{ ID, Name string }
	Rows     map[string][]exportedRow
}

func headOf(t *testing.T, zipped []byte) exportedHead {
	t.Helper()
	var head exportedHead
	must(t, json.Unmarshal([]byte(unzipped(t, zipped)["preston.json"]), &head))
	return head
}

var anyID = regexp.MustCompile(`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`)

// allOf is all that an export says, with every ID by what it is of, so that two exports of
// the same things say the same.
func allOf(t *testing.T, zipped []byte) map[string]string {
	t.Helper()
	head, in := headOf(t, zipped), unzipped(t, zipped)
	called := map[string]string{head.Notebook.ID: "<the notebook>", head.By.ID: "<me>"}
	str := func(r exportedRow, name string) string { s, _ := r.Fields[name].(string); return s }
	// Those that others are named after come first.
	for _, name := range []string{"subnotebook", "note_template", "note", "note_thread", "note_comment", "note_attachment", "note_field", "note_drawing",
		"drawing_shape", "folder", "file", "file_version", "note_file", "dictionary_word", "saved_search", "favorite", "notebook_theme"} {
		for _, r := range head.Rows[name] {
			of := ""
			switch name {
			case "note":
				of = r.Path
			case "note_thread":
				of = str(r, "quote")
			case "note_comment":
				of = r.Made
			case "note_attachment":
				of = r.Path
			case "drawing_shape":
				of = str(r, "kind") + " " + str(r, "text") + " " + str(r, "sort_key")
			case "file_version":
				of = fmt.Sprint(called[str(r, "file_id")], " ", r.Fields["number"])
			case "note_file":
				of = called[str(r, "note_id")] + " " + called[str(r, "file_id")]
			case "dictionary_word":
				of = str(r, "word")
			case "favorite":
				of = called[str(r, "note_id")] + called[str(r, "subnotebook_id")]
			default:
				of = str(r, "name")
			}
			label := "<" + name + " " + of + ">"
			if slices.Contains(slices.Collect(maps.Values(called)), label) {
				t.Fatalf("two things are called %s; give the test's own names", label)
			}
			called[r.ID] = label
		}
	}
	named := func(s string) string {
		return anyID.ReplaceAllStringFunc(s, func(id string) string {
			if is := called[id]; is != "" {
				return is
			}
			return id
		})
	}
	out := map[string]string{}
	for name, body := range in {
		switch {
		case name == "preston.json":
			for entity, rows := range head.Rows {
				for _, r := range rows {
					// When something was let go of is as new as the import.
					raw, err := json.MarshalIndent(r, "", " ")
					must(t, err)
					out[entity+" "+called[r.ID]] = named(string(raw))
				}
			}
		case strings.HasSuffix(name, ".yjs"):
			doc, err := ydoc.Read([]byte(body))
			must(t, err)
			out[named(name)] = named(ydoc.Canonical(doc))
		default:
			out[named(name)] = named(body)
		}
	}
	return out
}

func sameTold(t *testing.T, what string, was, is map[string]string) {
	t.Helper()
	for _, name := range slices.Sorted(maps.Keys(was)) {
		if now, ok := is[name]; !ok {
			t.Errorf("%s: %s is gone", what, name)
		} else if now != was[name] {
			t.Errorf("%s: %s was\n%s\nand is\n%s", what, name, was[name], now)
		}
	}
	for name := range is {
		if _, ok := was[name]; !ok {
			t.Errorf("%s: %s was not there before", what, name)
		}
	}
}

// everything is a notebook that has one of all there is, with every field set.
type everything struct {
	*world
	blobs           *files.Store
	house, garden   string
	roof, tiles     string
	loose, day      string
	picture, sketch string
	manual          string
}

func (e *everything) keep(body string) string {
	e.t.Helper()
	key, _, _, err := e.blobs.Save(strings.NewReader(body), 1<<20)
	must(e.t, err)
	return key
}

func (e *everything) onNote(note, name, mime, body string) string {
	e.t.Helper()
	id := uuid.NewString()
	_, err := e.svc.CreateAttachment(context.Background(), e.users["owner"], e.ws, syncer.NewAttachment{ID: id, NoteID: note, Filename: name,
		Mime: mime, StorageKey: e.keep(body), Size: int64(len(body))})
	must(e.t, err)
	return id
}

func withEverything(t *testing.T, d *db.DB) *everything {
	t.Helper()
	ctx := context.Background()
	w := newWorld(t, d)
	blobs, err := files.New(t.TempDir())
	must(t, err)
	e := &everything{world: w, blobs: blobs, house: uuid.NewString(), garden: uuid.NewString(), roof: uuid.NewString(), tiles: uuid.NewString(), loose: uuid.NewString()}
	me := w.users["owner"]
	n := 0
	at := func() string { n++; return hlcAt(time.Date(2026, 3, 1, 9, 0, n, 0, time.UTC), "phone") }
	when := "2026-03-02T10:00:00Z"
	template := uuid.NewString()
	templateFields := []any{map[string]any{"id": "due", "name": "Due", "kind": "date"}, map[string]any{"id": "see", "name": "See", "kind": "link"}}
	w.all("owner",
		op("subnotebook", e.house, at(), map[string]any{"name": "House", "description": "All of the house", "color": "teal", "icon": "house", "sort_by": "name",
			"language": "en-GB", "sort_key": "a1", "archived_at": when}),
		op("subnotebook", e.garden, at(), merge(newSubnotebook("Garden: beds?"), map[string]any{"sort_key": "a0"})),
		op("note_template", template, at(), map[string]any{"name": "Job", "color": "lime", "fields": templateFields, "body": "## Steps", "tags": []any{"job"}, "sort_key": "a0"}),
		op("note", e.roof, at(), merge(newNote(e.house, nil, "Roof / tiles?"), map[string]any{"aliases": []any{"Top"}, "tags": []any{"house/roof", "repair"},
			"icon": "hammer", "template_id": template, "sort_key": "a3"})),
		op("note", e.tiles, at(), merge(newNote(e.house, e.roof, ""), map[string]any{"sort_key": "a1"})),
		op("note", e.loose, at(), merge(newNote(nil, nil, "Loose"), map[string]any{"sort_key": "a5"})),
	)
	made, _, err := w.svc.Write(ctx, me, w.ws, syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"day": "2026-03-01"})})
	must(t, err)
	e.day = made.ID
	e.picture = e.onNote(e.roof, "Tile: red.png", "image/png", "\x89PNG red")
	e.sketch = e.onNote(e.roof, "drawing.svg", "image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg'/>")
	up, err := w.svc.CreateFile(ctx, me, w.ws, syncer.NewFile{SubnotebookID: e.house, Dirs: []string{"Manuals", "Old"}, Name: "Boiler.pdf", Mime: "application/pdf",
		StorageKey: e.keep("one"), Size: 3}, syncer.Limits{})
	must(t, err)
	e.manual = up.File.ID
	newer, err := w.svc.AddFileVersion(ctx, me, w.ws, e.manual, "application/pdf", e.keep("two!"), 4, syncer.Limits{}, false)
	must(t, err)
	_, err = w.svc.CreateFile(ctx, me, w.ws, syncer.NewFile{Name: "Kettle.pdf", Mime: "application/pdf", StorageKey: e.keep("three"), Size: 5}, syncer.Limits{})
	must(t, err)

	picture := func(id string) string { return "/api/v1/notebooks/" + w.ws + "/attachments/" + id + "/file" }
	drawing, box, circle, group := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	shape := func(id, kind, key string, more map[string]any) syncer.Op {
		return op("drawing_shape", id, at(), merge(map[string]any{"note_id": e.roof, "drawing_id": drawing, "kind": kind, "box": map[string]any{"x": 1, "y": 2.5, "w": 30, "h": 40},
			"points": nil, "text": "", "style": map[string]any{}, "from_id": nil, "to_id": nil, "image_id": nil, "sort_key": key, "deleted_at": nil}, more))
	}
	w.all("owner",
		op("note_drawing", drawing, at(), map[string]any{"note_id": e.roof, "name": "Plan", "grid": false, "snap": false, "made_by": me}),
		shape(group, "group", "a0", map[string]any{"style": map[string]any{"name": "Both"}}),
		shape(box, "rect", "a1", map[string]any{"text": "Wall", "style": map[string]any{"fill": "#1f6b4c", "in": group}}),
		shape(circle, "ellipse", "a2", map[string]any{"style": map[string]any{"in": group}}),
		shape(uuid.NewString(), "arrow", "a3", map[string]any{"from_id": box, "to_id": circle, "points": []any{[]any{0, 0}, []any{5, 5}}}),
		shape(uuid.NewString(), "image", "a4", map[string]any{"image_id": e.picture}),
	)
	// Typed on a device, so that its places have a device's numbers.
	w.all("owner", op("note_update", uuid.NewString(), at(), typed(t, e.tiles, 77, "Second line first\n\nThe red ones.")))
	body := "Look at the [red ones](/notes?note=" + e.tiles + "#p=25.0.the.red.ones) and [Roof / tiles?](/notes?note=" + e.roof + ").\n\n" +
		"[Second line first](/notes?note=" + e.tiles + " \"Shown here\")\n\n![A tile](" + picture(e.picture) + ")\n\n" +
		"[Voice note](" + picture(e.onNote(e.roof, "Voice note.webm", "audio/webm", "said")) + " \"Audio\")\n\n" +
		"<!-- preston:drawing " + drawing + " 50 -->\n![Plan](" + picture(e.sketch) + ")\n\n" +
		"The [manual](/api/v1/notebooks/" + w.ws + "/file-versions/" + newer.Version.ID + "/file), [far away](https://example.com/a?b=c#d) and [Loose](/notes?note=" + e.loose + ")."
	w.all("owner", op("note_update", uuid.NewString(), at(), typed(t, e.roof, 78, "First words.")))
	w.says(e.roof, body)
	w.says(e.loose, "Shows ![a tile of the roof]("+picture(e.picture)+")")
	thread, comment := uuid.NewString(), uuid.NewString()
	w.all("owner",
		op("note", e.roof, at(), map[string]any{"picture_id": e.picture, "pinned_at": when}),
		op("note", e.loose, at(), map[string]any{"archived_at": when}),
		op("note_field", syncer.NoteFieldID(e.roof, "due"), at(), fieldOn(e.roof, "due", "Due", "date", "in spring")),
		op("note_field", uuid.NewString(), at(), merge(fieldOn(e.roof, nil, "Goes with", "link", e.tiles), map[string]any{"sort_key": "a2"})),
		op("note_thread", thread, at(), map[string]any{"note_id": e.roof, "created_by": me, "quote": "red ones", "anchor": `["places"]`, "resolved_at": when}),
		op("note_comment", comment, at(), map[string]any{"note_id": e.roof, "thread_id": thread, "author_id": me, "edited_at": when,
			"body": "See [it](/notes?note=" + e.tiles + "), @[owner](user:" + me + ")"}),
		op("note_file", pairID(e.roof, e.manual), at(), map[string]any{"note_id": e.roof, "file_id": e.manual, "added_by": me}),
		op("dictionary_word", syncer.WordID(w.ws, me, "Mara"), at(), wordIn("user_id", me, "Mara", true)),
		op("dictionary_word", syncer.WordID(w.ws, e.house, "eaves"), at(), wordIn("subnotebook_id", e.house, "eaves", false)),
		op("dictionary_word", syncer.WordID(w.ws, "", "Preston"), at(), map[string]any{"user_id": nil, "subnotebook_id": nil, "word": "Preston", "ignored": false}),
		op("saved_search", uuid.NewString(), at(), map[string]any{"user_id": me, "name": "Repairs", "query": "tiles",
			"filters": []any{map[string]any{"kind": "in", "id": e.house}, map[string]any{"kind": "by", "id": me}}, "sort_key": "a0"}),
		op("favorite", syncer.FavoriteID(w.ws, me, e.roof), at(), map[string]any{"user_id": me, "note_id": e.roof, "subnotebook_id": nil, "sort_key": "a0"}),
		op("favorite", syncer.FavoriteID(w.ws, me, e.garden), at(), map[string]any{"user_id": me, "note_id": nil, "subnotebook_id": e.garden, "sort_key": "a1"}),
		op("notebook_theme", uuid.NewString(), at(), merge(themeRow("Harbor", themeBody("Harbor")), map[string]any{"source_id": "mine", "suggested_at": when, "published_by": me, "published_at": when})),
		op("note", e.roof, at(), map[string]any{"locked_by": me}),
	)
	return e
}

// another is a new notebook of the owner's, with only the owner in it.
func (e *everything) another() *world {
	e.t.Helper()
	id := newNotebook(e.t, e.st)
	_, err := e.st.DB().ExecContext(context.Background(), "UPDATE notebooks SET name = 'Team' WHERE id = '"+id+"'")
	must(e.t, err)
	must(e.t, e.st.CreateMembership(context.Background(), sqlitedb.CreateMembershipParams{NotebookID: id, UserID: e.users["owner"], Role: "owner", Now: store.Now()}))
	return e.in(id)
}

// What is exported comes back whole, and still does after the third time round: nothing
// in it changes or grows, not a name, a date or a link.
func TestAnExportComesBackWhole(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		e := withEverything(t, d)
		const named = "Before the rewrite"
		_, err := e.svc.NameNote(context.Background(), e.users["owner"], e.ws, e.loose, named)
		must(t, err)
		first := e.packed("owner", e.blobs, syncer.ExportOf{History: true})
		was := allOf(t, first)
		if !strings.Contains(fmt.Sprint(was), named) {
			t.Fatal("the name of a version isn't in the export")
		}

		// The test has all there is in it, so that a field added to an entity is set here.
		for entity, fields := range syncer.Exchanged() {
			if entity == "note_update" {
				continue
			}
			for field, in := range fields {
				if !in {
					continue
				}
				if !slices.ContainsFunc(headOf(t, first).Rows[entity], func(r exportedRow) bool {
					val := r.Fields[field]
					return field == "body" && entity == "note" || field == "storage_key" && r.Path != "" || val != nil && val != ""
				}) {
					t.Errorf("nothing in the test has a %s.%s", entity, field)
				}
			}
		}

		zipped := first
		for round := 1; round <= 3; round++ {
			to := e.another()
			to.imports("owner", e.blobs, zipped, syncer.ImportInto{})
			zipped = to.packed("owner", e.blobs, syncer.ExportOf{History: true})
			sameTold(t, fmt.Sprintf("round %d", round), was, allOf(t, zipped))
			if t.Failed() {
				return
			}
		}
	})
}

func TestTheFilesOfAnExportReadWithoutPreston(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		e := withEverything(t, d)
		dir := t.TempDir()
		x, err := e.svc.Export(context.Background(), e.users["owner"], e.ws, syncer.ExportOf{})
		must(t, err)
		sink, err := syncer.NewDirSink(dir)
		must(t, err)
		must(t, x.Write(context.Background(), e.blobs, sink))
		must(t, sink.Close())
		var got []string
		must(t, filepath.WalkDir(dir, func(at string, f os.DirEntry, err error) error {
			if name, _ := filepath.Rel(dir, at); err == nil && !f.IsDir() && !strings.HasPrefix(name, "preston/") {
				got = append(got, filepath.ToSlash(name))
			}
			return err
		}))
		want := []string{"Daily notes/Sunday, March 1, 2026.md", "Files/Kettle.pdf", "House/Files/Manuals/Old/Boiler.pdf", "House/Roof tiles.files/Tile red.png",
			"House/Roof tiles.files/Voice note.webm", "House/Roof tiles.files/drawing.svg", "House/Roof tiles.md", "House/Roof tiles/Second line first.md", "README.txt", "Unfiled/Loose.md", "preston.json"}
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Errorf("files:\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
		}
		md, err := os.ReadFile(filepath.Join(dir, "House/Roof tiles.md"))
		must(t, err)
		for _, want := range []string{"title: \"Roof / tiles?\"", `tags: ["house/roof","repair"]`, `Due: "in spring"`,
			"[red ones](Roof%20tiles/Second%20line%20first.md#p=25.0.the.red.ones)", "![A tile](Roof%20tiles.files/Tile%20red.png)",
			"[Voice note](Roof%20tiles.files/Voice%20note.webm \"Audio\")", "[manual](Files/Manuals/Old/Boiler.pdf)", "[Loose](../Unfiled/Loose.md)", "(https://example.com/a?b=c#d)"} {
			if !strings.Contains(string(md), want) {
				t.Errorf("the note's file lacks %s:\n%s", want, md)
			}
		}
	})
}

// changedIn is an export with some of its files changed, or with nil left out.
func changedIn(t *testing.T, zipped []byte, change map[string]func(string) *string) []byte {
	t.Helper()
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	in := unzipped(t, zipped)
	for _, name := range slices.Sorted(maps.Keys(in)) {
		body := in[name]
		if to := change[name]; to != nil {
			now := to(body)
			if now == nil {
				continue
			}
			body = *now
		}
		f, err := z.Create(name)
		must(t, err)
		_, err = io.WriteString(f, body)
		must(t, err)
	}
	must(t, z.Close())
	return b.Bytes()
}

func replaced(old, now string) func(string) *string {
	return func(s string) *string { s = strings.ReplaceAll(s, old, now); return &s }
}

func TestImportingTwiceMakesTwoAndUpdatingMakesOne(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		e := withEverything(t, d)
		zipped := e.packed("owner", e.blobs, syncer.ExportOf{Subnotebook: e.house})
		to := e.another()
		live := func() string {
			return fmt.Sprint(to.count("notes", "notebook_id = ? AND deleted_at IS NULL", to.ws), " notes in ", to.count("subnotebooks", "notebook_id = ? AND deleted_at IS NULL", to.ws))
		}
		to.imports("owner", e.blobs, zipped, syncer.ImportInto{})
		second := to.imports("owner", e.blobs, zipped, syncer.ImportInto{})
		if got := live(); got != "4 notes in 2" {
			t.Fatalf("after two imports: %s", got)
		}
		// With nothing changed there is nothing to do.
		look, err := to.svc.LookAtImport(context.Background(), to.users["owner"], to.ws, opened(t, zipped), syncer.ImportInto{Update: true})
		must(t, err)
		if len(look.New) > 0 || look.Changed > 0 || look.Beside > 0 || !look.Known {
			t.Errorf("an update with nothing new would do %+v", look)
		}
		seq := to.seq()
		to.imports("owner", e.blobs, zipped, syncer.ImportInto{Update: true})
		if got := live(); got != "4 notes in 2" || to.seq() != seq {
			t.Errorf("after an update with nothing new: %s, and %d changes", got, to.seq()-seq)
		}

		// Both write on: an update has both, and what was named last here stays.
		var copied string
		must(t, to.st.DB().QueryRowContext(context.Background(), "SELECT id FROM notes WHERE parent_id = '"+second.First+"'").Scan(&copied))
		e.says(e.tiles, "Second line first\n\nThe red ones.\n\nFrom there.")
		to.says(copied, "From here.\n\nSecond line first\n\nThe red ones.")
		e.mustWrite("owner", syncer.Write{Entity: "note", ID: e.tiles, Mode: syncer.Update, Fields: fields(map[string]any{"title": "Named there"})})
		to.mustWrite("owner", syncer.Write{Entity: "note", ID: copied, Mode: syncer.Update, Fields: fields(map[string]any{"title": "Named here"})})
		did := to.imports("owner", e.blobs, e.packed("owner", e.blobs, syncer.ExportOf{Subnotebook: e.house}), syncer.ImportInto{Update: true})
		row := to.rowFields("note", copied)
		if row["body"] != "From here.\n\nSecond line first\n\nThe red ones.\n\nFrom there." || row["title"] != "Named here" || live() != "4 notes in 2" {
			t.Errorf("after both wrote on: %q, %q, %s", row["title"], row["body"], live())
		}
		must(t, to.svc.UndoImport(context.Background(), to.users["owner"], did))
		if got := to.rowFields("note", copied)["body"]; got != "From here.\n\nSecond line first\n\nThe red ones." {
			t.Errorf("after the update was taken back: %q", got)
		}

		// A text written anew elsewhere shares nothing with this one, so both stay.
		dir := headOf(t, zipped)
		var doc, path string
		for _, r := range dir.Rows["note"] {
			if r.ID == e.tiles {
				doc, path = r.Doc, r.Path
			}
		}
		gone := func(string) *string { return nil }
		anew := changedIn(t, zipped, map[string]func(string) *string{doc: gone, path: replaced("The red ones.", "All other words.")})
		to.imports("owner", e.blobs, anew, syncer.ImportInto{Update: true})
		to.imports("owner", e.blobs, anew, syncer.ImportInto{Update: true})
		if n := to.count("notes", "notebook_id = ? AND title = 'Second line first (imported)' AND deleted_at IS NULL", to.ws); n != 1 || to.rowFields("note", copied)["title"] != "Named here" {
			t.Errorf("%d notes stand beside the one that differs", n)
		}
	})
}

func TestAnImportComesIntoASubnotebookAndGoesAgain(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		e := withEverything(t, d)
		zipped := e.packed("owner", e.blobs, syncer.ExportOf{})
		to := e.another()
		home := to.subnotebook("Home")
		mine := to.note(home, "Mine")
		before := to.count("notes", "deleted_at IS NULL AND notebook_id = ?", to.ws)
		did := to.imports("owner", e.blobs, zipped, syncer.ImportInto{Subnotebook: home})
		if n := to.count("subnotebooks", "notebook_id = ?", to.ws); n != 1 {
			t.Errorf("%d subnotebooks, want the one", n)
		}
		// Each subnotebook is a note with its notes under it, after what was there.
		if n := to.count("notes", "subnotebook_id = ? AND parent_id IS NULL AND deleted_at IS NULL AND sort_key > '"+fmt.Sprint(mine.Fields["sort_key"])+"'", home); n != 4 {
			t.Errorf("%d notes at the top, want the three subnotebooks and the loose one", n)
		}
		if n := to.count("notes", "subnotebook_id IS NULL AND notebook_id = ?", to.ws); n != 0 {
			t.Errorf("%d notes went elsewhere", n)
		}
		must(t, to.svc.UndoImport(context.Background(), to.users["owner"], did))
		if n := to.count("notes", "deleted_at IS NULL AND notebook_id = ?", to.ws); n != before {
			t.Errorf("%d notes after it was taken back, want %d", n, before)
		}
		if n := to.count("files", "deleted_at IS NULL AND notebook_id = ?", to.ws); n != 0 {
			t.Errorf("%d files after it was taken back", n)
		}
		// Again, once the first is in the trash.
		to.imports("owner", e.blobs, zipped, syncer.ImportInto{Subnotebook: home, Update: true})
		if n := to.count("notes", "deleted_at IS NULL AND notebook_id = ?", to.ws); n != before+7 {
			t.Errorf("%d notes after another import, want %d", n, before+7)
		}
	})
}

func TestNobodyExportsWhatTheyDontSee(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		e := withEverything(t, d)
		zipped := string(e.packed("member", e.blobs, syncer.ExportOf{History: true}))
		head := headOf(t, []byte(zipped))
		if len(head.Rows["saved_search"])+len(head.Rows["favorite"]) > 0 {
			t.Error("a member's export has the owner's searches or favorites")
		}
		for _, r := range head.Rows["note"] {
			if r.ID == e.loose || r.ID == e.day {
				t.Errorf("a member's export has %s", r.Path)
			}
		}
		for _, r := range head.Rows["dictionary_word"] {
			if r.Fields["word"] == "Mara" {
				t.Error("a member's export has a word of the owner's own")
			}
		}
		if _, err := e.svc.Export(context.Background(), e.users["guest"], e.ws, syncer.ExportOf{Subnotebook: e.house}); apperr.KindOf(err) != apperr.NotFound {
			t.Errorf("a guest's export of a subnotebook that is not shared with them: %v", err)
		}
		if _, err := e.svc.Import(context.Background(), e.users["guest"], e.ws, opened(t, []byte(zipped)), syncer.ImportInto{}, e.blobs); apperr.KindOf(err) != apperr.Forbidden {
			t.Errorf("a guest's import into the notebook: %v", err)
		}
	})
}

// What someone else said is theirs in the import too, in words: the row is the importer's.
func TestAnotherPersonsCommentKeepsTheirName(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		e := withEverything(t, d)
		note := e.note(e.garden, "Beds").ID
		e.all("member", threadOn(e.users["member"], note, uuid.NewString(), uuid.NewString(), "Ask @[guest](user:"+e.users["guest"]+")", later(0))...)
		zipped := e.packed("owner", e.blobs, syncer.ExportOf{Subnotebook: e.garden})
		for range 3 {
			to := e.another()
			to.imports("owner", e.blobs, zipped, syncer.ImportInto{})
			zipped = to.packed("owner", e.blobs, syncer.ExportOf{})
			if got := headOf(t, zipped).Rows["note_comment"]; len(got) != 1 || got[0].Fields["body"] != "**member** wrote:\n\nAsk @guest" || got[0].Fields["author_id"] != e.users["owner"] {
				t.Fatalf("the comment is %+v", got)
			}
		}
	})
}

func TestAHostileFileIsRefusedOrHeldToWhatFieldsTake(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		e := withEverything(t, d)
		zipped := e.packed("owner", e.blobs, syncer.ExportOf{})
		open := func(b []byte) error {
			_, err := syncer.OpenImport(context.Background(), bytes.NewReader(b), int64(len(b)))
			return err
		}
		with := func(name, body string) []byte {
			var b bytes.Buffer
			z := zip.NewWriter(&b)
			for n, was := range map[string]string{"preston.json": unzipped(t, zipped)["preston.json"], name: body} {
				f, err := z.Create(n)
				must(t, err)
				_, err = io.WriteString(f, was)
				must(t, err)
			}
			must(t, z.Close())
			return b.Bytes()
		}
		for what, b := range map[string][]byte{
			"a path up":        with("../out.md", "x"),
			"a path from root": with("/etc/passwd", "x"),
			"a backslash":      with(`a\..\b`, "x"),
			"no zip":           []byte("no zip"),
			"no export":        changedIn(t, zipped, map[string]func(string) *string{"preston.json": func(string) *string { return nil }}),
			"a newer one":      changedIn(t, zipped, map[string]func(string) *string{"preston.json": replaced(`"version":1`, `"version":2`)}),
			"half of it":       changedIn(t, zipped, map[string]func(string) *string{"preston.json": func(s string) *string { s = s[:len(s)/2]; return &s }}),
			"a bomb": changedIn(t, zipped, map[string]func(string) *string{"House/Roof tiles.md": func(string) *string {
				s := strings.Repeat("a", 9<<20)
				return &s
			}}),
		} {
			if err := open(b); apperr.KindOf(err) != apperr.Invalid {
				t.Errorf("%s: %v, want a refusal in words", what, err)
			}
		}

		// Links that run something, a row in a ring, a color that is none, a name too long.
		to := e.another()
		bad := changedIn(t, zipped, map[string]func(string) *string{
			"House/Roof tiles.md": replaced("https://example.com/a?b=c#d", "java&#x09;script:alert(1)"),
			"preston.json": func(s string) *string {
				s = strings.ReplaceAll(s, `"teal"`, `"url(x)"`)
				s = strings.ReplaceAll(s, `"parent_id":"`+e.roof+`"`, `"parent_id":"`+e.tiles+`"`)
				s = strings.ReplaceAll(s, `"Boiler.pdf"`, `"../../`+strings.Repeat("b", 300)+`"`)
				return &s
			},
		})
		to.imports("owner", e.blobs, bad, syncer.ImportInto{})
		for _, r := range headOf(t, to.packed("owner", e.blobs, syncer.ExportOf{})).Rows["note"] {
			for _, href := range ydoc.Hrefs(ydoc.Parse(fmt.Sprint(to.rowFields("note", r.ID)["body"]))) {
				if strings.Contains(href, "script:") {
					t.Errorf("a link that runs something came along: %q", href)
				}
			}
		}
		if n := to.count("notes", "notebook_id = ? AND parent_id = id", to.ws); n != 0 {
			t.Error("a note is under itself")
		}
		if n := to.count("subnotebooks", "notebook_id = ? AND color = 'url(x)'", to.ws); n != 0 {
			t.Error("a color that is none came along")
		}
		if n := to.count("files", "notebook_id = ? AND name LIKE '%/%'", to.ws); n != 0 {
			t.Error("a file's name has a slash")
		}
	})
}

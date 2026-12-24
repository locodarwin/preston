package syncer

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/notename"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// ExportOf says what an export is of: a subnotebook, some notes with all that is under
// them, or, with neither, all of a notebook that someone sees.
type ExportOf struct {
	Subnotebook string
	Notes       []string
	// History has the earlier versions of every note go along.
	History bool
}

// ExportSink takes the files of an export, one after another: a zip, or a folder.
type ExportSink interface {
	// Create begins a file, and with it ends the one before.
	Create(name string, at time.Time) (io.Writer, error)
}

// Blobs opens a kept file by its storage key.
type Blobs interface {
	Open(key string) (*os.File, error)
}

// Export is what one is to have in it, read and named, and not written yet.
type Export struct {
	// Name is what it is of, as a file can be called.
	Name string
	// Notes, Files and Missing are how many it holds, the last once it is written: files
	// whose bytes are not on the disk.
	Notes, Files, Missing int

	s     *Service
	v     *viewer
	about exchangeAbout
	rows  map[string][]*row
	times map[string][2]time.Time
	// at is the path of the text or the bytes of a row, by its ID.
	at map[string]string
}

// sharedName is what a guest's export is called.
const sharedName = "Shared notes"

// maxExported bounds how many notes someone picks for one export.
const maxExported = 5_000

// Export reads what an export has in it: only what the person sees, and of what is one
// person's alone only their own. What is in the trash stays behind. By an agent it is what
// that agent reaches, as the viewer has it, and nothing that its endpoints keep from it.
func (s *Service) Export(ctx context.Context, userID, notebookID string, of ExportOf) (*Export, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	nb, err := s.st.GetNotebook(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	name := nb.Name
	if v.guest() {
		name = sharedName // what a notebook is called is for its members
	}
	x := &Export{s: s, v: v, rows: map[string][]*row{}, times: map[string][2]time.Time{}, at: map[string]string{}}
	x.about = exchangeAbout{Format: exchangeFormat, Version: exchangeVersion, Made: s.now(), What: OfNotebook, Name: name,
		Notebook: exchangeName{notebookID, name}, By: exchangeName{ID: userID}, People: map[string]string{}, History: of.History}
	bare := withoutPersonal(ctx, v)
	names := slices.DeleteFunc(slices.Clone(syncOrder), func(name string) bool {
		return name == updateRows || bare && slices.Contains(personalRows, name)
	})
	if err := s.visible(ctx, v, notebookID, names, false, func(e *entity, r *row) { x.rows[e.name] = append(x.rows[e.name], r) }); err != nil {
		return nil, err
	}
	x.dropTrashed()
	switch {
	case of.Subnotebook != "":
		if err := x.onlySubnotebook(of.Subnotebook); err != nil {
			return nil, err
		}
	case len(of.Notes) > 0:
		if err := x.onlyNotes(of.Notes); err != nil {
			return nil, err
		}
	}
	if err := x.shownElsewhere(ctx, notebookID); err != nil {
		return nil, err
	}
	x.dropOldVersions(of.History)
	x.Notes = len(x.rows["note"])
	x.Name = asFileName(x.about.Name, "Preston")
	if err := x.readTimes(ctx, notebookID); err != nil {
		return nil, err
	}
	if err := x.readPeople(ctx, notebookID); err != nil {
		return nil, err
	}
	x.place()
	return x, nil
}

func (x *Export) drop(entity string, gone func(r *row) bool) {
	x.rows[entity] = slices.DeleteFunc(x.rows[entity], gone)
}

func idsOf(rows []*row) map[string]bool {
	out := make(map[string]bool, len(rows))
	for _, r := range rows {
		out[r.id] = true
	}
	return out
}

func text(r *row, name string) string {
	s, _ := r.values[name].(string)
	return s
}

// dropTrashed leaves out what is in a subnotebook in the trash, and what hangs off
// anything that is left out.
func (x *Export) dropTrashed() {
	live := idsOf(x.rows["subnotebook"])
	for _, name := range []string{"note", "folder", "file", "dictionary_word"} {
		x.drop(name, func(r *row) bool { in := text(r, "subnotebook_id"); return in != "" && !live[in] })
	}
	x.dropLoose()
}

// dropLoose leaves out what needs a row that is not in the export.
func (x *Export) dropLoose() {
	for _, name := range syncOrder {
		e := entities[name]
		if e.parentEntity != "" {
			in := idsOf(x.rows[e.parentEntity])
			x.drop(name, func(r *row) bool { return !in[text(r, e.parent)] })
		}
	}
	threads, drawings, files := idsOf(x.rows["note_thread"]), idsOf(x.rows["note_drawing"]), idsOf(x.rows["file"])
	x.drop("note_comment", func(r *row) bool { return !threads[text(r, "thread_id")] })
	x.drop("drawing_shape", func(r *row) bool { return !drawings[text(r, "drawing_id")] })
	x.drop("note_file", func(r *row) bool { return !files[text(r, "file_id")] })
	notes, subnotebooks := idsOf(x.rows["note"]), idsOf(x.rows["subnotebook"])
	x.drop("favorite", func(r *row) bool { return !notes[text(r, "note_id")] && !subnotebooks[text(r, "subnotebook_id")] })
}

func (x *Export) onlySubnotebook(id string) error {
	i := slices.IndexFunc(x.rows["subnotebook"], func(r *row) bool { return r.id == id })
	if i < 0 {
		return noSuch(entities["subnotebook"])
	}
	x.about.What, x.about.Name = OfSubnotebook, text(x.rows["subnotebook"][i], "name")
	elsewhere := func(r *row) bool { return text(r, "subnotebook_id") != id }
	x.drop("subnotebook", func(r *row) bool { return r.id != id })
	x.drop("note", elsewhere)
	x.drop("folder", elsewhere)
	x.drop("dictionary_word", elsewhere)
	x.drop("saved_search", func(r *row) bool {
		filters, _ := r.values["filters"].(jsonText)
		return !strings.Contains(string(filters), `"`+id+`"`)
	})
	x.onlyUsed(func(r *row) bool { return !elsewhere(r) })
	return nil
}

func (x *Export) onlyNotes(picked []string) error {
	if len(picked) > maxExported {
		return apperr.New(apperr.Invalid, "Choose %d notes at most.", maxExported)
	}
	under := map[string][]*row{}
	there := map[string]*row{}
	for _, r := range x.rows["note"] {
		under[text(r, "parent_id")] = append(under[text(r, "parent_id")], r)
		there[r.id] = r
	}
	in := map[string]bool{}
	x.about.What = OfNotes
	for i, id := range picked {
		r := there[id]
		if r == nil {
			return noSuch(entities["note"])
		}
		if i == 0 {
			x.about.Name = notename.Shown(nameOf(r.values), "")
		}
		for todo := []*row{r}; len(todo) > 0; todo = todo[1:] {
			if !in[todo[0].id] {
				in[todo[0].id] = true
				todo = append(todo, under[todo[0].id]...)
			}
		}
	}
	if len(picked) > 1 {
		x.about.Name += fmt.Sprintf(" and %d more", len(picked)-1)
	}
	for _, name := range []string{"subnotebook", "folder", "dictionary_word", "saved_search"} {
		x.rows[name] = nil
	}
	x.drop("note", func(r *row) bool { return !in[r.id] })
	x.onlyUsed(func(*row) bool { return false })
	return nil
}

// onlyUsed keeps, for a part of a notebook, the templates its notes go by and the files
// that its notes link to or name, beside those that are kept for themselves.
func (x *Export) onlyUsed(kept func(file *row) bool) {
	x.rows["notebook_theme"] = nil
	templates, versions := map[string]bool{}, map[string]bool{}
	for _, r := range x.rows["note"] {
		templates[text(r, "template_id")] = true
		for _, m := range keptInText.FindAllStringSubmatch(text(r, "body"), -1) {
			versions[m[2]] = m[1] == versionsPart
		}
	}
	x.drop("note_template", func(r *row) bool { return !templates[r.id] })
	notes, files := idsOf(x.rows["note"]), map[string]bool{}
	for _, r := range x.rows["note_file"] {
		if notes[text(r, "note_id")] {
			files[text(r, "file_id")] = true
		}
	}
	for _, r := range x.rows["file_version"] {
		if versions[r.id] {
			files[text(r, "file_id")] = true
		}
	}
	x.drop("file", func(r *row) bool { return !files[r.id] && !kept(r) })
	x.dropLoose()
}

// shownElsewhere adds the pictures that a note's text shows from a note that is not in the
// export: they go along as the note's own.
func (x *Export) shownElsewhere(ctx context.Context, notebookID string) error {
	d := x.s.st.DB()
	e := entities["note_attachment"]
	have := idsOf(x.rows["note_attachment"])
	for _, n := range x.rows["note"] {
		for _, m := range keptInText.FindAllStringSubmatch(text(n, "body"), -1) {
			if m[1] != attachmentsPart || have[m[2]] {
				continue
			}
			have[m[2]] = true
			r, err := loadRow(ctx, d, d.Dialect, e, m[2])
			if err != nil {
				return err
			}
			if !r.exists || r.notebookID != notebookID || r.values["deleted_at"] != nil {
				continue
			}
			in, err := scopeOf(ctx, d, d.Dialect, e, r)
			if err != nil {
				return err
			}
			if x.v.sees(in) {
				r.values["note_id"] = n.id
				x.rows[e.name] = append(x.rows[e.name], r)
			}
		}
	}
	return nil
}

// dropOldVersions keeps of every file the newest version, and any that a text names.
func (x *Export) dropOldVersions(all bool) {
	newest, named := map[string]*row{}, map[string]bool{}
	for _, n := range x.rows["note"] {
		for _, m := range keptInText.FindAllStringSubmatch(text(n, "body"), -1) {
			named[m[2]] = true
		}
	}
	number := func(r *row) int64 { n, _ := r.values["number"].(int64); return n }
	for _, r := range x.rows["file_version"] {
		if was := newest[text(r, "file_id")]; was == nil || number(r) > number(was) {
			newest[text(r, "file_id")] = r
		}
	}
	x.drop("file_version", func(r *row) bool { return !all && !named[r.id] && newest[text(r, "file_id")] != r })
	x.drop("file", func(r *row) bool { return newest[r.id] == nil })
	x.dropLoose()
}

func (x *Export) readTimes(ctx context.Context, notebookID string) error {
	d := x.s.st.DB()
	for name, list := range x.rows {
		in := idsOf(list)
		rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT id, created_at, updated_at FROM "+entities[name].table+" WHERE notebook_id = ?"), notebookID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id string
			var at [2]time.Time
			if err := rows.Scan(&id, &at[0], &at[1]); err != nil {
				_ = rows.Close()
				return err
			}
			if in[id] {
				x.times[id] = [2]time.Time{at[0].UTC(), at[1].UTC()}
			}
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
	}
	return nil
}

// readPeople finds the names of everyone the rows name. A guest is told of nobody they
// don't meet.
func (x *Export) readPeople(ctx context.Context, notebookID string) error {
	hidden, err := x.s.hiddenFrom(ctx, x.v, notebookID)
	if err != nil {
		return err
	}
	want := map[string]bool{x.v.userID: true}
	for name, list := range x.rows {
		for _, f := range entities[name].fields {
			if exchanged[name][f.name] != person {
				continue
			}
			for _, r := range list {
				want[text(r, f.name)] = true
			}
		}
	}
	for id := range want {
		if id == "" {
			continue
		}
		u, err := x.s.st.GetUser(ctx, id)
		if err != nil {
			continue // their account is gone
		}
		x.about.People[id] = nameFor(hidden, id, u.Name)
	}
	x.about.By.Name = x.about.People[x.v.userID]
	return nil
}

// inOrder is how rows with a sort_key are listed.
func inOrder(a, b *row) int {
	return cmp.Or(strings.Compare(text(a, "sort_key"), text(b, "sort_key")), strings.Compare(a.id, b.id))
}

const (
	unfiledFolder = "Unfiled"
	filesFolder   = "Files"
)

// place gives every text and every file of the export its path.
func (x *Export) place() {
	taken := exportPaths{"readme.txt": true, exchangeHead: true, strings.TrimSuffix(exchangeDir, "/"): true,
		strings.ToLower(filesFolder): true, strings.ToLower(unfiledFolder): true}
	dirs := map[string]string{} // of a subnotebook, with "" for the notebook's own
	slices.SortStableFunc(x.rows["subnotebook"], inOrder)
	for _, p := range x.rows["subnotebook"] {
		dirs[p.id] = taken.free("", asFileName(text(p, "name"), "Subnotebook"), "") + "/"
		taken[strings.ToLower(dirs[p.id]+filesFolder)] = true
	}
	x.rows["note"] = parentsFirst(x.rows["note"])
	under := map[string][]*row{}
	there := idsOf(x.rows["note"])
	for _, n := range x.rows["note"] {
		at := text(n, "parent_id")
		if !there[at] {
			at = ""
			n.values["parent_id"] = nil
		}
		under[at] = append(under[at], n)
	}
	filesOn := map[string][]*row{}
	for _, a := range x.rows["note_attachment"] {
		filesOn[text(a, "note_id")] = append(filesOn[text(a, "note_id")], a)
	}
	var walk func(list []*row, dir string)
	walk = func(list []*row, dir string) {
		slices.SortStableFunc(list, inOrder)
		for _, n := range list {
			at := taken.free(dir, asFileName(notename.Shown(nameOf(n.values), ""), notename.Untitled), "", ".md", ".files")
			x.at[n.id] = at + ".md"
			for _, a := range filesOn[n.id] {
				name := asKeptName(text(a, "filename"))
				end := path.Ext(name)
				x.at[a.id] = taken.free(at+".files/", strings.TrimSuffix(name, end), end) + end
			}
			next := at + "/"
			if len(next) > deepest {
				next = dir
			}
			walk(under[n.id], next)
		}
	}
	tops := map[string][]*row{}
	for _, n := range under[""] {
		in := text(n, "subnotebook_id")
		if dirs[in] == "" {
			in = ""
		}
		tops[in] = append(tops[in], n)
	}
	for _, p := range x.rows["subnotebook"] {
		walk(tops[p.id], dirs[p.id])
	}
	loose := unfiledFolder + "/"
	if x.about.What != OfNotebook {
		loose = ""
	}
	walk(tops[""], loose)
	x.placeFiles(taken, dirs)
}

func (x *Export) placeFiles(taken exportPaths, dirs map[string]string) {
	top := func(r *row) string { return dirs[text(r, "subnotebook_id")] + filesFolder + "/" }
	in := map[string]string{}
	x.rows["folder"] = parentsFirst(x.rows["folder"])
	for _, f := range x.rows["folder"] {
		dir := in[text(f, "parent_id")]
		if dir == "" || len(dir) > deepest {
			dir = top(f)
		}
		in[f.id] = taken.free(dir, asFileName(text(f, "name"), "Folder"), "") + "/"
	}
	versions := map[string][]*row{}
	for _, r := range x.rows["file_version"] {
		versions[text(r, "file_id")] = append(versions[text(r, "file_id")], r)
	}
	for _, f := range x.rows["file"] {
		dir := in[text(f, "folder_id")]
		if dir == "" {
			dir = top(f)
		}
		name := asKeptName(text(f, "name"))
		end := path.Ext(name)
		name = strings.TrimSuffix(name, end)
		list := versions[f.id]
		slices.SortFunc(list, func(a, b *row) int { return cmp.Compare(b.values["number"].(int64), a.values["number"].(int64)) })
		for i, r := range list {
			called := name
			if i > 0 {
				called = fmt.Sprintf("%s, version %d", name, r.values["number"])
			}
			x.at[r.id] = taken.free(dir, called, end) + end
		}
	}
}

const readMe = `This is an export from Preston, a note-taking app.

The notes are the .md files. They are Markdown: any text editor opens them. The notes
under a note are in the folder of its name, and its pictures and files are in the folder
whose name ends in ".files".

preston.json and the folder "preston" hold what Markdown can't: what the notes are sorted
by, their comments, fields, drawings and so on. With them Preston can import all of this
again, into any notebook. If you change a note's text here, the import takes your text.
`

// Write writes the export into the sink.
func (x *Export) Write(ctx context.Context, blobs Blobs, to ExportSink) error {
	if err := put(to, "README.txt", x.about.Made, []byte(readMe)); err != nil {
		return err
	}
	out := map[string]map[string]*exchangeRow{"note": {}}
	history := map[string]string{}
	for _, n := range x.rows["note"] {
		if err := ctx.Err(); err != nil {
			return err
		}
		w, gone, err := x.writeNote(ctx, to, n)
		if err != nil {
			return err
		}
		if gone {
			x.at[n.id] = ""
			continue
		}
		if x.about.History {
			if history[n.id], err = x.writeHistory(ctx, to, n); err != nil {
				return err
			}
		}
		w.History = history[n.id]
		out["note"][n.id] = w
		n.values["body"] = nil // written, and no more to be held
	}
	// A note that went out of sight while this was written takes what is on it along.
	x.drop("note", func(r *row) bool { return out["note"][r.id] == nil })
	x.dropLoose()
	x.Notes = len(x.rows["note"])
	for _, name := range []string{"note_attachment", "file_version"} {
		out[name] = map[string]*exchangeRow{}
		for _, r := range x.rows[name] {
			if err := ctx.Err(); err != nil {
				return err
			}
			w := &exchangeRow{Path: x.at[r.id]}
			err := x.writeFile(blobs, to, r, w.Path)
			if errors.Is(err, fs.ErrNotExist) {
				x.s.log.Warn("export: a file is not on the disk", entities[name].label(), r.id)
				x.Missing++
				w.Path = ""
			} else if err != nil {
				return err
			} else {
				x.Files++
			}
			out[name][r.id] = w
		}
	}
	return x.writeHead(to, out)
}

func put(to ExportSink, name string, at time.Time, b []byte) error {
	w, err := to.Create(name, at)
	if err != nil {
		return err
	}
	_, err = w.Write(b)
	return err
}

func (x *Export) writeFile(blobs Blobs, to ExportSink, r *row, at string) error {
	f, err := blobs.Open(text(r, "storage_key"))
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	w, err := to.Create(at, x.times[r.id][0])
	if err != nil {
		return err
	}
	_, err = io.Copy(w, f)
	return err
}

// writeNote writes a note's Markdown and its live document. gone says that the note is no
// longer the person's to see.
func (x *Export) writeNote(ctx context.Context, to ExportSink, n *row) (w *exchangeRow, gone bool, err error) {
	d := x.s.st.DB()
	rows, err := loadDoc(ctx, d, d.Dialect, n.id)
	if err != nil {
		return nil, false, err
	}
	now, err := x.s.places(ctx, d, []string{n.id})
	if err != nil {
		return nil, false, err
	}
	if at, there := now[n.id]; !there || at.notebookID != n.notebookID || !x.v.sees(at.in) {
		return nil, true, nil
	}
	w = &exchangeRow{Path: x.at[n.id]}
	at := x.times[n.id][1]
	var doc *ydoc.Node
	if len(rows) > 0 {
		one, err := ydoc.Compact(updatesOf(rows)...)
		if err != nil {
			if one, err = ydoc.Merge(updatesOf(rows)...); err != nil {
				return nil, false, fmt.Errorf("note %s: %w", n.id, err)
			}
		}
		if doc, err = ydoc.Read(one); err != nil {
			return nil, false, fmt.Errorf("note %s: %w", n.id, err)
		}
		w.Doc = exchangeDir + "text/" + n.id + ".yjs"
		if err := put(to, w.Doc, at, one); err != nil {
			return nil, false, err
		}
	} else {
		doc = ydoc.Parse(text(n, "body"))
	}
	doc, _ = ydoc.Readdress(doc, func(address string, _ bool) string { return x.outside(w.Path, address) })
	var md bytes.Buffer
	x.frontMatter(&md, n)
	md.WriteString(writeBody(doc))
	md.WriteByte('\n')
	w.Hash = hashOf(md.Bytes())
	return w, false, put(to, w.Path, at, md.Bytes())
}

// outside is an address in a text as a file beside others has it: the path of the note,
// picture or file it is of. One that is not in the export stays as it is.
func (x *Export) outside(from, address string) string {
	if part, id, ok := keptIn(address); ok && (part == attachmentsPart || part == versionsPart) && x.at[id] != "" {
		return fromTo(from, x.at[id])
	}
	if id := LinkTarget(address); x.at[id] != "" {
		rest := ""
		if i := strings.IndexByte(address, '#'); i >= 0 {
			rest = address[i:]
		}
		return fromTo(from, x.at[id]) + rest
	}
	return address
}

// plainKey is a name that needs no quotes in YAML, but for yamlWords.
var plainKey = regexp.MustCompile(`^\p{L}[\p{L}\p{N}_-]*( [\p{L}\p{N}_-]+)*$`)

var yamlWords = map[string]bool{"null": true, "true": true, "false": true, "yes": true, "no": true, "on": true, "off": true, "y": true, "n": true}

// frontMatter says of a note, for other apps and for people, what is not in its text. The
// import reads all of it from preston.json.
func (x *Export) frontMatter(w *bytes.Buffer, n *row) {
	w.WriteString("---\n")
	used := map[string]bool{}
	line := func(name string, val any) {
		// JSON is YAML too.
		k, v := name, plainJSON(val)
		if !plainKey.MatchString(name) || yamlWords[strings.ToLower(name)] {
			k = plainJSON(name)
		}
		w.WriteString(k + ": " + v + "\n")
		used[strings.ToLower(name)] = true
	}
	line("title", notename.Shown(nameOf(n.values), ""))
	for _, name := range []string{"tags", "aliases"} {
		if list, _ := n.values[name].(jsonText); list != "" && list != "[]" {
			line(name, json.RawMessage(list))
		}
	}
	if day := text(n, "day"); day != "" {
		line("day", day)
	}
	made := hlcTime(n.clocks["created_by"])
	if made.IsZero() || made.Year() < 2000 {
		made = x.times[n.id][0]
	}
	line("created", made.UTC().Format(time.RFC3339))
	line("updated", x.times[n.id][1].Format(time.RFC3339))
	var fields []*row
	for _, f := range x.rows["note_field"] {
		if text(f, "note_id") == n.id && text(f, "value") != "" {
			fields = append(fields, f)
		}
	}
	slices.SortStableFunc(fields, inOrder)
	for _, f := range fields {
		name, val := text(f, "name"), text(f, "value")
		if at := x.at[val]; at != "" {
			val = fromTo(x.at[n.id], at)
		}
		if !used[strings.ToLower(name)] {
			line(name, val)
		}
	}
	w.WriteString("---\n\n")
}

// plainJSON is a value as one line of JSON that reads as people wrote it.
func plainJSON(v any) string {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return `""`
	}
	return strings.TrimSpace(b.String())
}

// writeHistory writes the earlier versions of a note, for someone who may read them.
func (x *Export) writeHistory(ctx context.Context, to ExportSink, n *row) (string, error) {
	if x.v.mayReadHistory(ownScope(entities["note"], n)) != nil {
		return "", nil
	}
	d := x.s.st.DB()
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT COALESCE(actor_id, ''), body, event, name, created_at, updated_at FROM note_versions"+
		" WHERE note_id = ? AND notebook_id = ? ORDER BY updated_at, id"), n.id, n.notebookID)
	if err != nil {
		return "", err
	}
	defer func() { _ = rows.Close() }()
	list := []exchangeVersionRow{}
	for rows.Next() {
		var r exchangeVersionRow
		if err := rows.Scan(&r.By, &r.Body, &r.Event, &r.Name, &r.Began, &r.At); err != nil {
			return "", err
		}
		r.Began, r.At = r.Began.UTC(), r.At.UTC()
		list = append(list, r)
	}
	if err := rows.Err(); err != nil || len(list) == 0 {
		return "", err
	}
	raw, err := json.Marshal(list)
	if err != nil {
		return "", err
	}
	at := exchangeDir + "history/" + n.id + ".json"
	return at, put(to, at, x.times[n.id][1], raw)
}

// writeHead writes preston.json, a row a line.
func (x *Export) writeHead(to ExportSink, written map[string]map[string]*exchangeRow) error {
	w, err := to.Create(exchangeHead, x.about.Made)
	if err != nil {
		return err
	}
	head, err := json.Marshal(x.about)
	if err != nil {
		return err
	}
	if _, err := fmt.Fprintf(w, "%s,\n\"rows\": {", head[:len(head)-1]); err != nil {
		return err
	}
	inFile := map[string]bool{}
	for _, list := range x.rows {
		maps.Copy(inFile, idsOf(list))
	}
	first := true
	for _, name := range syncOrder {
		if len(x.rows[name]) == 0 {
			continue
		}
		sep := ",\n"
		if first {
			sep, first = "\n", false
		}
		if _, err := fmt.Fprintf(w, "%s%q: [", sep, name); err != nil {
			return err
		}
		for i, r := range x.rows[name] {
			line := written[name][r.id]
			if line == nil {
				line = &exchangeRow{}
			}
			x.fill(line, entities[name], r, inFile)
			raw, err := json.Marshal(line)
			if err != nil {
				return err
			}
			sep := ",\n"
			if i == 0 {
				sep = "\n"
			}
			if _, err := fmt.Fprintf(w, "%s%s", sep, raw); err != nil {
				return err
			}
		}
		if _, err := io.WriteString(w, "\n]"); err != nil {
			return err
		}
	}
	_, err = io.WriteString(w, "\n}}\n")
	return err
}

// fill puts a row's fields and clocks in its line of preston.json.
func (x *Export) fill(line *exchangeRow, e *entity, r *row, there map[string]bool) {
	line.ID, line.Made, line.Changed = r.id, x.times[r.id][0], x.times[r.id][1]
	line.Fields, line.Clocks = map[string]any{}, map[string]string{}
	for _, f := range e.fields {
		how := exchanged[e.name][f.name]
		if how == let {
			continue
		}
		if clock := r.clocks[f.name]; clock != "" {
			line.Clocks[f.name] = clock
		}
		val := r.values[f.name]
		switch how {
		case inText, inDoc, inFile, measured:
			continue
		case named:
			if id, _ := val.(string); !there[id] {
				val = nil
			}
		}
		line.Fields[f.name] = jsonValue(val)
	}
}

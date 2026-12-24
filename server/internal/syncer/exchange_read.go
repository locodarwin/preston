package syncer

// Reading an export. It may have been made by anyone, so nothing in it is trusted: every
// value is held to what its field may hold, every reference to what is in the file, and
// the work and the room it takes to limits. What can't be used is left out and told of.

import (
	"archive/zip"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"maps"
	"net/url"
	"path"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// What one import may hold, on a server with a gigabyte or two of memory that others share.
// Variables for tests.
var (
	// maxImportEntries is how many files.
	maxImportEntries = 300_000
	// maxImportNotes and maxImportRows are how many notes, and rows of all kinds.
	maxImportNotes = 50_000
	maxImportRows  = 300_000
	// maxImportHead and maxImportText are the bytes of preston.json, and of all texts.
	maxImportHead int64 = 128 << 20
	maxImportText int64 = 256 << 20
	// maxImportGrowth is how many times its own size a file may unpack to, past the first
	// 256 MB. Text packs to a tenth at best, and what goes far beyond that is a trap.
	maxImportGrowth int64 = 60
)

// MaxAttachment is the most bytes that a file on a note has.
const MaxAttachment = 25 << 20

const (
	freeGrowth = 256 << 20
	// maxOneText is the bytes of one note's Markdown or document.
	maxOneText = 8 << 20
	// maxOneHistory is the bytes of one note's earlier versions.
	maxOneHistory = 32 << 20
	// maxNoteDeep is how deep notes go.
	maxNoteDeep = 64
)

func notAnExport(format string, args ...any) error {
	return apperr.New(apperr.Invalid, "This file can't be imported: "+format, args...)
}

var errTooMuch = notAnExport("there is too much in it for one import.")

// inRow is a row of an export as the import has it.
type inRow struct {
	e *entity
	// id is its ID in the export, as a plain one, and was the ID it is written with there.
	id, was string
	row     *row
	made    time.Time
	changed time.Time
	path    string
	doc     string
	history string
	hash    string
	// clocked says that it came with clocks, as one from Preston does.
	clocked bool
	// text is what becomes of a note's text.
	text *noteText
}

// noteText is a note's text, still with the IDs of the export: the document, as one
// update, and what it says as Markdown.
type noteText struct {
	update []byte
	md     string
}

// ImportFile is an export opened for an import. It holds no lock on anything, and its zip
// is read on from while the import is made.
type ImportFile struct {
	about  exchangeAbout
	rows   map[string][]*inRow
	files  map[string]*zip.File
	budget int64
	// notes, by ID, for the rows on them.
	notes map[string]*inRow
	// notices say what can't come along, and how often.
	notices []string
	counted map[string]int
}

// notice says once what can't come along.
func (f *ImportFile) notice(what string) {
	if !slices.Contains(f.notices, what) {
		f.notices = append(f.notices, what)
	}
}

// count says of one more thing that it can't come along. what has a %d for how many.
func (f *ImportFile) count(what string) {
	if f.counted == nil {
		f.counted = map[string]int{}
	}
	f.counted[what]++
}

// said is all there is to say of what can't come along.
func (f *ImportFile) said() []string {
	out := slices.Clone(f.notices)
	for _, what := range slices.Sorted(maps.Keys(f.counted)) {
		out = append(out, fmt.Sprintf(what, f.counted[what]))
	}
	return out
}

// OpenImport reads an export from a zip and holds it to its limits. It reads every text,
// and none of the files.
func OpenImport(ctx context.Context, r io.ReaderAt, size int64) (*ImportFile, error) {
	z, err := zip.NewReader(r, size)
	if err != nil {
		return nil, notAnExport("it is not a zip, or it is damaged.")
	}
	if len(z.File) > maxImportEntries {
		return nil, errTooMuch
	}
	f := &ImportFile{files: map[string]*zip.File{}, rows: map[string][]*inRow{}, notes: map[string]*inRow{}, budget: freeGrowth + size*maxImportGrowth}
	for _, e := range z.File {
		if strings.HasSuffix(e.Name, "/") {
			continue
		}
		if !e.FileInfo().Mode().IsRegular() || path.Clean("/"+e.Name) != "/"+e.Name || strings.ContainsAny(e.Name, "\\\x00") || !utf8.ValidString(e.Name) {
			return nil, notAnExport("a file in it has a path that leads out of it.")
		}
		if f.files[e.Name] != nil {
			return nil, notAnExport("two files in it have the same name.")
		}
		f.files[e.Name] = e
	}
	// One that was packed again may have everything in a folder.
	if f.files[exchangeHead] == nil {
		if err := f.withoutTop(); err != nil {
			return nil, err
		}
	}
	if err := f.readHead(ctx); err != nil {
		return nil, err
	}
	f.settle()
	return f, f.readTexts(ctx)
}

func (f *ImportFile) withoutTop() error {
	for name := range f.files {
		dir, rest, ok := strings.Cut(name, "/")
		if !ok || rest != exchangeHead {
			continue
		}
		in := map[string]*zip.File{}
		for name, e := range f.files {
			if rest, ok := strings.CutPrefix(name, dir+"/"); ok {
				in[rest] = e
			}
		}
		f.files = in
		return nil
	}
	return notAnExport("it is no export from Preston.")
}

// open reads a file of the zip, counting what it unpacks to.
func (f *ImportFile) open(name string, most int64) (io.ReadCloser, error) {
	e := f.files[name]
	if e == nil {
		return nil, nil
	}
	r, err := e.Open()
	if err != nil {
		return nil, notAnExport("%s is damaged.", name)
	}
	return &counting{f: f, r: r, left: most}, nil
}

// counting is a file of a zip read within its own limit and that of the whole.
type counting struct {
	f    *ImportFile
	r    io.ReadCloser
	left int64
}

func (c *counting) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.left -= int64(n)
	c.f.budget -= int64(n)
	if c.left < 0 || c.f.budget < 0 {
		return 0, errTooMuch
	}
	return n, err
}

func (c *counting) Close() error { return c.r.Close() }

func (f *ImportFile) read(name string, most int64) ([]byte, error) {
	r, err := f.open(name, most)
	if err != nil || r == nil {
		return nil, err
	}
	defer func() { _ = r.Close() }()
	b, err := io.ReadAll(r)
	var said *apperr.Error
	if err != nil && !errors.As(err, &said) {
		return nil, notAnExport("%s is damaged.", name)
	}
	return b, err
}

// readHead reads preston.json as it comes, so that it is never held whole.
func (f *ImportFile) readHead(ctx context.Context) error {
	r, err := f.open(exchangeHead, maxImportHead)
	if err != nil {
		return err
	}
	defer func() { _ = r.Close() }()
	bad := func(err error) error {
		var said *apperr.Error
		if errors.As(err, &said) {
			return err
		}
		return notAnExport("its preston.json can't be read.")
	}
	d := json.NewDecoder(r)
	opens := func(want json.Delim) error {
		t, err := d.Token()
		if err == nil && t != want {
			err = errors.New("not what was expected")
		}
		return err
	}
	if err := opens('{'); err != nil {
		return bad(err)
	}
	about := map[string]json.RawMessage{}
	total := 0
	for d.More() {
		t, err := d.Token()
		if err != nil {
			return bad(err)
		}
		key, _ := t.(string)
		if key != "rows" {
			var raw json.RawMessage
			if err := d.Decode(&raw); err != nil {
				return bad(err)
			}
			about[key] = raw
			continue
		}
		raw, _ := json.Marshal(about)
		if err := json.Unmarshal(raw, &f.about); err != nil {
			return bad(err)
		}
		if f.about.Format != exchangeFormat {
			return notAnExport("it is no export from Preston.")
		}
		if f.about.Version > exchangeVersion {
			return notAnExport("a newer Preston made it. Update this one first.")
		}
		if err := opens('{'); err != nil {
			return bad(err)
		}
		for d.More() {
			t, err := d.Token()
			if err != nil {
				return bad(err)
			}
			name, _ := t.(string)
			e := entities[name]
			if name == updateRows {
				e = nil
			}
			if e == nil {
				f.notice("It holds things that this Preston doesn't know. Those are left out.")
			}
			if err := opens('['); err != nil {
				return bad(err)
			}
			for d.More() {
				var line exchangeLine
				if err := d.Decode(&line); err != nil {
					return bad(err)
				}
				if total++; total > maxImportRows || total%1000 == 0 && ctx.Err() != nil {
					return cmp.Or(ctx.Err(), errTooMuch)
				}
				if e != nil {
					f.take(e, line)
				}
			}
			if err := opens(']'); err != nil {
				return bad(err)
			}
		}
		if err := opens('}'); err != nil {
			return bad(err)
		}
	}
	if f.about.Format != exchangeFormat {
		return notAnExport("it is no export from Preston.")
	}
	if len(f.rows["note"]) > maxImportNotes {
		return errTooMuch
	}
	return nil
}

// exchangeLine is exchangeRow with its fields as they are written.
type exchangeLine struct {
	exchangeRow
	Fields map[string]json.RawMessage `json:"fields"`
}

// take holds one row to what its fields may hold.
func (f *ImportFile) take(e *entity, line exchangeLine) {
	lost := func() { f.count("%d things in it are damaged or not complete, and are left out.") }
	if !idPattern.MatchString(line.ID) {
		lost()
		return
	}
	r := &row{id: line.ID, values: map[string]any{}, clocks: map[string]string{}}
	in := &inRow{e: e, was: line.ID, row: r, made: line.Made, changed: line.Changed, path: line.Path, doc: line.Doc, history: line.History, hash: line.Hash, clocked: len(line.Clocks) > 0}
	if e.field("storage_key") != nil {
		switch b := f.files[line.Path]; {
		case b == nil:
			f.count("%d files are not in it, so they can't come along.")
			return
		case e.name == "note_attachment" && b.UncompressedSize64 > MaxAttachment:
			f.count("%d files on notes are over 25 MB, so they can't come along.")
			return
		}
	}
	for name := range line.Fields {
		if e.field(name) == nil {
			f.notice("It holds things that this Preston doesn't know. Those are left out.")
		}
	}
	for i := range e.fields {
		fd := &e.fields[i]
		how := exchanged[e.name][fd.name]
		if how != let {
			r.clocks[fd.name] = line.Clocks[fd.name]
		}
		switch how {
		case let, inFile, measured, inDoc:
			continue
		case inText:
			r.values[fd.name] = ""
			continue
		case person, owned:
			// Only whether there is someone.
			var id string
			_ = json.Unmarshal(line.Fields[fd.name], &id)
			r.values[fd.name] = nilIfEmpty(id)
			continue
		}
		raw, given := line.Fields[fd.name]
		val, err := any(nil), errors.New("not given")
		if given {
			if val, err = decode(fd, raw); err != nil {
				val, err = mended(fd, raw)
			}
		}
		if err != nil {
			def, has := defaultOf(fd)
			switch {
			case has:
				val = def
				if fd.kind == kJSON && def != nil {
					b, _ := json.Marshal(def)
					val = jsonText(b)
				}
			case fd.name == "sort_key":
				val = "" // it comes last
			case fd.kind == kString && fd.max == 0 && !fd.required:
				val = ""
			case fd.name == "icon", !fd.required && (fd.kind == kString || fd.kind == kText || fd.kind == kEnum):
				val = ""
			default:
				lost()
				return
			}
		}
		r.values[fd.name] = val
	}
	f.rows[e.name] = append(f.rows[e.name], in)
}

// mended is a text that is too long, or has what its field doesn't take, made to fit: a
// name that another app wrote may be anything.
func mended(f *field, raw json.RawMessage) (any, error) {
	var s string
	if f.kind != kString && f.kind != kText || json.Unmarshal(raw, &s) != nil {
		return nil, errors.New("can't be mended")
	}
	s = strings.ReplaceAll(s, "\x00", "")
	if f.kind == kString {
		s = strings.Join(strings.FieldsFunc(s, func(r rune) bool { return r == '\r' || r == '\n' || r == '\t' }), " ")
		s = trimmed(s)
	}
	if r := []rune(s); f.max > 0 && len(r) > f.max {
		s = trimmed(string(r[:f.max]))
	}
	return s, f.holds(s)
}

// settle has the rows agree with one another: plain IDs, and references to nothing but
// what is there and may be named.
func (f *ImportFile) settle() {
	plain := map[string]string{}
	seen := map[string]bool{}
	for _, name := range syncOrder {
		f.rows[name] = slices.DeleteFunc(f.rows[name], func(r *inRow) bool {
			// IDs are of one space here, as those of a text's links don't say of what.
			if seen[r.was] {
				f.count("%d things in it are damaged or not complete, and are left out.")
				return true
			}
			seen[r.was] = true
			if r.id = r.was; !isPlainID(r.id) {
				r.id = drawnID("export\n" + f.about.Notebook.ID + "\n" + r.was)
				plain[r.was] = r.id
			}
			r.row.id = r.id
			return false
		})
	}
	there := map[string]map[string]*inRow{}
	for _, name := range syncOrder {
		e := entities[name]
		there[name] = map[string]*inRow{}
		for _, r := range f.rows[name] {
			there[name][r.id] = r
		}
		f.rows[name] = slices.DeleteFunc(f.rows[name], func(r *inRow) bool {
			for i := range e.fields {
				fd := &e.fields[i]
				how, val := exchanged[name][fd.name], r.row.values[fd.name]
				if how == kept && len(plain) > 0 {
					r.row.values[fd.name] = renameKept(e, fd.name, val, plain)
				}
				id, _ := val.(string)
				if how != named || id == "" {
					continue
				}
				if plain[id] != "" {
					id = plain[id]
				}
				// What is named later is looked at below.
				if !slices.Contains(ahead, fd.name) && namesA(fd) != name && there[namesA(fd)][id] == nil {
					if fd.required {
						delete(there[name], r.id)
						return true
					}
					r.row.values[fd.name] = nil
					continue
				}
				r.row.values[fd.name] = id
			}
			return false
		})
	}
	f.notes = there["note"]
	f.settleTree(there["note"], f.rows["note"], maxNoteDeep, []string{"subnotebook_id"})
	f.settleTree(there["folder"], f.rows["folder"], maxFolderDepth, []string{"subnotebook_id"})
	f.settleOnNotes(there)
	for _, r := range f.rows["file"] {
		if folder := there["folder"][text(r.row, "folder_id")]; folder != nil && folder.row.values["subnotebook_id"] != r.row.values["subnotebook_id"] {
			r.row.values["folder_id"] = nil
		}
	}
	f.rows["favorite"] = slices.DeleteFunc(f.rows["favorite"], func(r *inRow) bool {
		return (r.row.values["note_id"] == nil) == (r.row.values["subnotebook_id"] == nil)
	})
	f.rows["dictionary_word"] = slices.DeleteFunc(f.rows["dictionary_word"], func(r *inRow) bool {
		return r.row.values["user_id"] != nil && r.row.values["subnotebook_id"] != nil
	})
	for _, name := range syncOrder {
		if entities[name].field("sort_key") != nil {
			keysFor(f.rows[name])
		}
	}
}

// keysFor gives those without a key to be sorted by one after all others.
func keysFor(rows []*inRow) {
	last := ""
	for _, r := range rows {
		last = max(last, text(r.row, "sort_key"))
	}
	for _, r := range rows {
		if text(r.row, "sort_key") != "" {
			continue
		}
		next, err := keyAfter(last)
		if err != nil || len(next) > 64 {
			next = "a0"
		}
		r.row.values["sort_key"], last = next, next
	}
}

// settleTree takes the rings out of a tree, and what goes too deep up, and has each in the
// same place as what it is under.
func (f *ImportFile) settleTree(there map[string]*inRow, rows []*inRow, most int, same []string) {
	deep := map[string]int{}
	var depth func(r *inRow, seen int) int
	depth = func(r *inRow, seen int) int {
		if d, ok := deep[r.id]; ok {
			return d
		}
		deep[r.id] = 1 // for one that comes back to itself
		above := there[text(r.row, "parent_id")]
		if above == nil || above == r {
			r.row.values["parent_id"] = nil
			return 1
		}
		if seen > 100_000 {
			r.row.values["parent_id"] = nil
			return 1
		}
		d := depth(above, seen+1) + 1
		if text(above.row, "parent_id") == r.id {
			r.row.values["parent_id"] = nil
			d = 1
		}
		if d > most {
			r.row.values["parent_id"] = above.row.values["parent_id"]
			d = most
		}
		deep[r.id] = d
		return d
	}
	for _, r := range rows {
		depth(r, 0)
	}
	// A longer ring is one that still has no top.
	for _, r := range rows {
		at := r
		for n := 0; at != nil; n++ {
			if n > most+1 {
				r.row.values["parent_id"] = nil
				break
			}
			at = there[text(at.row, "parent_id")]
		}
	}
	placed := map[string]bool{}
	var place func(r *inRow)
	place = func(r *inRow) {
		if placed[r.id] {
			return
		}
		placed[r.id] = true
		if above := there[text(r.row, "parent_id")]; above != nil {
			place(above)
			for _, name := range same {
				r.row.values[name] = above.row.values[name]
			}
		}
	}
	for _, r := range rows {
		place(r)
	}
}

// settleOnNotes holds what is on notes to what the app keeps to: a picture is one of the
// note's own files, a line joins shapes of its own drawing, and there is a most of each.
func (f *ImportFile) settleOnNotes(there map[string]map[string]*inRow) {
	on := func(entity, id, note string) bool {
		r := there[entity][id]
		return r != nil && text(r.row, "note_id") == note
	}
	for _, n := range f.rows["note"] {
		if id := text(n.row, "picture_id"); id != "" && !on("note_attachment", id, n.id) {
			n.row.values["picture_id"] = nil
		}
	}
	few := func(name, of string, most int) {
		n := map[string]int{}
		f.rows[name] = slices.DeleteFunc(f.rows[name], func(r *inRow) bool {
			at := text(r.row, of)
			if n[at]++; n[at] <= most {
				return false
			}
			delete(there[name], r.id)
			f.count("%d things are left out, since there are more in one place than Preston takes.")
			return true
		})
	}
	few("note_field", "note_id", maxNoteFields)
	few("note_drawing", "note_id", maxNoteDrawings)
	f.rows["note_comment"] = slices.DeleteFunc(f.rows["note_comment"], func(r *inRow) bool {
		return !on("note_thread", text(r.row, "thread_id"), text(r.row, "note_id"))
	})
	f.rows["drawing_shape"] = slices.DeleteFunc(f.rows["drawing_shape"], func(r *inRow) bool {
		gone := !on("note_drawing", text(r.row, "drawing_id"), text(r.row, "note_id"))
		if gone {
			delete(there["drawing_shape"], r.id)
		}
		return gone
	})
	few("drawing_shape", "drawing_id", maxDrawingShapes)
	for _, r := range f.rows["drawing_shape"] {
		for _, name := range []string{"from_id", "to_id"} {
			end := there["drawing_shape"][text(r.row, name)]
			if end == nil || end == r || text(end.row, "drawing_id") != text(r.row, "drawing_id") ||
				slices.Contains(lineKinds, text(end.row, "kind")) || slices.Contains(unjoined, text(end.row, "kind")) {
				r.row.values[name] = nil
			}
		}
		if id := text(r.row, "image_id"); id != "" && !on("note_attachment", id, text(r.row, "note_id")) {
			r.row.values["image_id"] = nil
		}
		if text(r.row, "kind") != "path" && !onlyPairs(r.row.values["points"]) {
			r.row.values["points"] = nil
		}
	}
}

// runs are the kinds of address that do something other than go somewhere.
var runs = []string{"javascript", "vbscript", "data", "file", "blob"}

// plainLink is a link's address if it only goes somewhere, and otherwise "".
func plainLink(address string) string {
	s := strings.Map(func(r rune) rune {
		if r <= ' ' || r == 0x7f {
			return -1
		}
		return r
	}, html.UnescapeString(address))
	if scheme, _, ok := strings.Cut(s, ":"); ok && slices.Contains(runs, strings.ToLower(scheme)) {
		return ""
	}
	return address
}

// readTexts reads every note's text. One that nobody changed since the export is taken from
// its live document, whose places comments and links to paragraphs name; the words of one
// that someone did change go over that document.
func (f *ImportFile) readTexts(ctx context.Context) error {
	at := map[string]string{} // the address in the app of each file of the export
	for _, n := range f.rows["note"] {
		if n.path != "" {
			at[n.path] = "/notes?note=" + n.id
		}
	}
	for name, part := range map[string]string{"note_attachment": attachmentsPart, "file_version": versionsPart} {
		for _, r := range f.rows[name] {
			if r.path != "" {
				at[r.path] = keptFile(f.about.Notebook.ID, part, r.id)
			}
		}
	}
	files := map[string]string{}
	for _, name := range []string{"note_attachment", "file_version"} {
		for _, r := range f.rows[name] {
			files[r.was] = r.id
		}
	}
	var all int64
	for _, n := range f.rows["note"] {
		if err := ctx.Err(); err != nil {
			return err
		}
		t, err := f.readText(n, at, files)
		if err != nil {
			return err
		}
		n.text = t
		if all += int64(len(t.update) + len(t.md)); all > maxImportText {
			return errTooMuch
		}
	}
	return nil
}

func (f *ImportFile) readText(n *inRow, at, files map[string]string) (*noteText, error) {
	md, err := f.read(n.path, maxOneText)
	if err != nil {
		return nil, err
	}
	var live [][]byte
	if n.doc != "" {
		b, err := f.read(n.doc, maxOneText)
		if err != nil {
			return nil, err
		}
		if len(b) > 0 && ydoc.Check(b) == nil && ydoc.Parts(b, ydoc.MaxParts) <= ydoc.MaxParts {
			live = [][]byte{b}
		} else if len(b) > 0 {
			f.count("The live text of %d notes is damaged. Their Markdown is taken in its place.")
		}
	}
	var doc *ydoc.Node
	if len(live) > 0 {
		if doc, err = ydoc.Read(live...); err != nil {
			live, doc = nil, nil
		}
	}
	changed := md != nil && !strings.EqualFold(n.hash, hashOf(md))
	if doc == nil || changed {
		doc = ydoc.Parse(withoutFrontMatter(string(md)))
		doc, _ = ydoc.Readdress(doc, func(address string, _ bool) string {
			if to, rest, ok := placeOfAddress(n.path, address); ok && at[to] != "" {
				return at[to] + rest
			}
			return address
		})
	}
	doc, _ = ydoc.Readdress(doc, func(address string, picture bool) string { return f.inside(address, picture, files) })
	update, err := ydoc.Replace(live, doc, freshClient())
	if err != nil {
		return nil, notAnExport("the text of %q can't be read.", nameOf(n.row.values))
	}
	if update != nil {
		if update, err = ydoc.Compact(append(live, update)...); err != nil {
			// Better its words alone than none.
			if update, err = ydoc.Replace(nil, doc, freshClient()); err != nil {
				return nil, err
			}
		}
	} else if len(live) > 0 {
		update = live[0]
	}
	out := &noteText{update: update, md: writeBody(doc)}
	if bodyTooLong(out.md) || len(update)*4/3+4 > maxRowChars {
		return nil, notAnExport("the text of %q is longer than a note can be.", nameOf(n.row.values))
	}
	return out, nil
}

// inside is an address in a text as this app has it: one of the app the export is from
// leads into this one, and one that would run something leads nowhere.
func (f *ImportFile) inside(address string, picture bool, files map[string]string) string {
	if m := keptAddress.FindStringSubmatch(address); m != nil && files[m[3]] != "" {
		return keptFile(f.about.Notebook.ID, m[2], files[m[3]])
	}
	if picture {
		return address
	}
	if u, err := url.Parse(address); err == nil && (u.Scheme == "http" || u.Scheme == "https") {
		if id := u.Query().Get("note"); f.notes[id] != nil {
			out := "/notes?note=" + id
			if u.Fragment != "" {
				out += "#" + u.EscapedFragment()
			}
			return out
		}
	}
	return plainLink(address)
}

// withoutFrontMatter is a Markdown file's text after what the export put before it.
func withoutFrontMatter(md string) string {
	md = strings.ReplaceAll(strings.TrimPrefix(md, "\ufeff"), "\r\n", "\n")
	rest, ok := strings.CutPrefix(md, "---\n")
	if !ok {
		return md
	}
	if _, after, ok := strings.Cut("\n"+rest, "\n---\n"); ok {
		return strings.TrimPrefix(after, "\n")
	}
	return md
}

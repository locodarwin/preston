package syncer

// What Tidy and What takes up room can't know from a device's own copy: which notes and
// files that a text names are gone for good, and not only out of this person's sight; which
// notes have nothing in them, by the server's own rule and with nothing in their history;
// and which files are used, by a note that this person can't see too. It only looks.

import (
	"context"
	"database/sql"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/ids"
	"github.com/locodarwin/preston/server/internal/notetemplates"
)

// LostLink is a link in a note to a note that is gone, or in the trash.
type LostLink struct {
	Note, Target string
	InTrash      bool
}

// LostFile is a picture or a file that a note shows or links to, and that is gone or in
// the trash.
type LostFile struct {
	Note, Kind, ID string
	InTrash        bool
}

// Untidy is what there is to tidy up in a notebook, as far as the one asking sees it.
type Untidy struct {
	Links      []LostLink
	Files      []LostFile
	EmptyNotes []string
}

// What a note's text names a file, a picture and a version of a file with.
const uuidForm = `[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`

var (
	anyID       = regexp.MustCompile(uuidForm)
	linkInText  = regexp.MustCompile(`\]\(\s*<?([^)\s>]+)`)
	pictureHere = regexp.MustCompile(`/api/v1/notebooks/[^/\s]+/attachments/(` + uuidForm + `)/file`)
	fileHere    = regexp.MustCompile(`/(?:files|subnotebooks/` + uuidForm + `)\?(?:[^)\s>]*&)?file=(` + uuidForm + `)`)
)

// restedFor is how long a note has been as it is before it is called empty: someone may
// have made it just now, to write in.
const restedFor = time.Hour

// Untidy looks through a notebook for what is lost and what is empty.
func (s *Service) Untidy(ctx context.Context, userID, notebookID string) (*Untidy, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	out := &Untidy{Links: []LostLink{}, Files: []LostFile{}, EmptyNotes: []string{}}
	if err := s.lost(ctx, v, notebookID, out); err != nil {
		return nil, err
	}
	if out.EmptyNotes, err = s.emptyNotes(ctx, v, notebookID); err != nil {
		return nil, err
	}
	return out, nil
}

// liveNotes is the condition for the notes someone sees that are not in the trash, nor in
// a subnotebook that is.
func liveNotes(v *viewer, notebookID string) (string, []any) {
	where, args := "notes.notebook_id = ? AND notes.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM subnotebooks p WHERE p.id = notes.subnotebook_id AND p.deleted_at IS NOT NULL)", []any{notebookID}
	if cond, more := seenWhere(entities["note"], v, notebookID, "notes", false, 0); cond != "" {
		where, args = where+" AND "+cond, append(args, more...)
	}
	return where, args
}

// lost finds the links, pictures and files in the notes someone sees that lead to nothing.
func (s *Service) lost(ctx context.Context, v *viewer, notebookID string, out *Untidy) error {
	d := s.st.DB()
	where, args := liveNotes(v, notebookID)
	named := map[string]bool{}
	name := func(kind, note, id string) {
		id = strings.ToLower(id)
		if key := kind + note + id; named[key] {
			return
		} else {
			named[key] = true
		}
		if kind == "note" {
			out.Links = append(out.Links, LostLink{Note: note, Target: id})
		} else {
			out.Files = append(out.Files, LostFile{Note: note, Kind: kind, ID: id})
		}
	}
	err := eachPair(ctx, d, rebind(d.Dialect, "SELECT id, body FROM notes WHERE "+where), args, func(note, text string) {
		for _, m := range linkInText.FindAllStringSubmatch(text, -1) {
			if id := LinkTarget(m[1]); id != "" {
				name("note", note, id)
			}
		}
		for _, m := range pictureHere.FindAllStringSubmatch(text, -1) {
			name("picture", note, m[1])
		}
		for _, m := range fileHere.FindAllStringSubmatch(text, -1) {
			name("file", note, m[1])
		}
	})
	if err != nil {
		return err
	}
	// A field that is a link or a picture holds the ID itself.
	for kind, holds := range map[string]string{notetemplates.Link: "note", notetemplates.Picture: "picture"} {
		err := eachPair(ctx, d, rebind(d.Dialect, "SELECT f.note_id, f.value FROM note_fields f JOIN notes ON notes.id = f.note_id WHERE f.deleted_at IS NULL AND f.value <> '' AND f.kind = ? AND "+where),
			append([]any{kind}, args...), func(note, id string) { name(holds, note, id) })
		if err != nil {
			return err
		}
	}
	err = eachPair(ctx, d, rebind(d.Dialect, "SELECT l.note_id, l.file_id FROM note_files l JOIN notes ON notes.id = l.note_id WHERE l.deleted_at IS NULL AND "+where), args, func(note, file string) { name("file", note, file) })
	if err != nil {
		return err
	}
	links := out.Links[:0]
	for _, l := range out.Links {
		gone, inTrash, err := s.isLost(ctx, v, "note", l.Target)
		if err != nil {
			return err
		}
		if l.InTrash = inTrash; gone || inTrash {
			links = append(links, l)
		}
	}
	files := out.Files[:0]
	for _, f := range out.Files {
		entity := "file"
		if f.Kind == "picture" {
			entity = "note_attachment"
		}
		gone, inTrash, err := s.isLost(ctx, v, entity, f.ID)
		if err != nil {
			return err
		}
		if f.InTrash = inTrash; gone || inTrash {
			files = append(files, f)
		}
	}
	out.Links, out.Files = links, files
	return nil
}

// isLost is whether a row is gone for good, or in the trash where the viewer sees that.
// One that is there and out of their sight is neither: that it is there is all they hear,
// and only as nothing being said of it. Not even that of somebody's note for a day, whose
// ID can be worked out: nothing is said of one they don't see, there or not.
func (s *Service) isLost(ctx context.Context, v *viewer, entity, id string) (gone, inTrash bool, err error) {
	d := s.st.DB()
	e := entities[entity]
	r, err := loadRow(ctx, d, d.Dialect, e, id)
	if err != nil {
		return false, false, err
	}
	if !r.exists {
		return !ids.IsHashed(id), false, nil
	}
	if entity == "note_attachment" {
		// A picture has no place in the trash of its own.
		return r.values["deleted_at"] != nil, false, nil
	}
	deleted := r.values["deleted_at"] != nil
	if in, _ := r.values["subnotebook_id"].(string); in != "" && !deleted {
		deleted, err = anyRow(ctx, d, d.Dialect, "SELECT 1 FROM subnotebooks WHERE id = ? AND deleted_at IS NOT NULL", in)
		if err != nil {
			return false, false, err
		}
	}
	if !deleted {
		return false, false, nil
	}
	in, err := scopeOf(ctx, d, d.Dialect, e, r)
	if err != nil {
		return false, false, err
	}
	return false, v.sees(in), nil
}

// emptyNotes are the notes with nothing in them, now or in their history, that someone
// may delete. A tag is something here, though a note goes by itself with one, and so is a
// day: Today sees to its own.
func (s *Service) emptyNotes(ctx context.Context, v *viewer, notebookID string) ([]string, error) {
	d := s.st.DB()
	where, args := liveNotes(v, notebookID)
	ids, err := queryIDs(ctx, d, rebind(d.Dialect, "SELECT id FROM notes WHERE "+where+" AND day IS NULL AND TRIM(title) = '' AND tags = '[]' AND LENGTH(body) <= ? AND updated_at < ? ORDER BY id"),
		append(args, maxBlankBody, s.now().UTC().Add(-restedFor))...)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, id := range ids {
		r, err := loadRow(ctx, d, d.Dialect, entities["note"], id)
		if err != nil {
			return nil, err
		}
		if !r.exists || v.mayWriteIn(entities["note"], ownScope(entities["note"], r), authz.All, nil) != nil {
			continue
		}
		nothing, err := leftNothing(ctx, d, d.Dialect, r)
		if err != nil {
			return nil, err
		}
		if nothing {
			out = append(out, id)
		}
	}
	return out, nil
}

// FileUses is which files and versions of files in a notebook something uses.
type FileUses struct {
	Files, Versions []string
}

// textsWithFiles are all the places a person can write an address in: what is there now, what
// was taken off a note and can be put back, and what a note said before. A note in the
// trash uses its files still.
var textsWithFiles = []struct{ table, column string }{
	{"notes", "body"},
	{"note_versions", "body"},
	{"note_fields", "value"},
	{"note_comments", "body"},
	{"note_templates", "body"},
	{"subnotebooks", "description"},
}

// FileUses gives the live files someone sees that are used, wherever that is: a note links
// to one, or something written names one or a version of one. It is the one place that
// knows, for whoever is about to delete a file. That it is used is all they hear, and not
// where.
func (s *Service) FileUses(ctx context.Context, userID, notebookID string) (*FileUses, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	named, used := map[string]bool{}, map[string]bool{}
	for _, in := range textsWithFiles {
		err := eachPair(ctx, d, "SELECT '', "+in.column+" FROM "+in.table+" WHERE "+in.column+" LIKE '%file%'", nil, func(_, text string) {
			for _, id := range anyID.FindAllString(text, -1) {
				named[strings.ToLower(id)] = true
			}
		})
		if err != nil {
			return nil, err
		}
	}
	err = eachPair(ctx, d, rebind(d.Dialect, "SELECT file_id, '' FROM note_files WHERE notebook_id = ? AND deleted_at IS NULL"), []any{notebookID}, func(file, _ string) { used[file] = true })
	if err != nil {
		return nil, err
	}
	versionOf := map[string]string{}
	err = eachPair(ctx, d, rebind(d.Dialect, "SELECT file_id, id FROM file_versions WHERE notebook_id = ?"), []any{notebookID}, func(file, version string) {
		if named[version] {
			used[file], versionOf[version] = true, file
		}
	})
	if err != nil {
		return nil, err
	}
	e := entities["file"]
	query, args := "SELECT id FROM files WHERE notebook_id = ? AND deleted_at IS NULL", []any{notebookID}
	if cond, more := seenWhere(e, v, notebookID, "files", false, 0); cond != "" {
		query, args = query+" AND "+cond, append(args, more...)
	}
	ids, err := queryIDs(ctx, d, rebind(d.Dialect, query+" ORDER BY id"), args...)
	if err != nil {
		return nil, err
	}
	out, seen := &FileUses{Files: []string{}, Versions: []string{}}, map[string]bool{}
	for _, id := range ids {
		if seen[id] = true; used[id] || named[id] {
			out.Files = append(out.Files, id)
		}
	}
	for version, file := range versionOf {
		if seen[file] {
			out.Versions = append(out.Versions, version)
		}
	}
	slices.Sort(out.Versions)
	return out, nil
}

// eachPair reads the rows of a query of two texts.
func eachPair(ctx context.Context, q querier, query string, args []any, do func(a, b string)) error {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var a, b sql.NullString
		if err := rows.Scan(&a, &b); err != nil {
			return err
		}
		do(a.String, b.String)
	}
	return rows.Err()
}

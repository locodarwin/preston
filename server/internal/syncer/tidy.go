package syncer

// What Tidy and What takes up room can't know from a device's own copy: which notes and
// files that a text names are gone for good, and not only out of this person's sight; which
// notes have nothing in them, by the server's own rule and with nothing in their history;
// and which files no note uses, one that this person can't see included. It only looks.

import (
	"context"
	"database/sql"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/authz"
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
	Links       []LostLink
	Files       []LostFile
	EmptyNotes  []string
	UnusedFiles []string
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

// Untidy looks through a notebook for what is lost, empty and unused.
func (s *Service) Untidy(ctx context.Context, userID, notebookID string) (*Untidy, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	out := &Untidy{Links: []LostLink{}, Files: []LostFile{}, EmptyNotes: []string{}, UnusedFiles: []string{}}
	if err := s.lost(ctx, v, notebookID, out); err != nil {
		return nil, err
	}
	if out.EmptyNotes, err = s.emptyNotes(ctx, v, notebookID); err != nil {
		return nil, err
	}
	if out.UnusedFiles, err = s.unusedFiles(ctx, v, notebookID); err != nil {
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
// and only as nothing being said of it.
func (s *Service) isLost(ctx context.Context, v *viewer, entity, id string) (gone, inTrash bool, err error) {
	d := s.st.DB()
	e := entities[entity]
	r, err := loadRow(ctx, d, d.Dialect, e, id)
	if err != nil {
		return false, false, err
	}
	if !r.exists || isEmptied(e, r) {
		return true, false, nil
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

// unusedFiles are the live files someone may delete that no note uses, wherever it is:
// none links to one, and nothing written in a note, its fields, a comment or a template
// names one or a version of one. A note in the trash uses its files still.
func (s *Service) unusedFiles(ctx context.Context, v *viewer, notebookID string) ([]string, error) {
	d := s.st.DB()
	used := map[string]bool{}
	err := eachPair(ctx, d, `SELECT '', body FROM notes WHERE body LIKE '%file%'
		UNION ALL SELECT '', value FROM note_fields WHERE deleted_at IS NULL AND value LIKE '%file%'
		UNION ALL SELECT '', body FROM note_comments WHERE body LIKE '%file%'
		UNION ALL SELECT '', body FROM note_templates WHERE body LIKE '%file%'`, nil, func(_, text string) {
		for _, id := range anyID.FindAllString(text, -1) {
			used[strings.ToLower(id)] = true
		}
	})
	if err != nil {
		return nil, err
	}
	err = eachPair(ctx, d, rebind(d.Dialect, "SELECT file_id, id FROM file_versions WHERE notebook_id = ?"), []any{notebookID}, func(file, version string) {
		if used[version] {
			used[file] = true
		}
	})
	if err != nil {
		return nil, err
	}
	e := entities["file"]
	query, args := "SELECT id FROM files WHERE notebook_id = ? AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM note_files l WHERE l.file_id = files.id AND l.deleted_at IS NULL)", []any{notebookID}
	if cond, more := seenWhere(e, v, notebookID, "files", false, 0); cond != "" {
		query, args = query+" AND "+cond, append(args, more...)
	}
	ids, err := queryIDs(ctx, d, rebind(d.Dialect, query+" ORDER BY id"), args...)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(append([]string{}, ids...), func(id string) bool { return used[id] }), nil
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

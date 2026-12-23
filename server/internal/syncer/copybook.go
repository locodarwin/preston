package syncer

// A copy of a book in another library, for an owner who leaves one where the
// book stays with a co-author: its text, bible, notes, words, drafts and
// files. The comments are others' too, and the history is the book's own;
// neither goes along. The copy is new rows, so the two have nothing to do with
// each other from then on, but for the bytes of files, which the store keeps
// once.

import (
	"context"
	"database/sql"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/store"
)

// copied are the entities of a copy, each after what it names, and which rows
// of one are a project's. What is in the trash stays behind, but for what
// trashed picks: the pictures that a draft shows.
var copied = []struct{ entity, of, trashed string }{
	{"section", "project_id = ?", ""},
	{"space", "project_id = ?", ""},
	{"page", "space_id IN (SELECT id FROM spaces WHERE project_id = ?)", ""},
	{"page_field", copiedPages, ""}, {"page_attachment", copiedPages, ""}, {"page_drawing", copiedPages, ""}, {"drawing_shape", copiedPages, ""},
	{"folder", "project_id = ?", ""},
	{"file", "project_id = ?", "id IN (SELECT v.file_id FROM file_versions v JOIN draft_pictures d ON d.version_id = v.id WHERE d.shown = TRUE AND d.project_id = ?)"},
	{"file_version", "file_id IN (SELECT id FROM files WHERE project_id = ?)", "id IN (SELECT version_id FROM draft_pictures WHERE shown = TRUE AND project_id = ?)"},
	{"page_file", copiedPages, ""},
	{"dictionary_word", "project_id = ?", ""},
}

const copiedPages = "page_id IN (SELECT p.id FROM pages p JOIN spaces s ON s.id = p.space_id WHERE s.project_id = ?)"

// copyBook makes a project's copy in a library, its owner's, inside the
// caller's transaction. Their devices load that library afresh for it.
func (s *Service) copyBook(ctx context.Context, q store.Queries, tx *sql.Tx, from string, p *row, to, ownerID string) error {
	d := s.st.DB()
	now := s.now()
	hlc := serverHLC(now)
	fresh := map[string]string{p.id: uuid.NewString()}
	type one struct {
		e *entity
		r *row
	}
	rows := []one{{entities["project"], p}}
	for _, c := range copied {
		e := entities[c.entity]
		kept, args := "deleted_at IS NULL", []any{p.id}
		if c.trashed != "" {
			kept, args = "("+kept+" OR "+c.trashed+")", append(args, p.id)
		}
		list, err := queryRows(ctx, tx, d.Dialect, e, " WHERE "+c.of+" AND "+kept+" ORDER BY id", args...)
		if err != nil {
			return err
		}
		if tree := placeOf[e.name]; tree == "parent_id" {
			list = parentsFirst(list)
		}
		for _, r := range list {
			values := map[string]any{}
			for _, f := range e.fields {
				values[f.name] = r.values[f.name]
				if id, _ := r.values[f.name].(string); f.kind == kRef && id != "" {
					values[f.name] = nilIfEmpty(fresh[id])
				}
			}
			if fresh[r.id] = workedIDOf(e, to, values); fresh[r.id] == "" {
				fresh[r.id] = uuid.NewString()
			}
			rows = append(rows, one{e, r})
		}
	}
	// A draft may have sections that the book has no more.
	drafted, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT DISTINCT section_id FROM draft_sections WHERE project_id = ? ORDER BY section_id"), p.id)
	if err != nil {
		return err
	}
	for _, id := range drafted {
		if fresh[id] == "" {
			fresh[id] = uuid.NewString()
		}
	}
	// IDs are named inside texts and values too: a picture's address, a link
	// to a page, a drawing's place.
	pairs := []string{from, to}
	for was, is := range fresh {
		pairs = append(pairs, was, is)
	}
	renamed := strings.NewReplacer(pairs...)
	v := serverViewer(ownerID)
	made := map[string]bool{}
	type text struct {
		k        docKind
		id, body string
	}
	var texts []text
	for _, o := range rows {
		c, ok := copyOf(o.e, o.r, fresh, made, renamed, ownerID)
		if !ok {
			continue // it hangs off what was not copied
		}
		c.libraryID = to
		names := make([]string, 0, len(o.e.fields))
		for _, f := range o.e.fields {
			c.clocks[f.name] = hlc
			names = append(names, f.name)
		}
		if err := saveRow(ctx, tx, d.Dialect, o.e, c, names, now); err != nil {
			return err
		}
		made[c.id] = true
		if k, isDoc := kindOfTarget(o.e.name); isDoc {
			if body, _ := c.values[k.field].(string); body != "" {
				texts = append(texts, text{k, c.id, body})
			}
		}
	}
	for _, t := range texts {
		if err := s.markdownWritten(ctx, q, tx, v, to, t.k, t.id, t.body, now); err != nil {
			return err
		}
	}
	if err := s.copyDrafts(ctx, tx, p.id, to, ownerID, fresh, renamed, now); err != nil {
		return err
	}
	return store.ResetMember(ctx, q, to, ownerID)
}

// copyDrafts gives a book's copy its drafts, as the new owner's. Their
// sections are the copy's, so that they can be compared with it and restored,
// and a text that names one of the book's rows names the copy's.
func (s *Service) copyDrafts(ctx context.Context, tx *sql.Tx, from, to, ownerID string, fresh map[string]string, renamed *strings.Replacer, now time.Time) error {
	dialect := s.st.DB().Dialect
	e := entities["draft"]
	drafts, err := queryRows(ctx, tx, dialect, e, " WHERE project_id = ? AND deleted_at IS NULL ORDER BY id", from)
	if err != nil {
		return err
	}
	hashes := map[string]string{} // of the book's texts, the copy's
	for _, r := range drafts {
		sections, err := draftSections(ctx, tx, dialect, r.id)
		if err != nil {
			return err
		}
		texts, err := draftTexts(ctx, tx, dialect, r.id, nil)
		if err != nil {
			return err
		}
		var bodies []string
		for _, t := range texts {
			if hashes[t.Hash] == "" {
				body := renamed.Replace(t.Text)
				hashes[t.Hash] = hashText(body)
				bodies = append(bodies, body)
			}
		}
		c := &row{id: uuid.NewString(), libraryID: to, values: maps.Clone(r.values), clocks: map[string]string{}}
		c.values["project_id"], c.values["created_by"] = fresh[from], ownerID
		names := make([]string, len(e.fields))
		for i, f := range e.fields {
			names[i] = f.name
			c.clocks[f.name] = serverHLC(now)
		}
		if err := saveRow(ctx, tx, dialect, e, c, names, now); err != nil {
			return err
		}
		for i := range sections {
			x := &sections[i]
			if synopsis := renamed.Replace(x.Synopsis); hashes[hashText(x.Synopsis)] == "" {
				hashes[hashText(x.Synopsis)] = hashText(synopsis)
				bodies = append(bodies, synopsis)
			}
			x.ID, x.ParentID, x.Synopsis, x.Hash = fresh[x.ID], fresh[x.ParentID], renamed.Replace(x.Synopsis), hashes[x.Hash]
		}
		if err := keepTexts(ctx, tx, dialect, fresh[from], bodies, now); err != nil {
			return err
		}
		if err := insertSections(ctx, tx, dialect, c.id, fresh[from], sections); err != nil {
			return err
		}
		if err := showDrawn(ctx, tx, dialect, c.id, fresh[from]); err != nil {
			return err
		}
	}
	return nil
}

// copyOf is a row of the copy: what it names is the copy's, it is the new
// owner's, and it is held by nobody. It is false for one that needs what the
// copy lacks.
func copyOf(e *entity, r *row, fresh map[string]string, made map[string]bool, renamed *strings.Replacer, ownerID string) (*row, bool) {
	c := &row{id: fresh[r.id], values: map[string]any{}, clocks: map[string]string{}}
	for _, f := range e.fields {
		val := r.values[f.name]
		switch f.kind {
		case kRef:
			id, _ := val.(string)
			if id == "" {
				break
			}
			if val = nilIfEmpty(fresh[id]); val == nil || !made[fresh[id]] {
				if val = nil; !f.nullable {
					return nil, false
				}
			}
		case kSelf:
			if f.required {
				val = ownerID
			} else {
				val = nil
			}
		case kUser:
			val = ownerID
		case kJSON:
			if j, ok := val.(jsonText); ok {
				val = jsonText(renamed.Replace(string(j)))
			}
		case kString, kText:
			if str, ok := val.(string); ok && f.name != "storage_key" {
				val = renamed.Replace(str)
			}
		}
		c.values[f.name] = val
	}
	switch e.name {
	case "project":
		c.values["private"], c.values["series_number"] = false, ""
	case "page":
		c.values["locked_at"] = nil
	case "file":
		c.values["checked_out_at"] = nil
	}
	return c, true
}

// parentsFirst orders the rows of a tree so that each comes after its parent.
// One whose parent is not among them comes with the tops.
func parentsFirst(list []*row) []*row {
	there := map[string]bool{}
	for _, r := range list {
		there[r.id] = true
	}
	placed := map[string]bool{}
	out := make([]*row, 0, len(list))
	for len(out) < len(list) {
		before := len(out)
		for _, r := range list {
			parent, _ := r.values["parent_id"].(string)
			if !placed[r.id] && (parent == "" || !there[parent] || placed[parent]) {
				placed[r.id] = true
				out = append(out, r)
			}
		}
		if len(out) == before {
			// A ring, which the server never makes: the rest as they come.
			out = append(out, slices.DeleteFunc(slices.Clone(list), func(r *row) bool { return placed[r.id] })...)
		}
	}
	return out
}

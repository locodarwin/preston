package syncer

// A copy of a subnotebook in another notebook, for an owner who leaves one where the
// subnotebook stays with an editor: its notes with what is on them, its words and
// its files. The comments are others' too, and the history is the subnotebook's own;
// neither goes along. The copy is new rows, so the two have nothing to do with
// each other from then on, but for the bytes of files, which the store keeps
// once.

import (
	"context"
	"database/sql"
	"slices"
	"strings"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/store"
)

// copied are the entities of a copy, each after what it names, and which rows
// of one are a subnotebook's. What is in the trash stays behind.
var copied = []struct{ entity, of string }{
	{"note", "subnotebook_id = ?"},
	{"note_field", copiedNotes}, {"note_attachment", copiedNotes}, {"note_drawing", copiedNotes}, {"drawing_shape", copiedNotes},
	{"folder", "subnotebook_id = ?"},
	{"file", "subnotebook_id = ?"},
	{"file_version", "file_id IN (SELECT id FROM files WHERE subnotebook_id = ?)"},
	{"note_file", copiedNotes},
	{"dictionary_word", "subnotebook_id = ?"},
}

const copiedNotes = "note_id IN (SELECT id FROM notes WHERE subnotebook_id = ?)"

// copySubnotebook makes a subnotebook's copy in a notebook, its owner's, inside the
// caller's transaction. Their devices load that notebook afresh for it.
func (s *Service) copySubnotebook(ctx context.Context, q store.Queries, tx *sql.Tx, from string, p *row, to, ownerID string) error {
	d := s.st.DB()
	now := s.now()
	hlc := serverHLC(now)
	fresh := map[string]string{p.id: uuid.NewString()}
	type one struct {
		e *entity
		r *row
	}
	rows := []one{{entities["subnotebook"], p}}
	for _, c := range copied {
		e := entities[c.entity]
		list, err := queryRows(ctx, tx, d.Dialect, e, " WHERE "+c.of+" AND deleted_at IS NULL ORDER BY id", p.id)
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
	// IDs are named inside texts and values too: a picture's address, a link
	// to a note, a drawing's place.
	pairs := []string{from, to}
	for was, is := range fresh {
		pairs = append(pairs, was, is)
	}
	renamed := strings.NewReplacer(pairs...)
	v := serverViewer(ownerID)
	made := map[string]bool{}
	type text struct{ id, body string }
	var texts []text
	for _, o := range rows {
		c, ok := copyOf(o.e, o.r, fresh, made, renamed, ownerID)
		if !ok {
			continue // it hangs off what was not copied
		}
		c.notebookID = to
		names := make([]string, 0, len(o.e.fields))
		for _, f := range o.e.fields {
			c.clocks[f.name] = hlc
			names = append(names, f.name)
		}
		if err := saveRow(ctx, tx, d.Dialect, o.e, c, names, now); err != nil {
			return err
		}
		made[c.id] = true
		if body, _ := c.values["body"].(string); o.e.name == "note" && body != "" {
			texts = append(texts, text{c.id, body})
		}
	}
	for _, t := range texts {
		if err := s.markdownWritten(ctx, q, tx, v, to, t.id, t.body, now); err != nil {
			return err
		}
	}
	return store.ResetMember(ctx, q, to, ownerID)
}

// ahead are the references that may name a row copied later: a note's picture,
// one of its own files, and the shapes a line joins. The database holds none of
// them to be there.
var ahead = []string{"picture_id", "from_id", "to_id"}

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
			if val = nilIfEmpty(fresh[id]); val == nil || !made[fresh[id]] && !slices.Contains(ahead, f.name) {
				if val = nil; !f.nullable {
					return nil, false
				}
			}
		case kSelf:
			switch {
			case !f.required:
				val = nil
			case e.name != "note": // who made a note is part of it
				val = ownerID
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
	case "subnotebook":
		c.values["private"] = false
	case "note":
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

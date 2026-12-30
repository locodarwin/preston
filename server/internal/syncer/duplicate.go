package syncer

// A copy of a note beside it, with the notes under it: their text, tags, fields, drawings
// and files, whose bytes the store keeps once. The history and the comments are the
// note's own, and stay with it. The copy is new rows, so the two have nothing to do with
// each other from then on.

import (
	"cmp"
	"context"
	"database/sql"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/store"
)

// maxTogether is the most notes that are copied at once.
const maxTogether = 500

// goesAlong are the entities that hang off a note and go along to a copy of it, each after
// what it names.
var goesAlong = []string{"note_attachment", "note_drawing", "drawing_shape", "note_field", "note_file"}

// copying puts what is on a note on another.
type copying struct {
	s          *Service
	q          store.Queries
	tx         *sql.Tx
	actor      string
	v          *viewer // who copies, if what they do is to be undone (runs.go)
	notebookID string
	now        time.Time
	// ids are the copies' IDs so far, by those they were copied from: texts and values name
	// them too.
	ids map[string]string
}

// name says what a row's copy is called from now on.
func (c *copying) name(was, is string) {
	if c.ids == nil {
		c.ids = map[string]string{}
	}
	c.ids[was] = is
}

// renamed is a text with the copies' IDs in it, and renamedID an ID alone.
func (c *copying) renamed(text string) string { return renameText(text, c.ids) }
func (c *copying) renamedID(id string) string { return cmp.Or(c.ids[id], id) }

// namesOne says whether a field of a row holds one ID and nothing else.
func namesOne(e *entity, f *field, r *row) bool {
	if e.name == "note_field" && f.name == "value" {
		return r.values["kind"] == "link" || r.values["kind"] == "picture"
	}
	return f.kind == kRef || f.name == "field_id"
}

// renamedValue is what a field of a row holds, with the new IDs of what it names. Inside a
// text only whole UUIDs are looked for: a person or a script may choose an ID such as "a",
// which is in every text without naming anything.
func renamedValue(e *entity, f *field, r *row, ids map[string]string) any {
	switch v := r.values[f.name].(type) {
	case jsonText:
		if now, ok := renameKept(e, f.name, v, ids).(jsonText); ok {
			v = now
		}
		return jsonText(renameText(string(v), ids))
	case string:
		if f.name == "storage_key" {
			return v
		}
		if now, ok := ids[v]; ok && namesOne(e, f, r) {
			return now
		}
		return renameText(v, ids)
	}
	return r.values[f.name]
}

// rows copies the live rows of some entities from one note to another, but for those that
// skip says no to. They are saved as they are, so nobody is told of a comment again.
func (c *copying) rows(ctx context.Context, from string, to *row, names []string, keep func(e *entity, r *row) bool) error {
	dialect := c.s.st.DB().Dialect
	in := ownScope(entities["note"], to)
	hlc := serverHLC(c.now)
	for _, name := range names {
		e := entities[name]
		list, err := queryRows(ctx, c.tx, dialect, e, " WHERE note_id = ? AND deleted_at IS NULL ORDER BY id", from)
		if err != nil {
			return err
		}
		if keep != nil {
			list = slices.DeleteFunc(list, func(r *row) bool { return !keep(e, r) })
		}
		fresh := map[string]string{from: to.id}
		for _, r := range list {
			values := map[string]any{"note_id": to.id, "field_id": r.values["field_id"], "file_id": r.values["file_id"]}
			if fresh[r.id] = workedIDOf(e, c.notebookID, values); fresh[r.id] == "" {
				fresh[r.id] = uuid.NewString()
			}
			c.name(r.id, fresh[r.id])
		}
		ids := maps.Clone(c.ids)
		if ids == nil {
			ids = map[string]string{}
		}
		ids[from] = to.id
		for _, r := range list {
			made := &row{id: fresh[r.id], notebookID: c.notebookID, values: map[string]any{}, clocks: map[string]string{}}
			fields := make([]string, 0, len(e.fields))
			for _, f := range e.fields {
				made.values[f.name] = renamedValue(e, &f, r, ids)
				if e.name == "note_thread" && f.name == "anchor" {
					made.values[f.name] = "" // a place in the other document: its quote finds it here
				}
				made.clocks[f.name] = hlc
				if e.level != 0 && r.clocks[f.name] != "" {
					// A comment is as old as it was.
					made.clocks[f.name] = r.clocks[f.name]
				}
				fields = append(fields, f.name)
			}
			if err := saveRow(ctx, c.tx, dialect, e, made, fields, c.now); err != nil {
				return err
			}
			if err := logChange(ctx, c.q, c.actor, c.notebookID, e, made, fields, in, c.now); err != nil {
				return err
			}
			if c.v != nil {
				if err := c.s.remember(ctx, c.tx, c.v, e, made, nil, fields, c.now); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// noteToWorkOn is a live note that someone may write in, inside a transaction.
func (s *Service) noteToWorkOn(ctx context.Context, tx *sql.Tx, v *viewer, notebookID, id string) (*row, error) {
	e := entities["note"]
	r, err := loadRow(ctx, tx, s.st.DB().Dialect, e, id)
	if err != nil {
		return nil, err
	}
	if !r.exists || r.notebookID != notebookID || r.values["deleted_at"] != nil || !v.sees(ownScope(e, r)) {
		return nil, apperr.New(apperr.NotFound, "No such note.")
	}
	return r, v.mayWriteIn(e, ownScope(e, r), e.needs(), nil)
}

// DuplicateNote copies a note and those under it, but for what is archived there. The copy
// goes at sortKey among the notes beside it, or last. It returns the copy's ID.
func (s *Service) DuplicateNote(ctx context.Context, userID, notebookID, noteID, sortKey string) (string, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return "", err
	}
	d := s.st.DB()
	e := entities["note"]
	copyID := ""
	err = s.applyTogether(ctx, v, notebookID, func(q store.Queries, tx *sql.Tx, add func(Op) error) error {
		top, err := s.noteToWorkOn(ctx, tx, v, notebookID, noteID)
		if err != nil {
			return err
		}
		if sortKey == "" {
			var last string
			if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT COALESCE(MAX(sort_key), '') FROM notes WHERE notebook_id = ? AND deleted_at IS NULL"+
				" AND COALESCE(subnotebook_id, '') = COALESCE(?, '') AND COALESCE(unfiled_by, '') = COALESCE(?, '') AND COALESCE(parent_id, '') = COALESCE(?, '')"),
				notebookID, top.values["subnotebook_id"], top.values["unfiled_by"], top.values["parent_id"]).Scan(&last); err != nil {
				return err
			}
			if sortKey, err = keyAfter(last); err != nil {
				return err
			}
		}
		notes := []*row{top}
		for i := 0; i < len(notes); i++ {
			below, err := queryRows(ctx, tx, d.Dialect, e, " WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL ORDER BY sort_key, id", notes[i].id)
			if err != nil {
				return err
			}
			if notes = append(notes, below...); len(notes) > maxTogether {
				return refuse(apperr.Invalid, "", "There are too many notes under this one to copy at once. Copy them in parts.")
			}
		}
		c := &copying{s: s, q: q, tx: tx, actor: v.actor, v: v, notebookID: notebookID, now: s.now()}
		fresh := map[string]string{}
		for _, r := range notes {
			fresh[r.id] = uuid.NewString()
			c.name(r.id, fresh[r.id])
		}
		copyID = fresh[noteID]
		made := map[string]*row{}
		for _, r := range notes {
			title, _ := r.values["title"].(string)
			key, _ := r.values["sort_key"].(string)
			fields := map[string]any{"created_by": v.actor, "title": title, "sort_key": key, "parent_id": r.values["parent_id"]}
			if r == top {
				fields["title"], fields["sort_key"] = copyTitle(title), sortKey
			} else if parent, _ := r.values["parent_id"].(string); fresh[parent] != "" {
				fields["parent_id"] = fresh[parent]
			}
			for _, name := range []string{"subnotebook_id", "unfiled_by", "template_id", "aliases", "tags", "icon"} {
				fields[name] = r.values[name]
			}
			if err := add(s.serverOp("note", fresh[r.id], fields)); err != nil {
				return err
			}
			if made[r.id], err = loadRow(ctx, tx, d.Dialect, e, fresh[r.id]); err != nil {
				return err
			}
		}
		for _, r := range notes {
			if err := c.rows(ctx, r.id, made[r.id], goesAlong, nil); err != nil {
				return err
			}
		}
		// Last, once all that a text can name is there.
		for _, r := range notes {
			fields := map[string]any{}
			if body, _ := r.values["body"].(string); body != "" {
				fields["body"] = c.renamed(body)
			}
			if picture, _ := r.values["picture_id"].(string); picture != "" {
				if own := c.renamedID(picture); own != picture {
					fields["picture_id"] = own
				}
			}
			if len(fields) == 0 {
				continue
			}
			if err := add(s.serverOp("note", fresh[r.id], fields)); err != nil {
				return err
			}
		}
		return nil
	})
	return copyID, err
}

// SizeOf is about how much some notes hold, and with under those that a copy takes along:
// what a copy or a merge of them writes. One that they can't see counts for nothing, as one
// that isn't there.
func (s *Service) SizeOf(ctx context.Context, userID, notebookID string, noteIDs []string, under bool) (int, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return 0, err
	}
	d := s.st.DB()
	e := entities["note"]
	total := 0
	for i, id := range noteIDs {
		if i == maxTogether {
			break
		}
		r, err := loadRow(ctx, d, d.Dialect, e, id)
		if err != nil {
			return 0, err
		}
		if !r.exists || r.notebookID != notebookID || !v.sees(ownScope(e, r)) {
			continue
		}
		below := ""
		if under {
			below = " UNION SELECT n.id FROM notes n JOIN these t ON n.parent_id = t.id WHERE n.deleted_at IS NULL AND n.archived_at IS NULL"
		}
		var size int
		if err := d.QueryRowContext(ctx, rebind(d.Dialect, "WITH RECURSIVE these(id) AS (SELECT id FROM notes WHERE id = ?"+below+`)
			SELECT CAST(COALESCE((SELECT SUM(LENGTH(body)) FROM notes WHERE id IN (SELECT id FROM these)), 0)
				+ COALESCE((SELECT SUM(LENGTH(data)) FROM note_updates WHERE deleted_at IS NULL AND note_id IN (SELECT id FROM these)), 0)
				+ COALESCE((SELECT SUM(LENGTH(value)) FROM note_fields WHERE deleted_at IS NULL AND note_id IN (SELECT id FROM these)), 0)
				+ COALESCE((SELECT SUM(LENGTH(body)) FROM note_comments WHERE deleted_at IS NULL AND note_id IN (SELECT id FROM these)), 0)
				+ COALESCE((SELECT SUM(LENGTH(COALESCE(points, '')) + LENGTH(text) + LENGTH(style)) FROM drawing_shapes WHERE deleted_at IS NULL AND note_id IN (SELECT id FROM these)), 0)
			AS BIGINT)`), id).Scan(&size); err != nil {
			return 0, err
		}
		total += size
	}
	return total, nil
}

// copyTitle is what the copy of a note is called. One without a title goes by its text, as
// the note does.
func copyTitle(title string) string {
	if title == "" {
		return ""
	}
	const of, most = " copy", 200
	if r := []rune(title); len(r)+len(of) > most {
		title = strings.TrimSpace(string(r[:most-len(of)]))
	}
	return title + of
}

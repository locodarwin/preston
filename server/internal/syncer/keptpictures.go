package syncer

// Pictures that outlive their note. A picture is a file on one note, and a copy of
// that note's text in another shows it from there. When the note goes for good while
// something that stays shows one of its pictures, all that it said goes, and the
// note itself stays in the database, deleted and empty, for that picture's sake. So
// who sees the picture is who saw it before, wherever it is shown: the place the
// note was in decides it, as ever. A subnotebook that goes for good with such a note
// in it stays in the same way. Neither is in the trash any more, and both go once
// nothing shows the picture.

import (
	"context"
	"database/sql"
	"maps"
	"regexp"
	"slices"
	"time"

	"github.com/locodarwin/preston/server/internal/store"
)

// isEmptied is whether a purge emptied a note or subnotebook and left it for a picture's
// sake. It has no place in any list, which no client can say of a row: to all who
// write, it is gone.
func isEmptied(e *entity, r *row) bool {
	return (e.name == "note" || e.name == "subnotebook") && r.values["sort_key"] == ""
}

// pictureAddress finds the note files that a text shows. A longer address of this
// Preston's, with its host, ends the same.
var pictureAddress = regexp.MustCompile(`/attachments/([A-Za-z0-9-]{1,64})/file`)

// keptEmpty are the notes and subnotebooks that a purge empties but leaves.
type keptEmpty struct {
	notes, subnotebooks []string
	// told says that devices have something to hear of it.
	told bool
}

// of is the kept rows of an entity.
func (k keptEmpty) of(entity string) []string {
	switch entity {
	case "note":
		return k.notes
	case "subnotebook":
		return k.subnotebooks
	}
	return nil
}

// dueToGo is the condition on the rows of e in a notebook that a purge takes, with
// its arguments.
func dueToGo(e *entity, notebookID string, before time.Time) (string, []any) {
	where, args := "notebook_id = ? AND deleted_at IS NOT NULL AND updated_at < ?", []any{notebookID, before}
	if held, more := heldInTrash(e, before); held != "" {
		where, args = where+" AND NOT "+held, append(args, more...)
	}
	return where, args
}

// keepPictures empties the notes that are about to go for good but have a picture that
// is shown elsewhere, and says which they are.
func (s *Service) keepPictures(ctx context.Context, q store.Queries, tx *sql.Tx, notebookID string, before, now time.Time) (keptEmpty, error) {
	var kept keptEmpty
	dialect := s.st.DB().Dialect
	due := map[string]map[string]bool{}
	for _, name := range []string{"note", "subnotebook"} {
		where, args := dueToGo(entities[name], notebookID, before)
		ids, err := queryIDs(ctx, tx, rebind(dialect, "SELECT id FROM "+entities[name].table+" WHERE "+where), args...)
		if err != nil {
			return kept, err
		}
		due[name] = make(map[string]bool, len(ids))
		for _, id := range ids {
			due[name][id] = true
		}
	}
	if len(due["note"]) == 0 && len(due["subnotebook"]) == 0 {
		return kept, nil
	}
	// The notes that go, each with its subnotebook if that goes too, and their pictures.
	going, pictures := map[string]string{}, map[string]string{}
	rows, err := tx.QueryContext(ctx, rebind(dialect, `SELECT n.id, COALESCE(n.subnotebook_id, ''), COALESCE(a.id, '') FROM notes n
		LEFT JOIN note_attachments a ON a.note_id = n.id AND a.deleted_at IS NULL
		WHERE n.notebook_id = ?`), notebookID)
	if err != nil {
		return kept, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var note, in, picture string
		if err := rows.Scan(&note, &in, &picture); err != nil {
			return kept, err
		}
		if !due["subnotebook"][in] {
			in = ""
			if !due["note"][note] {
				continue
			}
		}
		going[note] = in
		if picture != "" {
			pictures[picture] = note
		}
	}
	if err := rows.Err(); err != nil {
		return kept, err
	}
	if len(pictures) == 0 {
		return kept, nil
	}
	shown, err := s.shownElsewhere(ctx, tx, going, pictures, before)
	if err != nil {
		return kept, err
	}
	keep := map[string][]string{}
	stay := map[string]bool{}
	for _, picture := range shown {
		note := pictures[picture]
		keep[note] = append(keep[note], picture)
		if in := going[note]; in != "" {
			stay[in] = true
		}
	}
	kept.notes, kept.subnotebooks = slices.Sorted(maps.Keys(keep)), slices.Sorted(maps.Keys(stay))
	for _, id := range kept.notes {
		told, err := s.emptyNote(ctx, q, tx, notebookID, id, keep[id], now)
		if err != nil {
			return kept, err
		}
		kept.told = kept.told || told
	}
	for _, id := range kept.subnotebooks {
		told, err := s.emptySubnotebook(ctx, q, tx, notebookID, id, kept.notes, now)
		if err != nil {
			return kept, err
		}
		kept.told = kept.told || told
	}
	return kept, nil
}

// shownElsewhere is which of some pictures the text of a note or a template shows, in
// any notebook, but for the notes that are going.
func (s *Service) shownElsewhere(ctx context.Context, tx *sql.Tx, going, pictures map[string]string, before time.Time) ([]string, error) {
	rows, err := tx.QueryContext(ctx, rebind(s.st.DB().Dialect, `SELECT id, body FROM notes WHERE body LIKE '%/attachments/%'
		UNION ALL SELECT '', body FROM note_templates WHERE body LIKE '%/attachments/%' AND (deleted_at IS NULL OR updated_at >= ?)`), before)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	found := map[string]bool{}
	for rows.Next() {
		var note, body string
		if err := rows.Scan(&note, &body); err != nil {
			return nil, err
		}
		if _, goes := going[note]; goes {
			continue
		}
		for _, m := range pictureAddress.FindAllStringSubmatch(body, -1) {
			if _, ok := pictures[m[1]]; ok {
				found[m[1]] = true
			}
		}
	}
	return slices.Sorted(maps.Keys(found)), rows.Err()
}

// emptyNote takes all that a note says and all that is on it for good, but for some
// pictures. It says whether there was anything of its own for devices to hear of.
func (s *Service) emptyNote(ctx context.Context, q store.Queries, tx *sql.Tx, notebookID, id string, pictures []string, now time.Time) (bool, error) {
	dialect := s.st.DB().Dialect
	for _, table := range noteTables {
		query, args := "DELETE FROM "+table+" WHERE note_id = ?", []any{id}
		if table == entities["note_attachment"].table {
			query += " AND id NOT IN (" + marks(len(pictures)) + ")"
			for _, p := range pictures {
				args = append(args, p)
			}
		}
		if _, err := tx.ExecContext(ctx, rebind(dialect, query), args...); err != nil {
			return false, err
		}
	}
	e := entities["note"]
	r, err := loadRow(ctx, tx, dialect, e, id)
	if err != nil {
		return false, err
	}
	blank := map[string]any{"title": "", "body": "", "aliases": jsonText("[]"), "tags": jsonText("[]"), "template_id": nil, "icon": "", "picture_id": nil, "parent_id": nil, "pinned_at": nil, "archived_at": nil, "locked_by": nil, "locked_at": nil, "sort_key": ""}
	maps.DeleteFunc(blank, func(name string, nothing any) bool { return r.values[name] == nothing })
	if r.values["deleted_at"] == nil {
		// It was live in a subnotebook that is deleted, and is not to show again by itself.
		blank["deleted_at"] = now
	}
	return s.leaveEmpty(ctx, q, tx, notebookID, e, r, blank, now)
}

// emptySubnotebook takes all that is in a subnotebook for good, and its name, but for
// some notes.
func (s *Service) emptySubnotebook(ctx context.Context, q store.Queries, tx *sql.Tx, notebookID, id string, notes []string, now time.Time) (bool, error) {
	dialect := s.st.DB().Dialect
	args := []any{id}
	for _, n := range notes {
		args = append(args, n)
	}
	if _, err := tx.ExecContext(ctx, rebind(dialect, "DELETE FROM notes WHERE subnotebook_id = ? AND id NOT IN ("+marks(len(notes))+")"), args...); err != nil {
		return false, err
	}
	for _, table := range []string{"files", "folders", "dictionary_words"} {
		if _, err := tx.ExecContext(ctx, rebind(dialect, "DELETE FROM "+table+" WHERE subnotebook_id = ?"), id); err != nil {
			return false, err
		}
	}
	e := entities["subnotebook"]
	r, err := loadRow(ctx, tx, dialect, e, id)
	if err != nil {
		return false, err
	}
	blank := map[string]any{"name": "", "description": "", "icon": "", "sort_key": ""}
	maps.DeleteFunc(blank, func(name string, nothing any) bool { return r.values[name] == nothing })
	return s.leaveEmpty(ctx, q, tx, notebookID, e, r, blank, now)
}

// leaveEmpty sets the fields that empty a row and tells the devices that see it. Its
// time stays, so that it is no newer in the trash than it was.
func (s *Service) leaveEmpty(ctx context.Context, q store.Queries, tx *sql.Tx, notebookID string, e *entity, r *row, blank map[string]any, now time.Time) (bool, error) {
	if len(blank) == 0 {
		return false, nil
	}
	in, err := scopeOf(ctx, tx, s.st.DB().Dialect, e, r)
	if err != nil {
		return false, err
	}
	// Nobody did it, so the log names nobody.
	return true, s.followKeepingTime(ctx, q, tx, "", notebookID, e, r.id, serverHLC(now), blank, in, now)
}

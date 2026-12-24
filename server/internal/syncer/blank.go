package syncer

// Notes with nothing in them. A quick note that is emptied again leaves nothing
// behind: the device deletes it with an op that says IfBlank, and the server, which
// may have had words, a picture or a note under it from somewhere else since, has
// the last word on whether there is anything in it.

import (
	"context"
	"database/sql"
	"slices"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// blankNodes are the parts of a text that say nothing by themselves: a paragraph,
// or a list with nothing in it. Any other, such as an image, a line or a table, is
// something. web/src/lib/sync/blankNotes.ts has the same.
var blankNodes = []string{"doc", "paragraph", "heading", "bulletList", "orderedList", "taskList", "listItem", "taskItem", "blockquote", "noteStyle", "hardBreak"}

// saysNothing is whether a document has no word and no other thing in it.
func saysNothing(n *ydoc.Node) bool {
	if n.IsText() {
		return strings.TrimSpace(n.Text) == ""
	}
	return slices.Contains(blankNodes, n.Type) && !slices.ContainsFunc(n.Content, func(c *ydoc.Node) bool { return !saysNothing(c) })
}

// maxBlankBody is longer than the Markdown of any document that says nothing, unless
// someone made one for the purpose.
const maxBlankBody = 2000

// isBlank is whether a note has nothing in it at all: no title, other name, picture,
// words or lock, nothing on it, and no note under it, in the trash or not. Tags say what
// a note is about, and with nothing in it they are about nothing. On a daily note they
// are something, and what its template gave it is not (daily.go).
func isBlank(ctx context.Context, q querier, dialect db.Dialect, r *row) (bool, error) {
	title, _ := r.values["title"].(string)
	body, _ := r.values["body"].(string)
	names, _ := r.values["aliases"].(jsonText)
	daily := r.values["day"] != nil
	if strings.TrimSpace(title) != "" || (names != "" && names != "[]") || r.values["picture_id"] != nil || r.values["locked_by"] != nil || len(body) > maxBlankBody && !daily {
		return false, nil
	}
	on := []string{"SELECT 1 FROM notes WHERE parent_id = ?"}
	args := []any{r.id}
	for _, e := range onNote {
		if e.name == updateRows {
			continue
		}
		own := ""
		if e.name == "note_field" && daily {
			own = " AND (field_id IS NULL OR value <> '')"
		}
		on = append(on, "SELECT 1 FROM "+e.table+" WHERE note_id = ? AND deleted_at IS NULL"+own)
		args = append(args, r.id)
	}
	found, err := anyRow(ctx, q, dialect, strings.Join(on, " UNION ALL "), args...)
	if err != nil || found {
		return false, err
	}
	rows, err := loadDoc(ctx, q, dialect, r.id)
	if err != nil {
		return false, err
	}
	if len(rows) == 0 && strings.TrimSpace(body) != "" {
		return false, nil
	}
	if daily {
		return untouchedDay(ctx, q, dialect, r, rows)
	}
	if len(rows) == 0 {
		return true, nil
	}
	doc, err := ydoc.Read(updatesOf(rows)...)
	if err != nil {
		return false, err
	}
	return saysNothing(doc), nil
}

// anyRow is whether a query finds anything.
func anyRow(ctx context.Context, q querier, dialect db.Dialect, query string, args ...any) (bool, error) {
	rows, err := q.QueryContext(ctx, rebind(dialect, query+" LIMIT 1"), args...)
	if err != nil {
		return false, err
	}
	defer func() { _ = rows.Close() }()
	found := rows.Next()
	return found, rows.Err()
}

// keepUnlessBlank leaves a note out of the trash when an op that says IfBlank would
// put it there and there is something in it: the server's word is newer than the
// op's, and the device that sent it is put right. One that is blank goes with its
// history, so that nothing of it is left to list, unless the op says KeepHistory. A
// note's field stays too, once it is filled in.
func keepUnlessBlank(ctx context.Context, q querier, dialect db.Dialect, e *entity, r *row, previous map[string]any, op Op, accepted, news *[]string) error {
	if op.IfBlank && e.name == "note_field" && r.exists && slices.Contains(*accepted, "deleted_at") && r.values["value"] != "" {
		correct(r, previous, op, "deleted_at", previous["deleted_at"], accepted, news)
		return nil
	}
	if !op.IfBlank || e.name != "note" || !r.exists || !slices.Contains(*accepted, "deleted_at") || r.values["deleted_at"] == nil || previous["deleted_at"] != nil {
		return nil
	}
	blank, err := isBlank(ctx, q, dialect, r)
	if err != nil {
		return err
	}
	if !blank {
		correct(r, previous, op, "deleted_at", nil, accepted, news)
		return nil
	}
	if op.KeepHistory {
		return nil
	}
	return forgetVersions(ctx, q, dialect, r.id)
}

// forgetVersions removes the history of a note that has nothing in it.
func forgetVersions(ctx context.Context, q querier, dialect db.Dialect, id string) error {
	_, err := q.ExecContext(ctx, rebind(dialect, "DELETE FROM note_versions WHERE note_id = ?"), id)
	return err
}

// leftNothing is whether a deleted note has nothing in it to bring back, now or in
// its history: the trash leaves it out. That it has or had a tag brings nothing back.
func leftNothing(ctx context.Context, q querier, dialect db.Dialect, r *row) (bool, error) {
	wrote, err := anyRow(ctx, q, dialect, "SELECT 1 FROM note_versions WHERE note_id = ? AND event <> '"+eventTagged+"'", r.id)
	if err != nil || wrote {
		return false, err
	}
	return isBlank(ctx, q, dialect, r)
}

// wereNothing are the notes a row is, hangs off or is under that are in the trash with
// nothing in them to bring back. It is asked before the row is saved.
func wereNothing(ctx context.Context, q querier, dialect db.Dialect, e *entity, r *row) ([]string, error) {
	var out []string
	ids := []string{}
	if id := noteOf(e, r); id.Valid {
		ids = append(ids, id.String)
	}
	if over, _ := r.values["parent_id"].(string); e.name == "note" && over != "" && r.values["deleted_at"] == nil {
		ids = append(ids, over)
	}
	for _, id := range ids {
		gone, err := anyRow(ctx, q, dialect, "SELECT 1 FROM notes WHERE id = ? AND deleted_at IS NOT NULL", id)
		if err != nil {
			return nil, err
		}
		if !gone {
			continue
		}
		note, err := loadRow(ctx, q, dialect, entities["note"], id)
		if err != nil {
			return nil, err
		}
		nothing, err := leftNothing(ctx, q, dialect, note)
		if err != nil {
			return nil, err
		}
		if nothing {
			out = append(out, id)
		}
	}
	return out, nil
}

// wake brings back a note that went with nothing in it once there is something in it:
// words written, or a note put under it, on another device before it heard that the note
// had gone. While there
// still is nothing, it has no history either.
func (s *Service) wake(ctx context.Context, q store.Queries, tx *sql.Tx, actor, notebookID, id, hlc string, in scope, now time.Time) error {
	d := s.st.DB()
	note, err := loadRow(ctx, tx, d.Dialect, entities["note"], id)
	if err != nil || note.values["deleted_at"] == nil {
		return err
	}
	blank, err := isBlank(ctx, tx, d.Dialect, note)
	if err != nil {
		return err
	}
	if blank {
		return forgetVersions(ctx, tx, d.Dialect, id)
	}
	return s.follow(ctx, q, tx, actor, notebookID, entities["note"], id, hlc, map[string]any{"deleted_at": nil}, in, now)
}

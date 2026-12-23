package syncer

import (
	"strings"
	"time"
)

// heldInTrash is the SQL condition on a deleted row of e that something
// under it still needs it, with its arguments given the same time before
// which what was deleted is due to go. It is how the trash promises never to
// take writing with it that nobody threw away, or not yet for their full
// time: the database deletes what is under a note with it, so one that holds a
// note that is live, or was put in the trash later, stays until that is no
// longer so. So does a folder that holds such a file. What is in a deleted
// subnotebook goes with it, as whoever deleted it meant, but not while anyone still
// writes there: the time runs from the last write to anything in it.
// "" is for a kind of row nothing holds back.
func heldInTrash(e *entity, before time.Time) (string, []any) {
	switch e.name {
	case "note", "folder":
		// The rows that keep what is above them, then all that is above.
		keeps := "SELECT parent_id FROM " + e.table + " WHERE parent_id IS NOT NULL AND (deleted_at IS NULL OR updated_at >= ?)"
		if e.name == "folder" {
			keeps += " UNION SELECT folder_id FROM files WHERE folder_id IS NOT NULL AND (deleted_at IS NULL OR updated_at >= ?)"
		} else {
			// What a note's fields say is its writing as much as its body,
			// whose changes are the note's own.
			keeps += " UNION SELECT note_id FROM note_fields WHERE updated_at >= ?"
		}
		// Postgres takes one recursive part, after what it starts from.
		return "id IN (WITH RECURSIVE held(id) AS (SELECT * FROM (" + keeps + ") AS keeps" +
			" UNION SELECT t.parent_id FROM " + e.table + " t JOIN held h ON t.id = h.id WHERE t.parent_id IS NOT NULL)" +
			" SELECT id FROM held)", []any{before, before}
	case "subnotebook":
		var held []string
		var args []any
		for _, table := range []string{"notes", "folders", "files"} {
			held = append(held, "EXISTS (SELECT 1 FROM "+table+" t WHERE t.subnotebook_id = subnotebooks.id AND t.updated_at >= ?)")
			args = append(args, before)
		}
		// What people wrote on its notes, though not what the server keeps
		// beside a note's text.
		for _, e := range onNote {
			if e.name == updateRows {
				continue
			}
			held = append(held, "EXISTS (SELECT 1 FROM "+e.table+" t JOIN notes p ON p.id = t.note_id WHERE p.subnotebook_id = subnotebooks.id AND t.updated_at >= ?)")
			args = append(args, before)
		}
		return "(" + strings.Join(held, " OR ") + ")", args
	}
	return "", nil
}

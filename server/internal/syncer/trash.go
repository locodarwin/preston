package syncer

import (
	"slices"
	"strings"
	"time"
)

// heldInTrash is the SQL condition on a deleted row of e that something
// under it still needs it, with its arguments given the same time before
// which what was deleted is due to go. It is how the trash promises never to
// take writing with it that nobody threw away, or not yet for their full
// time: the database deletes what is under a section or a page with it, so
// one that holds a row that is live, or was put in the trash later, stays
// until that is no longer so. So does a folder that holds such a file. What
// is in a deleted project, series or space goes with it, as whoever deleted
// it meant, but not while anyone still writes there (the time runs from the
// last write to anything in it), and not pages that others use (spaceHeld).
// A picture that a draft shows stays as long as the draft does.
// "" is for a kind of row nothing holds back.
func heldInTrash(e *entity, before time.Time) (string, []any) {
	switch e.name {
	case "section", "page", "folder":
		// The rows that keep what is above them, then all that is above.
		keeps := "SELECT parent_id FROM " + e.table + " WHERE parent_id IS NOT NULL AND (deleted_at IS NULL OR updated_at >= ?)"
		args := []any{before}
		switch e.name {
		case "folder":
			keeps += " UNION SELECT folder_id FROM files WHERE folder_id IS NOT NULL AND (deleted_at IS NULL OR updated_at >= ?)"
			args = append(args, before)
		case "page":
			// What a page's fields say is its writing as much as its body,
			// whose changes are the page's own.
			keeps += " UNION SELECT page_id FROM page_fields WHERE updated_at >= ?"
			args = append(args, before)
		}
		// Postgres takes one recursive part, after what it starts from.
		return "id IN (WITH RECURSIVE held(id) AS (SELECT * FROM (" + keeps + ") AS keeps" +
			" UNION SELECT t.parent_id FROM " + e.table + " t JOIN held h ON t.id = h.id WHERE t.parent_id IS NOT NULL)" +
			" SELECT id FROM held)", args
	case "project":
		in, args := spaceHeld(before)
		held := []string{"EXISTS (SELECT 1 FROM spaces s WHERE s.project_id = projects.id AND " + in + ")"}
		for _, table := range []string{"sections", "folders", "files", "drafts"} {
			held = append(held, "EXISTS (SELECT 1 FROM "+table+" t WHERE t.project_id = projects.id AND t.updated_at >= ?)")
			args = append(args, before)
		}
		return "(" + strings.Join(held, " OR ") + ")", args
	case "file":
		// A picture that a draft shows, whatever became of the scene.
		return "id IN (SELECT v.file_id FROM file_versions v WHERE v.id IN (" + picturesInDrafts + "))", nil
	case "file_version":
		return "id IN (" + picturesInDrafts + ")", nil
	case "series":
		in, args := spaceHeld(before)
		return "EXISTS (SELECT 1 FROM spaces s WHERE s.series_id = series.id AND " + in + ")", args
	case "space":
		in, args := spaceHeld(before)
		return "id IN (SELECT s.id FROM spaces s WHERE " + in + ")", args
	}
	return "", nil
}

// picturesInDrafts are the file versions that drafts show, those in the trash
// too: each a picture of the draft's own project, whatever a text names.
const picturesInDrafts = `SELECT p.version_id FROM draft_pictures p JOIN draft_sections x ON x.project_id = p.project_id AND x.text_hash = p.hash
	JOIN file_versions pv ON pv.id = p.version_id JOIN files pf ON pf.id = pv.file_id AND pf.project_id = p.project_id WHERE p.shown = TRUE`

// spaceHeld is the condition on a space s that its pages are not to go yet:
// one was written in since the time given, or it has pages and is of use to
// something other than what was deleted. A series is a shelf, and years of
// notes for its books must not go with it: a series' pages stay while a book
// of it does, and any space's while another project or series is linked to
// it. A link, what it is from and a book of the series each count for as long
// as they are live or due later themselves, so that ending the use leaves the
// usual time to think again, and two that are linked to each other still go.
func spaceHeld(before time.Time) (string, []any) {
	const (
		later  = "(%.deleted_at IS NULL OR %.updated_at >= ?)"
		listed = "EXISTS (SELECT 1 FROM pages p WHERE p.space_id = s.id AND "
	)
	still := func(alias string) string { return strings.ReplaceAll(later, "%", alias) }
	bookOf := func(series string) string {
		return "EXISTS (SELECT 1 FROM projects b WHERE b.series_id = " + series + " AND " + still("b") + ")"
	}
	held := "(" + listed + "p.updated_at >= ?)" +
		" OR EXISTS (SELECT 1 FROM page_fields f JOIN pages p ON p.id = f.page_id WHERE p.space_id = s.id AND f.updated_at >= ?)" +
		" OR " + listed + "p.deleted_at IS NULL) AND (" + bookOf("s.series_id") +
		" OR EXISTS (SELECT 1 FROM space_links l WHERE l.space_id = s.id AND " + still("l") + " AND (" +
		"EXISTS (SELECT 1 FROM projects o WHERE o.id = l.project_id AND " + still("o") + ")" +
		" OR EXISTS (SELECT 1 FROM series o WHERE o.id = l.series_id AND " + still("o") + ")" +
		" OR " + bookOf("l.series_id") + "))))"
	return held, slices.Repeat([]any{before}, strings.Count(held, "?"))
}

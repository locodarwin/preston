package syncer

// Pages, and where each is. A page is in a project or in one person's Unfiled,
// and under another page there or at the top. project_id, unfiled_by and
// parent_id say which, and settlePage alone decides what the three come to: the
// parent wins, so a page is never in one place under a page of another,
// whichever of two devices' moves came last. A page that moves takes all that
// is under it along, the trash included (moved.go). No page is inside its own
// subpages.

import (
	"context"
	"database/sql"
	"errors"
	"regexp"
	"slices"
	"strings"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/pagetemplates"
)

// maxPageDepth bounds how deep subpages go, and how far a check walks up.
const maxPageDepth = 64

// maxPageFields bounds a page's fields, and maxPageTemplates a library's
// templates.
const (
	maxPageFields    = 200
	maxPageTemplates = 200
)

// checkPage holds a page to its tree's shape, and its picture to a file of
// its own.
func (s *Service) checkPage(ctx context.Context, tx *sql.Tx, r *row, accepted []string) error {
	d := s.st.DB()
	if picture, _ := r.values["picture_id"].(string); picture != "" && slices.Contains(accepted, "picture_id") {
		ok, err := isPagesOwn(ctx, tx, d.Dialect, r.id, picture)
		if err != nil {
			return err
		}
		if !ok {
			return refuse(apperr.Invalid, "picture_id", "A page's picture must be one of its own files.")
		}
	}
	at, _ := r.values["parent_id"].(string)
	if r.exists && !slices.Contains(accepted, "parent_id") {
		return nil
	}
	for depth := 0; at != ""; depth++ {
		if at == r.id {
			return refuse(apperr.Invalid, "parent_id", "A page cannot go inside its own subpages.")
		}
		if depth == maxPageDepth {
			return refuse(apperr.Invalid, "parent_id", "Pages go at most %d deep.", maxPageDepth)
		}
		var above sql.NullString
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT parent_id FROM pages WHERE id = ?"), at).Scan(&above); err != nil {
			return err
		}
		at = above.String
		if at == "" && r.exists {
			below, err := pageHeight(ctx, tx, d.Dialect, r.id)
			if err != nil {
				return err
			}
			if depth+1+below > maxPageDepth {
				return refuse(apperr.Invalid, "parent_id", "Pages go at most %d deep, and this one has others under it.", maxPageDepth)
			}
		}
	}
	return nil
}

// pageHeight is how many levels of pages are under one, the trash included.
func pageHeight(ctx context.Context, q querier, dialect db.Dialect, id string) (int, error) {
	var height sql.NullInt64
	// The bound ends the walk whatever the rows hold.
	err := q.QueryRowContext(ctx, rebind(dialect, `WITH RECURSIVE under(id, level) AS (
			SELECT id, 1 FROM pages WHERE parent_id = ?
			UNION
			SELECT p.id, u.level + 1 FROM pages p JOIN under u ON p.parent_id = u.id WHERE u.level <= ?
		)
		SELECT MAX(level) FROM under`), id, maxPageDepth).Scan(&height)
	return int(height.Int64), err
}

// placed are the fields that say where a page is.
var placed = []string{"project_id", "unfiled_by", "parent_id"}

// settlePage puts a page made or moved in the place it belongs in. When that is
// not what the op says, the server's word on it is newer than the op's, and the
// device that sent it is put right. A move that can't be made is refused with
// one of placeFields, for staysPut to leave out.
func (s *Service) settlePage(ctx context.Context, tx *sql.Tx, v *viewer, r *row, previous map[string]any, op Op, libraryID string, accepted, news *[]string) error {
	if !r.exists {
		return s.settleNewPage(ctx, tx, v, r, previous, op, libraryID, accepted, news)
	}
	if !slices.ContainsFunc(*accepted, func(name string) bool { return slices.Contains(placed, name) }) {
		return nil
	}
	e := entities["page"]
	project, _ := r.values["project_id"].(string)
	var unfiled string
	switch parent, _ := r.values["parent_id"].(string); {
	case parent == r.id:
		return refuse(apperr.Invalid, "parent_id", "A page cannot go inside its own subpages.")
	case parent != "":
		above, err := s.visibleRow(ctx, tx, v, e, parent, libraryID)
		if err != nil {
			return err
		}
		if above == nil {
			return missingRef(e, e.field("parent_id"))
		}
		if parent != previous["parent_id"] && above.values["deleted_at"] != nil && r.values["deleted_at"] == nil {
			return refuse(apperr.Invalid, "parent_id", "That page is in the trash. Bring it back before moving pages under it.")
		}
		if err := besideParent(op, r, above); err != nil {
			return err
		}
		if parent != previous["parent_id"] {
			var rej *rejection
			if err := v.mayWriteIn(e, ownScope(e, above), authz.All, nil); errors.As(err, &rej) {
				rej.field = "parent_id"
				return rej
			}
		}
		project, _ = above.values["project_id"].(string)
		unfiled, _ = above.values["unfiled_by"].(string)
	case project != "":
		if project == previous["project_id"] {
			break
		}
		if err := s.mayFileIn(ctx, tx, v, project, libraryID); err != nil {
			return err
		}
	default:
		if unfiled, _ = previous["unfiled_by"].(string); unfiled == "" {
			unfiled = v.userID
		}
	}
	setPlace(r, previous, op, project, unfiled, accepted, news)
	return nil
}

// settleNewPage finds a new page its place. What a device made is never refused
// for what became of the place it was made for: with the page above it gone it
// goes under the next one up, or to the top of its project, and with the
// project gone, hidden or no longer theirs to write in, to their own Unfiled.
// Which of the three it was is not said.
func (s *Service) settleNewPage(ctx context.Context, tx *sql.Tx, v *viewer, r *row, previous map[string]any, op Op, libraryID string, accepted, news *[]string) error {
	e := entities["page"]
	project, _ := r.values["project_id"].(string)
	parent, _ := r.values["parent_id"].(string)
	unfiled := ""
	if op.synced() && parent != "" {
		to := ""
		if parent != r.id {
			var err error
			if to, err = s.roomAbove(ctx, tx, v, e, r, parent, libraryID); err != nil {
				return err
			}
		}
		parent = to
	}
	if parent != "" && parent != r.id {
		above, err := s.visibleRow(ctx, tx, v, e, parent, libraryID)
		if err != nil {
			return err
		}
		if above == nil {
			return missingRef(e, e.field("parent_id"))
		}
		if err := besideParent(op, r, above); err != nil {
			return err
		}
		project, _ = above.values["project_id"].(string)
		unfiled, _ = above.values["unfiled_by"].(string)
	}
	if op.synced() && project != "" {
		in, err := s.visibleRow(ctx, tx, v, entities["project"], project, libraryID)
		if err != nil {
			return err
		}
		if in == nil || v.level(project) < authz.All {
			project, parent, unfiled = "", "", ""
		}
	}
	if project == "" && unfiled == "" {
		unfiled = v.userID
	}
	if r.values["parent_id"] != nilIfEmpty(parent) || op.Fields["parent_id"] == nil {
		correct(r, previous, op, "parent_id", nilIfEmpty(parent), accepted, news)
	}
	setPlace(r, previous, op, project, unfiled, accepted, news)
	return nil
}

// setPlace gives a page the project or the Unfiled it is in, whatever the op
// said.
func setPlace(r *row, previous map[string]any, op Op, project, unfiled string, accepted, news *[]string) {
	if project != "" {
		unfiled = ""
	}
	for _, f := range []struct{ name, to string }{{"project_id", project}, {"unfiled_by", unfiled}} {
		if to := nilIfEmpty(f.to); r.values[f.name] != to || !r.exists && op.Fields[f.name] == nil {
			correct(r, previous, op, f.name, to, accepted, news)
		}
	}
}

// besideParent refuses a script that gives a page a project other than its
// parent's: which of the two it meant is not the server's to guess.
func besideParent(op Op, r, above *row) error {
	if _, given := op.Fields["project_id"]; op.rest == nil || !given || slices.Contains(op.rest.filled, "project_id") || r.values["project_id"] == above.values["project_id"] {
		return nil
	}
	return refuse(apperr.Invalid, "project_id", "A page is in the same place as the page it is under. To move it to the top of another place, give parent_id null too.")
}

// mayFileIn refuses to put a page in a project that is gone, hidden or in the
// trash, or where the viewer may not make pages.
func (s *Service) mayFileIn(ctx context.Context, tx *sql.Tx, v *viewer, project, libraryID string) error {
	e := entities["page"]
	to, err := s.visibleRow(ctx, tx, v, entities["project"], project, libraryID)
	switch {
	case err != nil:
		return err
	case to == nil:
		return missingRef(e, e.field("project_id"))
	case to.values["deleted_at"] != nil:
		return refuse(apperr.Invalid, "project_id", "That project is in the trash. Bring it back before moving pages to it.")
	case v.level(project) < authz.All:
		err := roleRefusal("moving pages to it").(*rejection)
		err.field = "project_id"
		return err
	}
	return nil
}

// isPagesOwn is whether an attachment is a page's own.
func isPagesOwn(ctx context.Context, q querier, dialect db.Dialect, pageID, attachmentID string) (bool, error) {
	var one int
	err := q.QueryRowContext(ctx, rebind(dialect, "SELECT 1 FROM page_attachments WHERE id = ? AND page_id = ?"), attachmentID, pageID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// fieldKinds are what a field on a page can hold, as a template's fields
// name them.
var fieldKinds = []string{pagetemplates.ShortText, pagetemplates.LongText, pagetemplates.Number, pagetemplates.Date,
	pagetemplates.Choice, pagetemplates.Link, pagetemplates.Picture}

// numberPattern is a number field's value: digits, with a point for the
// decimals wherever it is read.
var numberPattern = regexp.MustCompile(`^-?[0-9]{1,30}(\.[0-9]{1,30})?$`)

// maxShortText bounds the value of a field that is one line.
const maxShortText = 500

// checkPageField holds a field's value to its kind. A date is as it was typed,
// and a choice may have left its template since: each is only held to one line.
func (s *Service) checkPageField(ctx context.Context, tx *sql.Tx, v *viewer, r *row, accepted []string, libraryID string) error {
	d := s.st.DB()
	pageID, _ := r.values["page_id"].(string)
	if !r.exists {
		if err := hasRoom(ctx, tx, d.Dialect, "page_fields WHERE page_id = ? AND deleted_at IS NULL", pageID, maxPageFields, "A page holds %d fields at most."); err != nil {
			return err
		}
	}
	value, _ := r.values["value"].(string)
	if value == "" || !slices.Contains(accepted, "value") {
		return nil
	}
	bad := func(format string, args ...any) error { return refuse(apperr.Invalid, "value", format, args...) }
	switch r.values["kind"] {
	case pagetemplates.LongText:
	case pagetemplates.Number:
		if !numberPattern.MatchString(value) {
			return bad("value: must be a number, such as 12 or 2.5")
		}
	case pagetemplates.Link, pagetemplates.Picture:
		ok, err := s.fieldNames(ctx, tx, v, r, libraryID)
		switch {
		case err != nil:
			return err
		case ok:
		case r.values["kind"] == pagetemplates.Link:
			return bad("value: must be the ID of a page")
		default:
			return bad("value: must be the ID of one of the page's own files")
		}
	default:
		if strings.ContainsAny(value, "\r\n") {
			return bad("value: must be one line")
		}
		if len([]rune(value)) > maxShortText {
			return bad("value: must be at most %d characters", maxShortText)
		}
	}
	return nil
}

// fieldNames is whether what a link or picture field holds is there: a page
// of the library that the viewer sees, as one they cannot see and one that
// does not exist look the same, or a file of the page's own.
func (s *Service) fieldNames(ctx context.Context, tx *sql.Tx, v *viewer, r *row, libraryID string) (bool, error) {
	d := s.st.DB()
	pageID, _ := r.values["page_id"].(string)
	value, _ := r.values["value"].(string)
	if !idPattern.MatchString(value) {
		return false, nil
	}
	if r.values["kind"] == pagetemplates.Picture {
		return isPagesOwn(ctx, tx, d.Dialect, pageID, value)
	}
	page, err := s.visibleRow(ctx, tx, v, entities["page"], value, libraryID)
	return page != nil, err
}

// checkPageTemplate holds a template's fields to their kinds: the values
// pages have for a field are of the kind it had, so one with another kind is
// another field.
func (s *Service) checkPageTemplate(ctx context.Context, tx *sql.Tx, r *row, previous map[string]any, accepted []string, libraryID string) error {
	if !r.exists || slices.Contains(accepted, "deleted_at") && r.values["deleted_at"] == nil && previous["deleted_at"] != nil {
		if err := hasRoom(ctx, tx, s.st.DB().Dialect, "page_templates WHERE library_id = ? AND deleted_at IS NULL", libraryID, maxPageTemplates, "A library holds %d page templates at most."); err != nil {
			return err
		}
	}
	if !r.exists || !slices.Contains(accepted, "fields") {
		return nil
	}
	was := map[string]string{}
	for _, f := range templateFields(previous["fields"]) {
		was[f.ID] = f.Kind
	}
	for _, f := range templateFields(r.values["fields"]) {
		if kind, ok := was[f.ID]; ok && kind != f.Kind {
			return refuse(apperr.Invalid, "fields", "fields: the kind of %q cannot be changed. Remove it and add a new field, with an id of its own.", f.Name)
		}
	}
	return nil
}

// hasRoom refuses one more row than a list may hold.
func hasRoom(ctx context.Context, tx *sql.Tx, dialect db.Dialect, from, of string, most int, message string) error {
	var n int
	if err := tx.QueryRowContext(ctx, rebind(dialect, "SELECT COUNT(*) FROM "+from), of).Scan(&n); err != nil {
		return err
	}
	if n >= most {
		return refuse(apperr.Invalid, "", message, most)
	}
	return nil
}

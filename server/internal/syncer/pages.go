package syncer

// Pages. Each is in a space (spaces.go), whose project or series says who
// sees it, and may be under another page of the same space; a space's top
// level is a list. No page is inside its own subpages.

import (
	"context"
	"database/sql"
	"errors"
	"regexp"
	"slices"
	"strings"

	"github.com/locodarwin/preston/server/internal/apperr"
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

// checkPageField holds a field's value to its kind. A date is one of the
// story's, which may be in no calendar of ours, and a choice may have left
// its template since: each is only held to one line.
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

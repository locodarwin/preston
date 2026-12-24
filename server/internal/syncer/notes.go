package syncer

// Notes, and where each is. A note is in a subnotebook or in one person's Unfiled,
// and under another note there or at the top. subnotebook_id, unfiled_by and
// parent_id say which, and settleNote alone decides what the three come to: the
// parent wins, so a note is never in one place under a note of another,
// whichever of two devices' moves came last. A note that moves takes all that
// is under it along, the trash included (moved.go). No note is inside its own
// notes under it.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/notetemplates"
	"github.com/locodarwin/preston/server/internal/store"
)

// maxNoteDepth bounds how deep notes under it go, and how far a check walks up.
const maxNoteDepth = 64

// maxNoteFields bounds a note's fields, and maxNoteTemplates a notebook's
// templates.
const (
	maxNoteFields    = 200
	maxNoteTemplates = 200
)

// checkNote holds a note to its tree's shape, and its picture to a file of
// its own.
func (s *Service) checkNote(ctx context.Context, tx *sql.Tx, r *row, accepted []string) error {
	d := s.st.DB()
	if picture, _ := r.values["picture_id"].(string); picture != "" && slices.Contains(accepted, "picture_id") {
		ok, err := isNotesOwn(ctx, tx, d.Dialect, r.id, picture)
		if err != nil {
			return err
		}
		if !ok {
			return refuse(apperr.Invalid, "picture_id", "A note's picture must be one of its own files.")
		}
	}
	at, _ := r.values["parent_id"].(string)
	if r.exists && !slices.Contains(accepted, "parent_id") {
		return nil
	}
	for depth := 0; at != ""; depth++ {
		if at == r.id {
			return refuse(apperr.Invalid, "parent_id", "A note cannot go inside its own notes under it.")
		}
		if depth == maxNoteDepth {
			return refuse(apperr.Invalid, "parent_id", "Notes go at most %d deep.", maxNoteDepth)
		}
		var above sql.NullString
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT parent_id FROM notes WHERE id = ?"), at).Scan(&above); err != nil {
			return err
		}
		at = above.String
		if at == "" && r.exists {
			below, err := noteHeight(ctx, tx, d.Dialect, r.id)
			if err != nil {
				return err
			}
			if depth+1+below > maxNoteDepth {
				return refuse(apperr.Invalid, "parent_id", "Notes go at most %d deep, and this one has others under it.", maxNoteDepth)
			}
		}
	}
	return nil
}

// noteHeight is how many levels of notes are under one, the trash included.
func noteHeight(ctx context.Context, q querier, dialect db.Dialect, id string) (int, error) {
	var height sql.NullInt64
	// The bound ends the walk whatever the rows hold.
	err := q.QueryRowContext(ctx, rebind(dialect, `WITH RECURSIVE under(id, level) AS (
			SELECT id, 1 FROM notes WHERE parent_id = ?
			UNION
			SELECT p.id, u.level + 1 FROM notes p JOIN under u ON p.parent_id = u.id WHERE u.level <= ?
		)
		SELECT MAX(level) FROM under`), id, maxNoteDepth).Scan(&height)
	return int(height.Int64), err
}

// placed are the fields that say where a note is.
var placed = []string{"subnotebook_id", "unfiled_by", "parent_id"}

// settleNote puts a note made or moved in the place it belongs in. When that is
// not what the op says, the server's word on it is newer than the op's, and the
// device that sent it is put right. A move that can't be made is refused with
// one of placeFields, for staysPut to leave out.
func (s *Service) settleNote(ctx context.Context, tx *sql.Tx, v *viewer, r *row, previous map[string]any, op Op, notebookID string, accepted, news *[]string) error {
	if !r.exists {
		return s.settleNewNote(ctx, tx, v, r, previous, op, notebookID, accepted, news)
	}
	if !slices.ContainsFunc(*accepted, func(name string) bool { return slices.Contains(placed, name) }) {
		return nil
	}
	e := entities["note"]
	subnotebook, _ := r.values["subnotebook_id"].(string)
	var unfiled string
	switch parent, _ := r.values["parent_id"].(string); {
	case parent == r.id:
		return refuse(apperr.Invalid, "parent_id", "A note cannot go inside its own notes under it.")
	case parent != "":
		above, err := s.visibleRow(ctx, tx, v, e, parent, notebookID)
		if err != nil {
			return err
		}
		if above == nil {
			return missingRef(e, e.field("parent_id"))
		}
		if parent != previous["parent_id"] && above.values["deleted_at"] != nil && r.values["deleted_at"] == nil {
			return refuse(apperr.Invalid, "parent_id", "That note is in the trash. Bring it back before moving notes under it.")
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
		subnotebook, _ = above.values["subnotebook_id"].(string)
		unfiled, _ = above.values["unfiled_by"].(string)
	case subnotebook != "":
		if subnotebook == previous["subnotebook_id"] {
			break
		}
		if err := s.mayFileIn(ctx, tx, v, subnotebook, notebookID); err != nil {
			return err
		}
	default:
		if unfiled, _ = previous["unfiled_by"].(string); unfiled == "" {
			unfiled = v.userID
		}
	}
	setPlace(r, previous, op, subnotebook, unfiled, accepted, news)
	return nil
}

// settleNewNote finds a new note its place. What a device made is never refused
// for what became of the place it was made for: with the note above it gone it
// goes under the next one up, or to the top of its subnotebook, and with the
// subnotebook gone, hidden or no longer theirs to write in, to their own Unfiled.
// Which of the three it was is not said.
func (s *Service) settleNewNote(ctx context.Context, tx *sql.Tx, v *viewer, r *row, previous map[string]any, op Op, notebookID string, accepted, news *[]string) error {
	e := entities["note"]
	subnotebook, _ := r.values["subnotebook_id"].(string)
	parent, _ := r.values["parent_id"].(string)
	unfiled := ""
	if op.synced() && parent != "" {
		to := ""
		if parent != r.id {
			var err error
			if to, err = s.roomAbove(ctx, tx, v, e, r, parent, notebookID); err != nil {
				return err
			}
		}
		parent = to
	}
	if parent != "" && parent != r.id {
		above, err := s.visibleRow(ctx, tx, v, e, parent, notebookID)
		if err != nil {
			return err
		}
		if above == nil {
			return missingRef(e, e.field("parent_id"))
		}
		if err := besideParent(op, r, above); err != nil {
			return err
		}
		subnotebook, _ = above.values["subnotebook_id"].(string)
		unfiled, _ = above.values["unfiled_by"].(string)
	}
	if op.synced() && subnotebook != "" {
		in, err := s.visibleRow(ctx, tx, v, entities["subnotebook"], subnotebook, notebookID)
		if err != nil {
			return err
		}
		if in == nil || v.level(subnotebook) < authz.All {
			subnotebook, parent, unfiled = "", "", ""
		}
	}
	if subnotebook == "" && unfiled == "" {
		unfiled = v.userID
	}
	if r.values["parent_id"] != nilIfEmpty(parent) || op.Fields["parent_id"] == nil {
		correct(r, previous, op, "parent_id", nilIfEmpty(parent), accepted, news)
	}
	setPlace(r, previous, op, subnotebook, unfiled, accepted, news)
	return nil
}

// setPlace gives a note the subnotebook or the Unfiled it is in, whatever the op
// said.
func setPlace(r *row, previous map[string]any, op Op, subnotebook, unfiled string, accepted, news *[]string) {
	if subnotebook != "" {
		unfiled = ""
	}
	for _, f := range []struct{ name, to string }{{"subnotebook_id", subnotebook}, {"unfiled_by", unfiled}} {
		if to := nilIfEmpty(f.to); r.values[f.name] != to || !r.exists && op.Fields[f.name] == nil {
			correct(r, previous, op, f.name, to, accepted, news)
		}
	}
}

// besideParent refuses a script that gives a note a subnotebook other than its
// parent's: which of the two it meant is not the server's to guess.
func besideParent(op Op, r, above *row) error {
	if _, given := op.Fields["subnotebook_id"]; op.rest == nil || !given || slices.Contains(op.rest.filled, "subnotebook_id") || r.values["subnotebook_id"] == above.values["subnotebook_id"] {
		return nil
	}
	return refuse(apperr.Invalid, "subnotebook_id", "A note is in the same place as the note it is under. To move it to the top of another place, give parent_id null too.")
}

// mayFileIn refuses to put a note in a subnotebook that is gone, hidden or in the
// trash, or where the viewer may not make notes.
func (s *Service) mayFileIn(ctx context.Context, tx *sql.Tx, v *viewer, subnotebook, notebookID string) error {
	e := entities["note"]
	to, err := s.visibleRow(ctx, tx, v, entities["subnotebook"], subnotebook, notebookID)
	switch {
	case err != nil:
		return err
	case to == nil:
		return missingRef(e, e.field("subnotebook_id"))
	case to.values["deleted_at"] != nil:
		return refuse(apperr.Invalid, "subnotebook_id", "That subnotebook is in the trash. Bring it back before moving notes to it.")
	case v.level(subnotebook) < authz.All:
		err := roleRefusal("moving notes to it").(*rejection)
		err.field = "subnotebook_id"
		return err
	}
	return nil
}

// isNotesOwn is whether an attachment is a note's own.
func isNotesOwn(ctx context.Context, q querier, dialect db.Dialect, noteID, attachmentID string) (bool, error) {
	var one int
	err := q.QueryRowContext(ctx, rebind(dialect, "SELECT 1 FROM note_attachments WHERE id = ? AND note_id = ?"), attachmentID, noteID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// fieldKinds are what a field on a note can hold, as a template's fields
// name them.
var fieldKinds = []string{notetemplates.ShortText, notetemplates.LongText, notetemplates.Number, notetemplates.Date,
	notetemplates.Choice, notetemplates.Link, notetemplates.Picture}

// numberPattern is a number field's value: digits, with a point for the
// decimals wherever it is read.
var numberPattern = regexp.MustCompile(`^-?[0-9]{1,30}(\.[0-9]{1,30})?$`)

// maxShortText bounds the value of a field that is one line.
const maxShortText = 500

// checkNoteField holds a field's value to its kind. A date is as it was typed,
// and a choice may have left its template since: each is only held to one line.
func (s *Service) checkNoteField(ctx context.Context, tx *sql.Tx, v *viewer, r *row, accepted []string, notebookID string) error {
	d := s.st.DB()
	noteID, _ := r.values["note_id"].(string)
	if !r.exists {
		if err := hasRoom(ctx, tx, d.Dialect, "note_fields WHERE note_id = ? AND deleted_at IS NULL", noteID, maxNoteFields, "A note holds %d fields at most."); err != nil {
			return err
		}
	}
	value, _ := r.values["value"].(string)
	if value == "" || !slices.Contains(accepted, "value") {
		return nil
	}
	bad := func(format string, args ...any) error { return refuse(apperr.Invalid, "value", format, args...) }
	switch r.values["kind"] {
	case notetemplates.LongText:
	case notetemplates.Number:
		if !numberPattern.MatchString(value) {
			return bad("value: must be a number, such as 12 or 2.5")
		}
	case notetemplates.Link, notetemplates.Picture:
		ok, err := s.fieldNames(ctx, tx, v, r, notebookID)
		switch {
		case err != nil:
			return err
		case ok:
		case r.values["kind"] == notetemplates.Link:
			return bad("value: must be the ID of a note")
		default:
			return bad("value: must be the ID of one of the note's own files")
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

// startsField is whether an op makes a template's field on a note, with nothing in it
// yet. Two devices that gave the note the template while apart both make it, and all
// that such an op says is how the field starts: what was typed in it, or a name it was
// given, stands, whichever comes first and whichever was made last. The app sends these
// under a clock older than any other (startClock). An app from before it did so says
// all of it with one clock, which counts for no more than that here.
func startsField(e *entity, op Op) bool {
	if e.name != "note_field" || !op.synced() || op.Fields["note_id"] == nil {
		return false
	}
	var field, value *string
	_ = json.Unmarshal(op.Fields["field_id"], &field)
	_ = json.Unmarshal(op.Fields["value"], &value)
	return field != nil && (value == nil || *value == "")
}

// wakeField brings back a field that was taken off the note while it was empty, once
// there are words for it: they were typed on a device that had not heard.
func wakeField(e *entity, r *row, previous map[string]any, op Op, accepted, news *[]string) {
	if e.name != "note_field" || !op.synced() || !r.exists || op.Fields["deleted_at"] != nil || r.values["deleted_at"] == nil ||
		previous["value"] != "" || r.values["value"] == "" {
		return
	}
	correct(r, previous, op, "deleted_at", nil, accepted, news)
}

// fieldNames is whether what a link or picture field holds is there: a note
// of the notebook that the viewer sees, as one they cannot see and one that
// does not exist look the same, or a file of the note's own.
func (s *Service) fieldNames(ctx context.Context, tx *sql.Tx, v *viewer, r *row, notebookID string) (bool, error) {
	d := s.st.DB()
	noteID, _ := r.values["note_id"].(string)
	value, _ := r.values["value"].(string)
	if !idPattern.MatchString(value) {
		return false, nil
	}
	if r.values["kind"] == notetemplates.Picture {
		return isNotesOwn(ctx, tx, d.Dialect, noteID, value)
	}
	note, err := s.visibleRow(ctx, tx, v, entities["note"], value, notebookID)
	return note != nil, err
}

// checkNoteTemplate holds a template's fields to their kinds: the values
// notes have for a field are of the kind it had, so one with another kind is
// another field.
func (s *Service) checkNoteTemplate(ctx context.Context, tx *sql.Tx, r *row, previous map[string]any, accepted []string, notebookID string) error {
	if !r.exists || slices.Contains(accepted, "deleted_at") && r.values["deleted_at"] == nil && previous["deleted_at"] != nil {
		if err := hasRoom(ctx, tx, s.st.DB().Dialect, "note_templates WHERE notebook_id = ? AND deleted_at IS NULL", notebookID, maxNoteTemplates, "A notebook holds %d note templates at most."); err != nil {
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

// nowChangedBy puts down who changed a note, with the change itself. It is written, and
// told to devices, only when it was someone else before: most notes are one person's. An
// edit from before the last one's, sent late, is not the last. A text has only just been
// made of what was typed, whatever the clocks say.
func nowChangedBy(userID string, r *row, clock string, derived bool, accepted *[]string) {
	if userID == "" || r.values["changed_by"] == userID {
		return
	}
	if clock <= r.clocks["changed_by"] {
		if !derived {
			return
		}
		clock = clockAfter(clock, r.clocks["changed_by"])
	}
	r.values["changed_by"], r.clocks["changed_by"] = userID, clock
	*accepted = append(*accepted, "changed_by")
}

// fieldChangedBy is nowChangedBy for the note that a field is on.
func (s *Service) fieldChangedBy(ctx context.Context, q store.Queries, tx *sql.Tx, userID, notebookID string, field *row, hlc string, in scope, now time.Time) error {
	id, _ := field.values["note_id"].(string)
	note, err := loadRow(ctx, tx, s.st.DB().Dialect, entities["note"], id)
	if err != nil || !note.exists || userID == "" || note.values["changed_by"] == userID || hlc <= note.clocks["changed_by"] {
		return err
	}
	return s.followKeepingTime(ctx, q, tx, userID, notebookID, entities["note"], id, hlc, map[string]any{"changed_by": userID}, in, now)
}

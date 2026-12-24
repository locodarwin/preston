package syncer

// Daily notes. Each person has one for a day in each notebook, and one subnotebook they
// are in, and two of their devices that are apart make the same rows: the IDs are worked
// out from the notebook, the person and the day. The day names the note until someone
// gives it a title, so that its title stays empty and an untouched day has nothing in it.
// web/src/lib/daily has the same for the app.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strconv"
	"time"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/ids"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// DailyName is what the subnotebook of daily notes is called until its owner renames it.
const DailyName = "Daily notes"

// dailyTries is how many IDs there are for one day, or for the subnotebook. The first is
// taken unless a row that has it can't be written in any more: one that went to another
// notebook, or that was deleted for good and stays only for a picture on it.
const dailyTries = 9

// UsedUpCode tells apart, in a push's results, a daily note, or the subnotebook of them,
// whose ID belongs to a row that can't be written in: the device takes the next ID.
const UsedUpCode = "id_used_up"

// DayNoteID is the ID of someone's daily note in a notebook, by the nth try from 1.
func DayNoteID(notebookID, userID, day string, try int) string {
	return ids.HashID("daily note\n" + notebookID + "\n" + userID + "\n" + day + "\n" + strconv.Itoa(try))
}

// DailySubnotebookID is the ID of the subnotebook their daily notes are in.
func DailySubnotebookID(notebookID, userID string, try int) string {
	return ids.HashID("daily notes\n" + notebookID + "\n" + userID + "\n" + strconv.Itoa(try))
}

// isDaily is whether an ID is that of someone's daily notes in a notebook.
func isDaily(id, notebookID, userID string) bool {
	for try := 1; try <= dailyTries && userID != ""; try++ {
		if id == DailySubnotebookID(notebookID, userID, try) {
			return true
		}
	}
	return false
}

// isDayNote is whether an ID is that of a person's note for a day in a notebook.
func isDayNote(id, notebookID, userID, day string) bool {
	for try := 1; try <= dailyTries && day != ""; try++ {
		if id == DayNoteID(notebookID, userID, day, try) {
			return true
		}
	}
	return false
}

func validDay(s string) error {
	if t, err := time.Parse(time.DateOnly, s); err != nil || t.Year() < 1 {
		return errors.New("is not a day, such as 2026-12-22")
	}
	return nil
}

// makesDaily is whether an op makes a daily note or the subnotebook they are in.
func makesDaily(e *entity, op Op, notebookID, userID string) bool {
	switch e.name {
	case "note":
		return given(op, "day") != ""
	case "subnotebook":
		return op.Fields["name"] != nil && isDaily(op.ID, notebookID, userID)
	}
	return false
}

// given is a text that an op sets, or "".
func given(op Op, name string) string {
	var s *string
	if json.Unmarshal(op.Fields[name], &s) != nil || s == nil {
		return ""
	}
	return *s
}

// usedUp refuses a daily note whose ID is that of a row nobody can write in.
func usedUp() error {
	return &rejection{msg: "The note for this day is in another notebook, or was deleted for good.", kind: apperr.Conflict, field: "id", code: UsedUpCode}
}

// keepDailyPrivate has the subnotebook of someone's daily notes private from the start in
// a notebook with others in it: they are that person's alone.
func (s *Service) keepDailyPrivate(ctx context.Context, tx *sql.Tx, v *viewer, r *row, op Op, notebookID string, accepted, news *[]string) error {
	if r.exists || !isDaily(r.id, notebookID, v.userID) {
		return nil
	}
	var personal bool
	if err := tx.QueryRowContext(ctx, rebind(s.st.DB().Dialect, "SELECT is_personal FROM notebooks WHERE id = ?"), notebookID).Scan(&personal); err != nil || personal {
		return err
	}
	correct(r, map[string]any{}, op, "private", true, accepted, news)
	return nil
}

// untouchedDay is whether a daily note has nothing on it but what its template gave: no
// tags, fields or text of anyone's own.
func untouchedDay(ctx context.Context, q querier, dialect db.Dialect, r *row, rows []docRow) (bool, error) {
	if tags, _ := r.values["tags"].(jsonText); len(tagsOf(tags)) > 0 {
		var given string
		template, _ := r.values["template_id"].(string)
		err := q.QueryRowContext(ctx, rebind(dialect, "SELECT tags FROM note_templates WHERE id = ?"), template).Scan(&given)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return false, err
		}
		its := tagsOf(jsonText(given))
		if slices.ContainsFunc(tagsOf(tags), func(tag string) bool { return !slices.Contains(its, tag) }) {
			return false, nil
		}
	}
	var seeds [][]byte
	for _, d := range rows {
		if ydoc.IsSeed(d.update) {
			seeds = append(seeds, d.update)
		}
	}
	if len(rows) == 0 {
		return true, nil
	}
	doc, err := ydoc.Read(updatesOf(rows)...)
	if err != nil {
		return false, err
	}
	if saysNothing(doc) {
		return true, nil
	}
	if len(seeds) == 0 {
		return false, nil
	}
	from, err := ydoc.Read(seeds...)
	if err != nil {
		return false, err
	}
	return reflect.DeepEqual(saidIn(doc), saidIn(from)), nil
}

// saidIn is a text's blocks but for its empty lines: the editor puts one under a heading, and
// they are nothing that anyone wrote. The app has the same (web/src/lib/sync/blankNotes.ts).
func saidIn(doc *ydoc.Node) []*ydoc.Node {
	var said []*ydoc.Node
	for _, n := range doc.Content {
		if n.Type != "paragraph" || !saysNothing(n) {
			said = append(said, n)
		}
	}
	return said
}

// dayFor works out the ID of a daily note that a script makes, and puts a new one with the
// person's others, for which it makes the subnotebook if there is none.
func (s *Service) dayFor(ctx context.Context, v *viewer, notebookID string, fields map[string]json.RawMessage) (string, error) {
	day := given(Op{Fields: fields}, "day")
	if day == "" {
		return "", nil
	}
	if err := validDay(day); err != nil {
		return "", fieldError("day", "day: %v", err)
	}
	id, there, err := s.freeDaily(ctx, "note", notebookID, func(try int) string { return DayNoteID(notebookID, v.userID, day, try) })
	if err != nil || there != nil {
		return id, err
	}
	for _, f := range []string{"subnotebook_id", "unfiled_by", "parent_id"} {
		if _, given := fields[f]; given {
			return id, nil
		}
	}
	if !authz.Can(v.role, authz.EditContent) {
		return id, nil // a guest's go to their own Unfiled
	}
	in, sub, err := s.freeDaily(ctx, "subnotebook", notebookID, func(try int) string { return DailySubnotebookID(notebookID, v.userID, try) })
	if err != nil {
		return "", err
	}
	if sub != nil && sub.values["deleted_at"] != nil {
		return "", apperr.New(apperr.Conflict, "Your daily notes are in the trash. Restore them first, or say where the note goes.")
	}
	if sub == nil {
		name, _ := json.Marshal(DailyName)
		if _, _, err := s.Write(ctx, v.userID, notebookID, Write{Entity: "subnotebook", ID: in, Fields: map[string]json.RawMessage{"name": name}, Mode: Create}); err != nil && !isConflict(err) {
			return "", err
		}
	}
	fields["subnotebook_id"], _ = json.Marshal(in)
	return id, nil
}

// isConflict is whether a row was not made because it is there: someone else was first.
func isConflict(err error) bool {
	var e *apperr.Error
	return errors.As(err, &e) && e.Kind == apperr.Conflict
}

// freeDaily is the first ID that a daily row can have, and the row that has it already.
func (s *Service) freeDaily(ctx context.Context, name, notebookID string, id func(try int) string) (string, *row, error) {
	d := s.st.DB()
	e := entities[name]
	for try := 1; ; try++ {
		r, err := loadRow(ctx, d, d.Dialect, e, id(try))
		if err != nil {
			return "", nil, err
		}
		if !r.exists {
			return r.id, nil, nil
		}
		if r.notebookID == notebookID && !isEmptied(e, r) || try == dailyTries {
			return r.id, r, nil
		}
	}
}

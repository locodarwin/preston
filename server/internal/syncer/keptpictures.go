package syncer

// Pictures that outlive their note. A picture is a file on one note, and a copy of
// that note's text in another shows it from there. When the note goes for good while
// something that stays shows one of its pictures, all that it said goes, and the
// note itself stays in the database, deleted and empty, for that picture's sake. So
// does the subnotebook it was in, where that goes as well. Where the note is decides
// who sees the picture, so it is who saw it before, wherever it is shown. To everyone
// who asks for the note, or for the subnotebook, it is gone, and all of it goes once
// nothing shows the picture.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"regexp"
	"slices"
	"time"

	"github.com/locodarwin/preston/server/internal/db"
)

// keptFields are the entities that a purge may leave a row of, with the fields that the
// row keeps: what says who sees it, and what it can't be without.
var keptFields = map[string][]string{
	"subnotebook":     {"owner_id", "private"},
	"note":            {"subnotebook_id", "unfiled_by", "created_by"},
	"note_attachment": nil,
}

// emptied is the condition for a note or subnotebook to be one that a purge emptied
// and left, as isEmptied has it.
const emptied = "sort_key = '' AND deleted_at IS NOT NULL"

// isEmptied is whether a purge emptied a note or subnotebook and left it for a picture's
// sake. It has no place in any list, which no client can say of a row.
func isEmptied(e *entity, r *row) bool {
	return (e.name == "note" || e.name == "subnotebook") && r.values["sort_key"] == "" && r.values["deleted_at"] != nil
}

// isLeft is whether a row is one that a purge left for a picture's sake, or the picture.
// To all who write or ask for it, it is gone.
func isLeft(ctx context.Context, q querier, dialect db.Dialect, e *entity, r *row) (bool, error) {
	if e.name != "note_attachment" || !r.exists {
		return isEmptied(e, r), nil
	}
	var one int
	err := q.QueryRowContext(ctx, rebind(dialect, "SELECT 1 FROM notes WHERE id = ? AND "+emptied), r.values["note_id"]).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// notLeft is the condition on the rows of e that leaves out those a purge left, with
// its arguments, or "".
func notLeft(e *entity, notebookID string) (string, []any) {
	switch e.name {
	case "note", "subnotebook":
		return "NOT (" + emptied + ")", nil
	case "note_attachment":
		return "note_id NOT IN (SELECT id FROM notes WHERE notebook_id = ? AND " + emptied + ")", []any{notebookID}
	}
	return "", nil
}

// pictureAddress finds the note files that a text shows. Not by their notebook, which an
// address names too: a subnotebook that went to another notebook takes its files along, and
// its texts still say the one they were in.
var pictureAddress = regexp.MustCompile(`/attachments/([A-Za-z0-9-]{1,64})/file`)

// dueToGo is the condition on the rows of e in a notebook that a purge takes, with
// its arguments.
func dueToGo(e *entity, notebookID string, before time.Time) (string, []any) {
	where, args := "notebook_id = ? AND deleted_at IS NOT NULL AND updated_at < ?", []any{notebookID, before}
	if held, more := heldInTrash(e, before); held != "" {
		where, args = where+" AND NOT "+held, append(args, more...)
	}
	return where, args
}

// leftRow is a row to put back once a purge has taken it.
type leftRow struct {
	e *entity
	record
	// due is whether the purge takes it for itself, not with what it is in.
	due bool
}

// subnotebookPerson is someone's role in a subnotebook.
type subnotebookPerson struct {
	subnotebook, user, role string
	addedBy                 sql.NullString
	at                      time.Time
}

// left is what a purge takes and has to put back, emptied.
type left struct {
	rows   []leftRow
	people []subnotebookPerson
}

// due is how many of its rows the purge took each for itself.
func (l *left) due() (n int64) {
	for _, r := range l.rows {
		if r.due {
			n++
		}
	}
	return n
}

// going is what a purge of a notebook takes: by entity, what is due to go for itself, the
// notes that go, and each of their pictures, with what goes along of what it is in.
type going struct {
	due      map[string]map[string]bool
	notes    map[string]bool
	pictures map[string]map[string]string
}

// picturesGoing is the pictures that are about to go for good with their note.
func picturesGoing(ctx context.Context, q querier, dialect db.Dialect, notebookID string, before time.Time) (*going, error) {
	out := &going{due: map[string]map[string]bool{}, notes: map[string]bool{}, pictures: map[string]map[string]string{}}
	some := false
	for _, name := range []string{"subnotebook", "note"} {
		where, args := dueToGo(entities[name], notebookID, before)
		ids, err := queryIDs(ctx, q, rebind(dialect, "SELECT id FROM "+entities[name].table+" WHERE "+where), args...)
		if err != nil {
			return nil, err
		}
		out.due[name] = setOf(ids)
		some = some || len(ids) > 0
	}
	if !some {
		return out, nil
	}
	return out, eachRow(ctx, q, rebind(dialect, `SELECT n.id, COALESCE(n.subnotebook_id, ''), COALESCE(a.id, '') FROM notes n
		LEFT JOIN note_attachments a ON a.note_id = n.id AND a.deleted_at IS NULL
		WHERE n.notebook_id = ?`), []any{notebookID}, func(scan func(...any) error) error {
		var note, subnotebook, picture string
		if err := scan(&note, &subnotebook, &picture); err != nil {
			return err
		}
		in := map[string]string{"note": note, "note_attachment": picture}
		if out.due["subnotebook"][subnotebook] {
			in["subnotebook"] = subnotebook
		} else if !out.due["note"][note] {
			return nil
		}
		out.notes[note] = true
		if picture != "" {
			out.pictures[picture] = in
		}
		return nil
	})
}

// keepPictures is what is about to go for good but has a picture that is shown by what
// stays, and what that is in, as far as it goes too.
func (s *Service) keepPictures(ctx context.Context, tx *sql.Tx, notebookID string, before time.Time, elsewhere namedElsewhere) (*left, error) {
	dialect := s.st.DB().Dialect
	out := &left{}
	goes, err := picturesGoing(ctx, tx, dialect, notebookID, before)
	if err != nil || len(goes.pictures) == 0 {
		return out, err
	}
	// In any other notebook too, whose people may be in this one.
	named, err := namedPictures(ctx, tx, dialect, notebookID, goes.notes, before)
	if err != nil {
		return nil, err
	}
	if err := elsewhere.read(ctx, tx, dialect, notebookID); err != nil {
		return nil, err
	}
	keep := map[string]map[string]bool{}
	for picture, in := range goes.pictures {
		if !named[picture] && !elsewhere.have(notebookID, picture) {
			continue
		}
		for name, id := range in {
			if keep[name] == nil {
				keep[name] = map[string]bool{}
			}
			keep[name][id] = true
		}
	}
	// In this order each comes after what it is in.
	for _, name := range syncOrder {
		e := entities[name]
		for _, id := range slices.Sorted(maps.Keys(keep[name])) {
			recs, err := queryRecords(ctx, tx, dialect, e, " WHERE id = ?", id)
			if err != nil {
				return nil, err
			}
			for _, r := range recs {
				out.rows = append(out.rows, leftRow{e, r, goes.due[name][id]})
			}
		}
	}
	for _, id := range slices.Sorted(maps.Keys(keep["subnotebook"])) {
		err := eachRow(ctx, tx, rebind(dialect, "SELECT subnotebook_id, user_id, role, added_by, created_at FROM subnotebook_people WHERE subnotebook_id = ? ORDER BY user_id"),
			[]any{id}, func(scan func(...any) error) error {
				var p subnotebookPerson
				err := scan(&p.subnotebook, &p.user, &p.role, &p.addedBy, &p.at)
				out.people = append(out.people, p)
				return err
			})
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// namedPictures is the note files that the texts of a notebook name which a purge of it
// leaves: a note, but those going, or a template. An older version of a text doesn't
// count, and a comment shows only the files of its own note.
func namedPictures(ctx context.Context, q querier, dialect db.Dialect, notebookID string, going map[string]bool, before time.Time) (map[string]bool, error) {
	const names = " LIKE '%/attachments/%'"
	template, templateArgs := dueToGo(entities["note_template"], notebookID, before)
	out := map[string]bool{}
	for _, from := range []struct {
		query string
		args  []any
	}{
		{"SELECT id, body FROM notes WHERE notebook_id = ? AND body" + names, nil},
		{"SELECT '', body FROM note_templates WHERE notebook_id = ? AND body" + names + " AND id NOT IN (SELECT id FROM note_templates WHERE " + template + ")", templateArgs},
	} {
		err := eachRow(ctx, q, rebind(dialect, from.query), append([]any{notebookID}, from.args...), func(scan func(...any) error) error {
			var note, body string
			if err := scan(&note, &body); err != nil || going[note] {
				return err
			}
			for _, m := range pictureAddress.FindAllStringSubmatch(body, -1) {
				out[m[1]] = true
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// namedElsewhere is the note files that the texts of each notebook name, for one run of the
// purge, so that it reads them once and not for every notebook that it purges.
type namedElsewhere map[string]namedIn

// namedIn is the note files that a notebook's texts name, as of a change number of its.
type namedIn struct {
	seq      int64
	pictures map[string]bool
}

// read reads the texts of every notebook but one, where any may have changed since they were
// read: each new text is a change that raises its notebook's number.
func (n namedElsewhere) read(ctx context.Context, q querier, dialect db.Dialect, but string) error {
	seqs := map[string]int64{}
	if err := eachRow(ctx, q, rebind(dialect, "SELECT id, change_seq FROM notebooks WHERE id <> ?"), []any{but}, func(scan func(...any) error) error {
		var id string
		var seq int64
		err := scan(&id, &seq)
		seqs[id] = seq
		return err
	}); err != nil {
		return err
	}
	for id, seq := range seqs {
		if was, ok := n[id]; ok && was.seq == seq {
			continue
		}
		// What is in the trash there goes at a time of its own: nothing is due so early.
		pictures, err := namedPictures(ctx, q, dialect, id, nil, time.Unix(0, 0).UTC())
		if err != nil {
			return err
		}
		n[id] = namedIn{seq, pictures}
	}
	return nil
}

// have is whether a text in a notebook other than this one names a note file.
func (n namedElsewhere) have(notebookID, picture string) bool {
	for id, in := range n {
		if id != notebookID && in.pictures[picture] {
			return true
		}
	}
	return false
}

// putBack puts back what a purge took and has to leave, with nothing that it said. No
// device is told: to those that had it, it stays deleted, as all that a purge takes.
func (s *Service) putBack(ctx context.Context, tx *sql.Tx, l *left, now time.Time) error {
	dialect := s.st.DB().Dialect
	exec := func(query string, args ...any) error {
		_, err := tx.ExecContext(ctx, rebind(dialect, query), args...)
		return err
	}
	for _, r := range l.rows {
		if err := emptyRow(r.e, r.row, now); err != nil {
			return err
		}
		names := make([]string, len(r.e.fields))
		for i, f := range r.e.fields {
			names[i] = f.name
		}
		r.exists = false
		if err := saveRow(ctx, tx, dialect, r.e, r.row, names, now); err != nil {
			return err
		}
		if err := exec("UPDATE "+r.e.table+" SET created_at = ?, updated_at = ? WHERE id = ?", r.created, r.updated, r.id); err != nil {
			return err
		}
		for _, p := range l.people {
			if r.e.name != "subnotebook" || p.subnotebook != r.id {
				continue
			}
			if err := exec("INSERT INTO subnotebook_people (subnotebook_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, ?, ?)", p.subnotebook, p.user, p.role, p.addedBy, p.at); err != nil {
				return err
			}
		}
	}
	return nil
}

// emptyRow takes all that a row says, but for what keptFields has. A picture stays as it is.
func emptyRow(e *entity, r *row, now time.Time) error {
	if e.name == "note_attachment" {
		return nil
	}
	for _, f := range e.fields {
		if slices.Contains(keptFields[e.name], f.name) {
			continue
		}
		var blank any
		switch {
		case f.name == "deleted_at":
			// It may have been live in something deleted, and is not to show again by itself.
			if blank = r.values["deleted_at"]; blank == nil {
				blank = now
			}
		case f.kind == kJSON:
			raw, err := json.Marshal(f.def)
			if err != nil {
				return err
			}
			blank = jsonText(raw)
		case f.required:
			blank = ""
		default:
			blank, _ = defaultOf(&f)
		}
		if r.values[f.name] != blank {
			r.values[f.name] = blank
			r.clocks[f.name] = clockAfter(serverHLC(now), r.clocks[f.name])
		}
	}
	return nil
}

func setOf(ids []string) map[string]bool {
	out := make(map[string]bool, len(ids))
	for _, id := range ids {
		out[id] = true
	}
	return out
}

// eachRow calls fn with each row of a query.
func eachRow(ctx context.Context, q querier, query string, args []any, fn func(scan func(...any) error) error) error {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := fn(rows.Scan); err != nil {
			return err
		}
	}
	return rows.Err()
}

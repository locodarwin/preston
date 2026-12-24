package syncer

// What the language model may be sent (package asking): which notes, and what is kept of what
// they mean. It is asked of the database each time, from who sees what now and who has turned
// it on for where it goes now, and nothing kept says so.

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/find"
	"github.com/locodarwin/preston/server/internal/notename"
	"github.com/locodarwin/preston/server/internal/store"
)

// AskedNote is a note that may be sent to the model.
type AskedNote struct {
	ID, NotebookID, Subnotebook string
	// Name is what the note is called.
	Name, Body string
	Fields     []find.Field
}

// Asking is who asks, of which notes, and where they go.
type Asking struct {
	UserID, NotebookID string
	// Subnotebook is the one they ask of, or empty for all of the notebook.
	Subnotebook string
	// To is where what they ask of is sent. What was turned on for another place is off.
	To string
}

// sendable is the condition, and its arguments, for the notes that may be sent to a place:
// those out of the trash, in a notebook where that is on. What only one person sees, their
// Unfiled and a private subnotebook they own, needs their own word too.
func sendable(at, to string) (string, []any) {
	const on = "EXISTS (SELECT 1 FROM asking_consents c WHERE c.address = ? AND c.id = "
	return at + ".deleted_at IS NULL" +
		" AND EXISTS (SELECT 1 FROM notebooks b WHERE b.id = " + at + ".notebook_id AND b.deleted_at IS NULL)" +
		" AND " + on + at + ".notebook_id)" +
		" AND (" + at + ".unfiled_by IS NULL OR " + on + at + ".unfiled_by))" +
		" AND (" + at + ".subnotebook_id IS NULL OR EXISTS (SELECT 1 FROM subnotebooks p WHERE p.id = " + at + ".subnotebook_id" +
		" AND p.deleted_at IS NULL AND (p.private = FALSE OR " + on + "p.owner_id))))", []any{to, to, to}
}

// asked is the condition for the notes someone asks of: those they see that may be sent. A
// subnotebook they are not shown is answered as one that is not there.
func (s *Service) asked(ctx context.Context, a Asking) (string, []any, error) {
	if a.To == "" {
		return "1 = 0", nil, nil
	}
	v, err := s.viewer(ctx, s.st, a.UserID, a.NotebookID)
	if err != nil {
		return "", nil, err
	}
	where, args := liveNotes(v, a.NotebookID)
	may, more := sendable("notes", a.To)
	where, args = where+" AND "+may, append(args, more...)
	if a.Subnotebook != "" {
		if _, err := s.Get(ctx, a.UserID, a.NotebookID, "subnotebook", a.Subnotebook); err != nil {
			return "", nil, err
		}
		where, args = where+" AND notes.subnotebook_id = ?", append(args, a.Subnotebook)
	}
	return where, args, nil
}

// AskedNotes hands over the notes someone asks of, one by one, without their fields. With
// ids, only those among them.
func (s *Service) AskedNotes(ctx context.Context, a Asking, ids []string, see func(AskedNote)) error {
	where, args, err := s.asked(ctx, a)
	if err != nil {
		return err
	}
	if ids != nil {
		if len(ids) == 0 {
			return nil
		}
		where += " AND notes.id IN (" + marks(len(ids)) + ")"
		for _, id := range ids {
			args = append(args, id)
		}
	}
	d := s.st.DB()
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT id, COALESCE(subnotebook_id, ''), title, COALESCE(day, ''), body FROM notes WHERE "+where), args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		n := AskedNote{NotebookID: a.NotebookID}
		var title, day string
		if err := rows.Scan(&n.ID, &n.Subnotebook, &title, &day, &n.Body); err != nil {
			return err
		}
		n.Name = notename.Of(notename.Titled(title, day), n.Body)
		see(n)
	}
	return rows.Err()
}

// AskedIDs are the IDs of the notes someone asks of. With ids, of those among them.
func (s *Service) AskedIDs(ctx context.Context, a Asking, ids []string) ([]string, error) {
	where, args, err := s.asked(ctx, a)
	if err != nil {
		return nil, err
	}
	if ids != nil {
		if len(ids) == 0 {
			return nil, nil
		}
		where += " AND notes.id IN (" + marks(len(ids)) + ")"
		for _, id := range ids {
			args = append(args, id)
		}
	}
	return s.column(ctx, "SELECT id FROM notes WHERE "+where, args...)
}

func (s *Service) column(ctx context.Context, query string, args ...any) ([]string, error) {
	d := s.st.DB()
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, query), args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// FieldsOn are the live fields of some notes.
func (s *Service) FieldsOn(ctx context.Context, ids []string) (map[string][]find.Field, error) {
	out := map[string][]find.Field{}
	d := s.st.DB()
	for some := range slices.Chunk(ids, atOnce) {
		args := make([]any, len(some))
		for i, id := range some {
			args[i] = id
		}
		rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT note_id, name, kind, value FROM note_fields WHERE deleted_at IS NULL AND value <> '' AND note_id IN ("+marks(len(some))+") ORDER BY note_id, sort_key, id"), args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			var f find.Field
			if err := rows.Scan(&id, &f.Name, &f.Kind, &f.Value); err != nil {
				_ = rows.Close()
				return nil, err
			}
			out[id] = append(out[id], f)
		}
		err = rows.Err()
		_ = rows.Close()
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// atOnce is how many notes are asked of in one query.
const atOnce = 200

// Passage is a piece of a note, by a hash of its words, and what it means.
type Passage struct {
	Note   string
	Place  int
	Hash   string
	Vector []byte
}

// Passages hands over what is kept of the passages of some notes, a few notes at a time. The
// vector is only good until see returns.
func (s *Service) Passages(ctx context.Context, ids []string, model string, see func(Passage)) error {
	d := s.st.DB()
	for some := range slices.Chunk(ids, atOnce) {
		args := []any{model}
		for _, id := range some {
			args = append(args, id)
		}
		rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT p.note_id, p.place, p.hash, p.vector FROM note_passages p JOIN note_readings r ON r.note_id = p.note_id WHERE r.model = ? AND p.note_id IN ("+marks(len(some))+")"), args...)
		if err != nil {
			return err
		}
		for rows.Next() {
			var p Passage
			var raw sql.RawBytes
			if err := rows.Scan(&p.Note, &p.Place, &p.Hash, &raw); err != nil {
				_ = rows.Close()
				return err
			}
			p.Vector = raw
			see(p)
		}
		err = rows.Err()
		_ = rows.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

// Unread is a note that has changed since it was read for what it means, or never was.
type Unread struct {
	AskedNote
	Changed time.Time
}

// UnreadNotes are some of the notes that may be sent to a place and have not been read as
// they are now by a model, and that nobody has changed since rested.
func (s *Service) UnreadNotes(ctx context.Context, to, model string, rested time.Time, limit int) ([]Unread, error) {
	d := s.st.DB()
	// Only what an index holds is read of the notes that need nothing.
	may, args := sendable("notes", to)
	query := `SELECT notes.id, notes.notebook_id, COALESCE(notes.subnotebook_id, ''), notes.title, COALESCE(notes.day, ''), notes.body, notes.updated_at
		FROM (SELECT n.id FROM notes n LEFT JOIN note_readings r ON r.note_id = n.id
			WHERE n.updated_at < ? AND (r.note_id IS NULL OR r.model <> ? OR r.note_changed <> n.updated_at
				OR EXISTS (SELECT 1 FROM note_fields f WHERE f.note_id = n.id AND f.updated_at > r.read_at AND f.updated_at < ?))) due
		JOIN notes ON notes.id = due.id WHERE ` + may + ` LIMIT ?`
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, query), append([]any{rested, model, rested}, append(args, limit)...)...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []Unread
	var ids []string
	for rows.Next() {
		var n Unread
		var title, day string
		if err := rows.Scan(&n.ID, &n.NotebookID, &n.Subnotebook, &title, &day, &n.Body, &n.Changed); err != nil {
			return nil, err
		}
		n.Name = notename.Of(notename.Titled(title, day), n.Body)
		out, ids = append(out, n), append(ids, n.ID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	_ = rows.Close()
	fields, err := s.FieldsOn(ctx, ids)
	for i := range out {
		out[i].Fields = fields[out[i].ID]
	}
	return out, err
}

// StillSendable is whether a note may be sent to a place at this moment.
func (s *Service) StillSendable(ctx context.Context, to, noteID string) (bool, error) {
	may, args := sendable("notes", to)
	ids, err := s.column(ctx, "SELECT id FROM notes WHERE "+may+" AND id = ?", append(args, noteID)...)
	return len(ids) == 1, err
}

// KeepPassages keeps what a note's passages mean in place of what was kept, as the note was
// at a time. Nothing is kept of one that is gone since, or not to be sent any more.
func (s *Service) KeepPassages(ctx context.Context, to, model string, n Unread, readAt time.Time, all []Passage) error {
	dialect := s.st.DB().Dialect
	return s.st.InTxConn(ctx, func(_ store.Queries, tx *sql.Tx) error {
		run := func(query string, args ...any) error {
			_, err := tx.ExecContext(ctx, rebind(dialect, query), args...)
			return err
		}
		if err := run("DELETE FROM note_passages WHERE note_id = ?", n.ID); err != nil {
			return err
		}
		may, args := sendable("notes", to)
		var id string
		err := tx.QueryRowContext(ctx, rebind(dialect, "SELECT id FROM notes WHERE "+may+" AND id = ?"), append(args, n.ID)...).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return run("DELETE FROM note_readings WHERE note_id = ?", n.ID)
		}
		if err != nil {
			return err
		}
		for _, p := range all {
			if err := run("INSERT INTO note_passages (note_id, place, hash, vector) VALUES (?, ?, ?, ?)", n.ID, p.Place, p.Hash, p.Vector); err != nil {
				return err
			}
		}
		return run("INSERT INTO note_readings (note_id, model, note_changed, read_at) VALUES (?, ?, ?, ?) ON CONFLICT (note_id) DO UPDATE SET model = excluded.model, note_changed = excluded.note_changed, read_at = excluded.read_at",
			n.ID, model, n.Changed, readAt)
	})
}

// ForgetUnsendable lets go of what notes mean that may not be sent to a place any more: in
// the trash, in a notebook where it was turned off, or all of them where there is none.
func (s *Service) ForgetUnsendable(ctx context.Context, to string) error {
	may, args := sendable("notes", to)
	d := s.st.DB()
	return s.st.InTxConn(ctx, func(_ store.Queries, tx *sql.Tx) error {
		for _, table := range []string{"note_passages", "note_readings"} {
			if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM "+table+" WHERE note_id NOT IN (SELECT id FROM notes WHERE "+may+")"), args...); err != nil {
				return err
			}
		}
		return nil
	})
}

// CountRead is how many notes have been read for what they mean.
func (s *Service) CountRead(ctx context.Context) (int, error) {
	n := 0
	return n, s.st.DB().QueryRowContext(ctx, "SELECT COUNT(*) FROM note_readings").Scan(&n)
}

// RoleIn is someone's role in a notebook, or that there is no such notebook.
func (s *Service) RoleIn(ctx context.Context, userID, notebookID string) (authz.Role, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return "", err
	}
	return v.role, nil
}

// NoteToSumUp is a note that someone sees, where it may be sent. One they don't see is
// answered as one that is not there.
func (s *Service) NoteToSumUp(ctx context.Context, a Asking, noteID string) (AskedNote, error) {
	if _, err := s.Get(ctx, a.UserID, a.NotebookID, "note", noteID); err != nil {
		return AskedNote{}, err
	}
	var out []AskedNote
	if err := s.AskedNotes(ctx, a, []string{noteID}, func(n AskedNote) { out = append(out, n) }); err != nil {
		return AskedNote{}, err
	}
	if len(out) == 0 {
		return AskedNote{}, apperr.New(apperr.Forbidden, "The language model is not turned on for this note. Settings says where it is.")
	}
	fields, err := s.FieldsOn(ctx, []string{noteID})
	out[0].Fields = fields[noteID]
	return out[0], err
}

package syncer

// Moving notes from one scope to another, and how devices hear of it. A note's
// place decides who sees it, with everything on it. When it goes from one
// scope to another, the log says so twice before it says what changed: with a
// marker under the scope the note left and one under the scope it came to, each
// naming the other. A pull answers a marker with the note as it is now, whole,
// or with word that it is gone, and asks where the note is after reading it, so
// that nobody is sent what they may not see. docs/architecture.md, "Moving
// notes", has the reasons.

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// moveData is the data of a marker: the other scope of the move, "" for none (a
// note that came from another notebook).
type moveData struct {
	Other string `json:"other"`
}

// movedNote is a note that went to another scope, and that scope.
type movedNote struct {
	id string
	to scope
}

// logMarker logs that a note went from or came to a scope, other being the one
// at the far end.
func logMarker(ctx context.Context, q store.Queries, actor, notebookID, noteID string, in, other scope, now time.Time) error {
	seq, err := q.BumpChangeSeq(ctx, notebookID)
	if err != nil {
		return err
	}
	data, err := json.Marshal(moveData{Other: string(other)})
	if err != nil {
		return err
	}
	return q.InsertChange(ctx, sqlitedb.InsertChangeParams{
		NotebookID: notebookID, Seq: seq, Entity: "note", EntityID: noteID, Scope: in.null(),
		NoteID: sql.NullString{String: noteID, Valid: true}, Moved: true, Data: string(data), ActorID: actor, Now: now,
	})
}

// logMove logs a note's move between two scopes, before the change itself.
func logMove(ctx context.Context, q store.Queries, actor, notebookID, noteID string, from, to scope, now time.Time) error {
	if err := logMarker(ctx, q, actor, notebookID, noteID, from, to, now); err != nil {
		return err
	}
	return logMarker(ctx, q, actor, notebookID, noteID, to, from, now)
}

// takeAlong puts every note under one that moved where that one is, those in
// the trash too, as part of the same op. It returns those that went to another
// scope. What was written on none of them changes, so neither does when they
// were last changed, which the trash counts from.
func (s *Service) takeAlong(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, notebookID string, r *row, hlc string, now time.Time) ([]movedNote, error) {
	d := s.st.DB()
	e := entities["note"]
	subnotebook, _ := r.values["subnotebook_id"].(string)
	unfiled, _ := r.values["unfiled_by"].(string)
	ids, err := queryIDs(ctx, tx, rebind(d.Dialect, under+`
		SELECT p.id FROM notes p JOIN under u ON p.id = u.id
		WHERE COALESCE(p.subnotebook_id, '') <> ? OR COALESCE(p.unfiled_by, '') <> ? ORDER BY p.id`), r.id, subnotebook, unfiled)
	if err != nil || len(ids) == 0 {
		return nil, err
	}
	were, err := s.places(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	to := ownScope(e, r)
	var out []movedNote
	for _, id := range ids {
		if from := were[id].in; from != to {
			if err := logMove(ctx, q, v.userID, notebookID, id, from, to, now); err != nil {
				return nil, err
			}
			out = append(out, movedNote{id, to})
		}
		if err := s.followKeepingTime(ctx, q, tx, v.userID, notebookID, e, id, hlc,
			map[string]any{"subnotebook_id": nilIfEmpty(subnotebook), "unfiled_by": nilIfEmpty(unfiled)}, to, now); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// under begins a query with the notes under one, at any depth and those in the
// trash too.
const under = `WITH RECURSIVE under(id) AS (
		SELECT id FROM notes WHERE parent_id = ?
		UNION
		SELECT p.id FROM notes p JOIN under u ON p.parent_id = u.id
	)`

// notePlace is where a note is.
type notePlace struct {
	notebookID string
	in         scope
	// emptied is whether a purge took it and left it for a picture's sake (keptpictures.go).
	emptied bool
}

// places is where each of some notes is now. One that is gone for good is not
// in it.
func (s *Service) places(ctx context.Context, q querier, ids []string) (map[string]notePlace, error) {
	out := make(map[string]notePlace, len(ids))
	for chunk := range slices.Chunk(ids, 500) {
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		if err := s.readPlaces(ctx, q, out, "id IN ("+marks(len(args))+")", args...); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (s *Service) readPlaces(ctx context.Context, q querier, out map[string]notePlace, where string, args ...any) error {
	rows, err := q.QueryContext(ctx, rebind(s.st.DB().Dialect, "SELECT id, notebook_id, COALESCE(subnotebook_id, ''), COALESCE(unfiled_by, ''), "+emptied+" FROM notes WHERE "+where), args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, notebook, subnotebook, unfiled string
		var isLeft bool
		if err := rows.Scan(&id, &notebook, &subnotebook, &unfiled, &isLeft); err != nil {
			return err
		}
		in := scope(subnotebook)
		if subnotebook == "" {
			in = unfiledOf(unfiled)
		}
		out[id] = notePlace{notebook, in, isLeft}
	}
	return rows.Err()
}

// onNote are the entities whose rows hang off a note, in sync order.
var onNote = func() []*entity {
	var out []*entity
	for _, name := range syncOrder {
		if e := entities[name]; e.parentEntity == "note" {
			out = append(out, e)
		}
	}
	return out
}()

// wholeNote is a note as it is now and every row on it, those in the trash too,
// as changes to apply in this order, and about how many bytes they are. It is
// nil when the viewer does not see the note, asked again once all was read.
func (s *Service) wholeNote(ctx context.Context, v *viewer, notebookID, noteID string, seq int64) ([]Change, int, error) {
	d := s.st.DB()
	e := entities["note"]
	r, err := loadRow(ctx, d, d.Dialect, e, noteID)
	if err != nil || !r.exists || r.notebookID != notebookID || !v.sees(ownScope(e, r)) {
		return nil, 0, err
	}
	var out []Change
	size := 0
	add := func(e *entity, r *row) {
		snap := r.snapshot(e)
		out = append(out, Change{Seq: seq, Entity: e.name, ID: r.id, Fields: snap.Fields, Clocks: snap.Clocks})
		size += rowSize(r)
	}
	add(e, r)
	for _, e := range onNote {
		rows, err := queryRows(ctx, d, d.Dialect, e, " WHERE note_id = ? ORDER BY id", noteID)
		if err != nil {
			return nil, 0, err
		}
		for _, r := range rows {
			add(e, r)
		}
	}
	s.at("whole note read")
	now, err := s.places(ctx, d, []string{noteID})
	if err != nil {
		return nil, 0, err
	}
	if at, there := now[noteID]; !there || at.notebookID != notebookID || !v.sees(at.in) {
		return nil, 0, nil
	}
	return out, size, nil
}

// rowSize is about how many bytes a row is as it is sent.
func rowSize(r *row) int {
	n := 200
	for _, val := range r.values {
		switch x := val.(type) {
		case string:
			n += len(x)
		case jsonText:
			n += len(x)
		}
	}
	return n
}

// at is called at the points of a read where a move may come in between, for
// tests to make one there.
func (s *Service) at(step string) {
	if s.pause != nil {
		s.pause(step)
	}
}

// goneChange tells a device to let go of a note, and nothing else about it.
func goneChange(seq int64, noteID string) Change {
	return Change{Seq: seq, Entity: "note", ID: noteID, Fields: map[string]any{}, Clocks: map[string]string{}, Gone: true}
}

// tellMoved takes whoever no longer sees the notes that moved out of their
// rooms, once the move commits.
func (s *Service) tellMoved(ctx context.Context, notebookID string, notes []movedNote) {
	n, ok := s.notify.(roomNotifier)
	if !ok || len(notes) == 0 {
		return
	}
	// The move is made, whatever became of the request that made it.
	people, err := everyViewer(context.WithoutCancel(ctx), s.st, notebookID)
	if err != nil {
		// Their devices are asked again soon, and hear nothing after that.
		s.log.Warn("rooms of moved notes", "notebook", notebookID, "err", err)
	}
	for _, p := range notes {
		sees := map[string]bool{}
		for _, v := range people {
			if v.sees(p.to) {
				sees[v.userID] = true
			}
		}
		n.DocClosed(notebookID, noteDoc+p.id, sees)
	}
}

// NoteMove asks for notes to be moved together (POST note-moves).
type NoteMove struct {
	NoteIDs []string
	// SubnotebookID and ParentID are where to. With neither it is the caller's own
	// Unfiled.
	SubnotebookID, ParentID string
}

// MaxNotesMoved is how many notes one NoteMove may name.
const MaxNotesMoved = 200

// MoveNotes moves notes in one transaction, all or none, and returns those
// whose place changed, each after the note it is under.
func (s *Service) MoveNotes(ctx context.Context, userID, notebookID string, m NoteMove) ([]Record, error) {
	if len(m.NoteIDs) == 0 || len(m.NoteIDs) > MaxNotesMoved {
		return nil, fieldError("note_ids", "Give from 1 to %d notes.", MaxNotesMoved)
	}
	asked := map[string]bool{}
	for _, id := range m.NoteIDs {
		if asked[id] {
			return nil, fieldError("note_ids", "Give each note once.")
		}
		asked[id] = true
	}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	e := entities["note"]
	var moved []string
	err = s.applyTogether(ctx, v, notebookID, func(q store.Queries, tx *sql.Tx, add func(Op) error) error {
		moved = nil
		// Who they are there as it is now; applyIn refuses the rest of it when
		// that changed since the request began.
		v, err := s.viewer(ctx, q, userID, notebookID)
		if err != nil {
			return err
		}
		subnotebook := m.SubnotebookID
		if m.ParentID != "" {
			parent, err := s.visibleRow(ctx, tx, v, e, m.ParentID, notebookID)
			if err != nil {
				return err
			}
			if parent == nil || parent.values["deleted_at"] != nil {
				return noSuch(e)
			}
			if subnotebook, _ = parent.values["subnotebook_id"].(string); m.SubnotebookID != "" && m.SubnotebookID != subnotebook {
				return fieldError("subnotebook_id", "The note to move them under is not in that subnotebook. Leave subnotebook_id out.")
			}
		}
		if subnotebook != "" {
			to, err := s.visibleRow(ctx, tx, v, entities["subnotebook"], subnotebook, notebookID)
			if err != nil {
				return err
			}
			if to == nil || to.values["deleted_at"] != nil {
				return errNoSubnotebook
			}
			if v.level(subnotebook) < authz.All {
				return rejectionError(roleRefusal("moving notes to it"))
			}
		}
		notes := map[string]*row{}
		for _, id := range m.NoteIDs {
			p, err := s.visibleRow(ctx, tx, v, e, id, notebookID)
			if err != nil {
				return err
			}
			if p == nil {
				return noSuch(e)
			}
			if err := v.mayWriteIn(e, ownScope(e, p), authz.All, nil); err != nil {
				return rejectionError(err)
			}
			notes[id] = p
		}
		last, err := lastSortKeyAt(ctx, tx, d.Dialect, v, notebookID, subnotebook, m.ParentID)
		if err != nil {
			return err
		}
		for _, id := range m.NoteIDs {
			within, err := underAny(ctx, tx, d.Dialect, notes[id], asked)
			if err != nil {
				return err
			}
			p := notes[id].values
			if within || p["parent_id"] == nilIfEmpty(m.ParentID) && p["subnotebook_id"] == nilIfEmpty(subnotebook) {
				continue // it goes along with that one, or is there already
			}
			if last, err = keyAfter(last); err != nil {
				return fmt.Errorf("a key after the last note: %w", err)
			}
			raw := map[string]json.RawMessage{}
			for name, val := range map[string]any{"subnotebook_id": nilIfEmpty(subnotebook), "parent_id": nilIfEmpty(m.ParentID), "sort_key": last} {
				raw[name], _ = json.Marshal(val)
			}
			before := ownScope(e, notes[id])
			if err := add(Op{OpID: uuid.NewString(), Entity: "note", ID: id, Fields: raw, rest: &restCond{mode: Update}}); err != nil {
				return err
			}
			moved = append(moved, id)
			if after := scopeFor(subnotebook, userID); after != before {
				below, err := notesUnder(ctx, tx, d.Dialect, id)
				if err != nil {
					return err
				}
				moved = append(moved, below...)
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.records(ctx, userID, notebookID, e, moved)
}

// records are some rows as REST shows them, in the order given, without any
// that someone else has moved out of the viewer's sight or deleted for good
// since.
func (s *Service) records(ctx context.Context, userID, notebookID string, e *entity, ids []string) ([]Record, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	byID := make(map[string]Record, len(ids))
	for chunk := range slices.Chunk(ids, 200) {
		args := []any{notebookID}
		for _, id := range chunk {
			args = append(args, id)
		}
		recs, err := queryRecords(ctx, d, d.Dialect, e, " WHERE notebook_id = ? AND id IN ("+marks(len(chunk))+")", args...)
		if err != nil {
			return nil, err
		}
		seen, err := s.seen(ctx, e, v, recs)
		if err != nil {
			return nil, err
		}
		for _, r := range seen {
			byID[r.ID] = r
		}
	}
	out := make([]Record, 0, len(ids))
	for _, id := range ids {
		if r, ok := byID[id]; ok {
			out = append(out, r)
		}
	}
	return out, nil
}

// scopeFor is the scope of what is in a subnotebook, or with none in someone's
// Unfiled.
func scopeFor(subnotebook, userID string) scope {
	if subnotebook != "" {
		return scope(subnotebook)
	}
	return unfiledOf(userID)
}

// notesUnder are the notes under one, each after the note it is under.
func notesUnder(ctx context.Context, q querier, dialect db.Dialect, id string) ([]string, error) {
	var out []string
	level := []string{id}
	for range maxNoteDepth + 1 {
		var next []string
		for chunk := range slices.Chunk(level, 500) {
			args := make([]any, len(chunk))
			for i, id := range chunk {
				args[i] = id
			}
			ids, err := queryIDs(ctx, q, rebind(dialect, "SELECT id FROM notes WHERE parent_id IN ("+marks(len(args))+") ORDER BY id"), args...)
			if err != nil {
				return nil, err
			}
			next = append(next, ids...)
		}
		if len(next) == 0 {
			break
		}
		out = append(out, next...)
		level = next
	}
	return out, nil
}

// underAny is whether a note is under one of those asked for.
func underAny(ctx context.Context, q querier, dialect db.Dialect, r *row, asked map[string]bool) (bool, error) {
	at, _ := r.values["parent_id"].(string)
	for range maxNoteDepth + 1 {
		if at == "" {
			return false, nil
		}
		if asked[at] {
			return true, nil
		}
		var above sql.NullString
		if err := q.QueryRowContext(ctx, rebind(dialect, "SELECT parent_id FROM notes WHERE id = ?"), at).Scan(&above); err != nil {
			return false, err
		}
		at = above.String
	}
	return false, nil
}

// lastSortKeyAt is the last key the server can follow among the notes the
// viewer sees under parent, or with none at the top of a subnotebook, or with no
// subnotebook of their own Unfiled.
func lastSortKeyAt(ctx context.Context, tx *sql.Tx, dialect db.Dialect, v *viewer, notebookID, subnotebook, parent string) (string, error) {
	e := entities["note"]
	switch {
	case parent != "":
		return lastKey(ctx, tx, dialect, v, e, notebookID, "parent_id = ?", parent)
	case subnotebook != "":
		return lastKey(ctx, tx, dialect, v, e, notebookID, "parent_id IS NULL AND subnotebook_id = ?", subnotebook)
	}
	return lastKey(ctx, tx, dialect, v, e, notebookID, "parent_id IS NULL AND unfiled_by = ?", v.userID)
}

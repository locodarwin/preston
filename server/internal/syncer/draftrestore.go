package syncer

// Restoring a whole book from a draft: every section gets the place, the
// details and the text it has in the draft, and those the draft lacks go to
// the trash. The book as it was goes into a draft of its own first, in the
// same transaction, so nothing that anyone wrote is lost by it, and restoring
// that one takes the restore back. That draft holds the sections in the trash
// that the restore brings back too, marked so, for what they said there is
// written over like the rest: they go back to the trash with it.
//
// Each text is changed by an edit of its live document that replaces only the
// blocks that differ (markdownWritten). Typing that has not reached the server
// yet merges into what is there now, as into any other edit; words that go
// with a block the restore replaced are told of by the device they were typed
// on (web/src/lib/manuscript/lost.ts).

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// RestoreDraft makes a book as it was in a draft, and returns the draft it
// made of the book as it was just before. beforeID is that draft's, or "" for
// the server to choose: a restore sent again with the same one, because its
// answer was lost, restores nothing a second time. Where the book is just as
// the last such draft has it, that one is returned and no other made. spend is
// asked for all that this writes, or nil.
func (s *Service) RestoreDraft(ctx context.Context, userID, libraryID, id, beforeID string, spend Spend) (*Record, error) {
	beforeID, err := draftID(beforeID, libraryID)
	if err != nil {
		return nil, err
	}
	since, err := s.st.GetChangeSeq(ctx, libraryID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, apperr.New(apperr.NotFound, "No such library.")
	}
	if err != nil {
		return nil, err
	}
	var reset []string
	made := "" // the draft of the book as it was
	restore := func() error {
		return s.inLibrary(ctx, libraryID, func(q store.Queries, tx *sql.Tx) error {
			reset, made = nil, ""
			v, draft, err := s.draftFor(ctx, q, tx, userID, libraryID, id)
			if err != nil {
				return err
			}
			projectID, _ := draft.values["project_id"].(string)
			_, p, err := s.deskOf(ctx, q, tx, userID, libraryID, projectID, authz.All)
			if err != nil {
				return err
			}
			if made, err = s.restoredAs(ctx, tx, userID, libraryID, projectID, beforeID); err != nil || made != "" {
				return err
			}
			if draft.values["deleted_at"] != nil {
				return errDraftTrash
			}
			made, reset, err = s.restoreBook(ctx, q, tx, v, libraryID, p, draft, beforeID, &tally{spend: spend}, s.now())
			return err
		})
	}
	// A section whose document is full is merged and the restore made again,
	// as often as it meets another one.
	for merged := map[string]bool{}; ; {
		err = restore()
		var rej *rejection
		if !errors.As(err, &rej) || rej.full == nil || merged[rej.full.key()] || !s.compactFull(ctx, serverViewer(userID), libraryID, *rej.full) {
			break
		}
		merged[rej.full.key()] = true
	}
	if err != nil {
		return nil, rejectionError(err)
	}
	s.tellAccessChanged(libraryID, reset)
	if err := s.changed(ctx, libraryID, since); err != nil {
		return nil, err
	}
	return s.draftRecord(ctx, made)
}

// tally adds up what one restore writes, in bytes.
type tally struct {
	bytes int
	spend Spend
}

func (t *tally) add(bytes int) error {
	t.bytes += bytes
	return t.spend.of(t.bytes)
}

// restoredAs is the draft that a restore asked for with an ID made, or was
// given instead of making one; "" when there was no such restore.
func (s *Service) restoredAs(ctx context.Context, tx *sql.Tx, userID, libraryID, projectID, id string) (string, error) {
	there, err := s.draftSentAs(ctx, tx, userID, libraryID, projectID, id, true)
	if err != nil {
		return "", err
	}
	if there {
		return id, nil
	}
	err = tx.QueryRowContext(ctx, rebind(s.st.DB().Dialect, "SELECT id FROM drafts WHERE project_id = ? AND created_by = ? AND automatic = TRUE AND asked = ?"), projectID, userID, id).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// lastBefore is the last draft that a restore of the book made, if it is this
// person's and holds just what a new one would: these sections, and what the
// title page says. Otherwise it is "".
func lastBefore(ctx context.Context, tx *sql.Tx, dialect db.Dialect, userID string, p *row, sections []DraftSection) (string, error) {
	var id, maker, raw string
	err := tx.QueryRowContext(ctx, rebind(dialect, `SELECT id, created_by, book FROM drafts WHERE project_id = ? AND automatic = TRUE AND deleted_at IS NULL
		ORDER BY made_at DESC, id DESC LIMIT 1`), p.id).Scan(&id, &maker, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	var book DraftBook
	if err != nil || maker != userID || json.Unmarshal([]byte(raw), &book) != nil || book != *titlePage(p) {
		return "", err
	}
	was, err := draftSections(ctx, tx, dialect, id)
	if err != nil {
		return "", err
	}
	for i := range was {
		was[i].Words = 0 // counted only as one is kept
	}
	if !slices.Equal(was, sections) {
		return "", nil
	}
	return id, nil
}

// beforeRestoring is the name of the draft a restore makes.
func beforeRestoring(draft *row) string {
	if draft.values["automatic"] == true {
		return "Before undoing a restore"
	}
	name, _ := draft.values["name"].(string)
	const start, end = "Before restoring “", "”"
	for limit := entities["draft"].field("name").max - utf8.RuneCountInString(start+end); utf8.RuneCountInString(name) > limit; {
		name = trimmed(string([]rune(name)[:limit-1])) + "…"
	}
	return start + name + end
}

// restoreBook is RestoreDraft's work inside its transaction. It returns the
// draft of the book as it was, and whom it reset.
func (s *Service) restoreBook(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, p, draft *row, beforeID string, cost *tally, now time.Time) (made string, reset []string, err error) {
	dialect := s.st.DB().Dialect
	e := entities["section"]
	load := func() (map[string]*row, []*row, error) {
		rows, err := queryRows(ctx, tx, dialect, e, " WHERE project_id = ? ORDER BY id", p.id)
		byID := make(map[string]*row, len(rows))
		for _, r := range rows {
			byID[r.id] = r
		}
		return byID, rows, err
	}
	now = now.Truncate(time.Microsecond)
	there, rows, err := load()
	if err != nil {
		return "", nil, err
	}
	sections, err := draftSections(ctx, tx, dialect, draft.id)
	if err != nil {
		return "", nil, err
	}
	was := aboutToChange(rows, sections)
	if made, err = lastBefore(ctx, tx, dialect, v.userID, p, was); err != nil {
		return "", nil, err
	}
	if made != "" {
		if _, err := tx.ExecContext(ctx, rebind(dialect, "UPDATE drafts SET asked = ? WHERE id = ?"), beforeID, made); err != nil {
			return "", nil, err
		}
		if err := showDrawn(ctx, tx, dialect, made, p.id); err != nil {
			return "", nil, err
		}
	} else {
		made = beforeID
		n := NewDraft{ID: made, ProjectID: p.id, Name: beforeRestoring(draft), Sections: was, Spend: cost.add}
		if err := s.freeze(ctx, q, tx, v, libraryID, p, rows, n, true, now); err != nil {
			return "", nil, err
		}
	}
	kept, err := draftTexts(ctx, tx, dialect, draft.id, nil)
	if err != nil {
		return "", nil, err
	}
	texts := make(map[string]string, len(kept))
	for _, t := range kept {
		texts[t.Hash] = t.Text
	}

	// The tree first: every section of the draft in its place, each after the
	// one it is in. It is right as a whole at the end, whatever it passes
	// through on the way, so it is not held to the rules of a single move.
	ids := map[string]string{"": ""} // of the draft's sections, the ones they are here
	again := false
	for _, x := range sections {
		r := there[x.ID]
		ids[x.ID] = x.ID
		fields := map[string]any{
			"parent_id": nilIfEmpty(ids[x.ParentID]), "kind": x.Kind, "role": x.Role, "title": x.Title, "synopsis": x.Synopsis,
			"numbered": x.Numbered, "included": x.Included, "sort_key": x.SortKey, "deleted_at": nil,
		}
		if x.Trashed {
			// Back to the trash, for a full stay from now. One that is there
			// still keeps its time.
			if fields["deleted_at"] = now; r != nil && r.values["deleted_at"] != nil {
				delete(fields, "deleted_at")
			}
		}
		if r == nil {
			// Gone for good since. It is made again as the same section, so that
			// this draft and later ones still know it for the one it was.
			if r, err = loadRow(ctx, tx, dialect, e, x.ID); err != nil {
				return "", nil, err
			}
			if r.exists { // the ID is another book's now
				r = &row{id: uuid.NewString(), values: map[string]any{}, clocks: map[string]string{}}
				ids[x.ID] = r.id
			}
			r.libraryID = libraryID
			fields["project_id"], fields["body"] = p.id, ""
			there[r.id] = r
			again = true
		}
		title, _ := r.values["title"].(string)
		existed := r.exists
		if err := cost.changed(r, fields); err != nil {
			return "", nil, err
		}
		if err := s.setFields(ctx, q, tx, v.userID, libraryID, e, r, fields, now); err != nil {
			return "", nil, err
		}
		if existed {
			if err := s.renameLinks(ctx, q, tx, v, libraryID, e.name, r.id, ownScope(e, r), title, x.Title, now); err != nil {
				return "", nil, err
			}
		}
	}
	inDraft := map[string]bool{}
	for _, id := range ids {
		inDraft[id] = true
	}
	for _, r := range rows {
		if !inDraft[r.id] && r.values["deleted_at"] == nil {
			// All at one time, so that the trash brings back a chapter with its
			// scenes.
			if err := s.setFields(ctx, q, tx, v.userID, libraryID, e, r, map[string]any{"deleted_at": now}, now); err != nil {
				return "", nil, err
			}
		}
	}

	// Then the texts, as they are after links took their sections' names.
	if there, _, err = load(); err != nil {
		return "", nil, err
	}
	for _, x := range sections {
		r := there[ids[x.ID]]
		if err := s.restoreText(ctx, q, tx, v, libraryID, r, texts[x.Hash], cost, now); err != nil {
			return "", nil, err
		}
	}
	if !again {
		return made, nil, nil
	}
	// A device may hold the text of a section that is made again from when it
	// was in the trash, and would show it twice: everyone loads afresh.
	people, err := everyViewer(ctx, q, libraryID)
	if err != nil {
		return "", nil, err
	}
	for _, one := range people {
		if !one.sees(bookScope(p.id, authz.Text)) {
			continue
		}
		if err := store.ResetMember(ctx, q, libraryID, one.userID); err != nil {
			return "", nil, err
		}
		reset = append(reset, one.userID)
	}
	return made, reset, nil
}

// changed adds what writing a row's fields takes, in the row and in the log.
func (t *tally) changed(r *row, fields map[string]any) error {
	bytes := 0
	for name, val := range fields {
		if !r.exists || !sameValue(r.values[name], val) {
			str, _ := val.(string)
			bytes += 2*len(str) + 100
		}
	}
	return t.add(bytes)
}

// restoreText gives a section the text a draft has for it, as a version of
// its own in its history. The files it shows as pictures stay as they are: a
// text that names one of the project's private files, or one in the trash,
// shows it to nobody by being restored.
func (s *Service) restoreText(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, r *row, md string, cost *tally, now time.Time) error {
	was, _ := r.values["body"].(string)
	// A device writes some things another way than the server does, which is no
	// reason to change the text.
	if was == md || ydoc.Markdown(ydoc.Parse(md)) == was {
		return nil
	}
	// The text goes into the section, its history and the log, and an edit of
	// its document for what changed in it.
	if err := cost.add(4*len(md) + 500); err != nil {
		return err
	}
	raw, err := json.Marshal(md)
	if err != nil {
		return err
	}
	op := Op{OpID: uuid.Must(uuid.NewV7()).String(), Entity: "section", ID: r.id, HLC: stampAfter(now, r.clocks, []string{"body"}),
		Fields: map[string]json.RawMessage{"body": raw}, trusted: true, restored: true}
	res := Result{OpID: op.OpID, Status: "applied"}
	var changed, created bool
	return s.applyIn(ctx, q, tx, serverViewer(v.userID), libraryID, op, now, &res, &changed, &created)
}

// setFields writes a row's fields as part of a change to many, and logs them,
// with its history, and tells the watchers, as applyIn does for an op. Fields
// that hold their value already are left alone.
func (s *Service) setFields(ctx context.Context, q store.Queries, tx *sql.Tx, actor, libraryID string, e *entity, r *row, fields map[string]any, now time.Time) error {
	previous := maps.Clone(r.values)
	var names []string
	for _, name := range slices.Sorted(maps.Keys(fields)) {
		if r.exists && sameValue(r.values[name], fields[name]) {
			continue
		}
		r.values[name] = fields[name]
		r.clocks[name] = clockAfter(serverHLC(now), r.clocks[name])
		names = append(names, name)
	}
	if len(names) == 0 {
		return nil
	}
	if err := saveRow(ctx, tx, s.st.DB().Dialect, e, r, names, now); err != nil {
		return err
	}
	in, err := scopeOf(ctx, tx, s.st.DB().Dialect, e, r)
	if err != nil {
		return err
	}
	if err := logChange(ctx, q, actor, libraryID, e, r, names, in, now); err != nil {
		return err
	}
	if err := s.recordActivity(ctx, q, e, r, names, previous["deleted_at"] != nil, actor, libraryID, now); err != nil {
		return err
	}
	created := !r.exists
	r.exists = true
	if s.watch == nil {
		return nil
	}
	return s.watch.Applied(ctx, q, Applied{
		Entity: e.name, ID: r.id, LibraryID: libraryID, ActorID: actor, Created: created,
		Accepted: names, Values: maps.Clone(r.values), Before: previous, At: now, Clock: now, Via: viaOf(ctx),
		Fields: func() map[string]any { return r.snapshot(e).Fields },
	})
}

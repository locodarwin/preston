package syncer

// What an agent or a rule did in one go, kept for a while so that its person can take it
// back in one step, but for what someone has changed since.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
)

const (
	// RunDays is how long a run can be undone: as long as the trash holds what it deleted.
	RunDays = TrashDays
	// runGap ends a run that has no name: what comes later is another.
	runGap = 10 * time.Minute
	// runLongest ends one that never pauses.
	runLongest = 12 * time.Hour
	// maxNewRuns is how many runs a token begins in an hour. What it does past that is part
	// of its latest, so that calling each piece of work by a new name can't push what it
	// did before out of sight.
	maxNewRuns = 20
	// overwrote marks, among what a run left, that it wrote over something someone else had
	// written in the middle of it.
	overwrote = "~"
)

type values map[string]json.RawMessage

func rawOf(v any) json.RawMessage {
	b, _ := json.Marshal(jsonValue(v)) // what a row holds always can be
	return b
}

func (v values) same(name string, is any) bool {
	return string(v[name]) == string(rawOf(is))
}

// currentRun is the run that what an agent does now belongs to.
func (s *Service) currentRun(ctx context.Context, tx *sql.Tx, a *Agent, now time.Time) (string, error) {
	d := s.st.DB()
	var id string
	err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT id FROM agent_runs WHERE user_id = ? AND actor_id = ? AND COALESCE(token_id, '') = ? AND COALESCE(rule_id, '') = ?"+
		" AND run_key = ? AND undone_at IS NULL AND (run_key <> '' OR (last_at > ? AND started_at > ?)) ORDER BY last_at DESC, id LIMIT 1"),
		a.Owner, a.Actor, a.TokenID, a.RuleID, a.Key, now.Add(-runGap), now.Add(-runLongest)).Scan(&id)
	if err == nil {
		_, err = tx.ExecContext(ctx, rebind(d.Dialect, "UPDATE agent_runs SET last_at = ? WHERE id = ?"), now, id)
		return id, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	if a.TokenID != "" {
		hour, n := now.Add(-time.Hour), 0
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT COUNT(*) FROM agent_runs WHERE token_id = ? AND started_at > ?"), a.TokenID, hour).Scan(&n); err != nil {
			return "", err
		}
		if n >= maxNewRuns {
			// Unless that is undone: what comes after an undo is a run of its own.
			err := tx.QueryRowContext(ctx, rebind(d.Dialect, "UPDATE agent_runs SET last_at = ? WHERE id = (SELECT id FROM agent_runs WHERE token_id = ? AND started_at > ? ORDER BY last_at DESC, id DESC LIMIT 1) AND undone_at IS NULL RETURNING id"),
				now, a.TokenID, hour).Scan(&id)
			if !errors.Is(err, sql.ErrNoRows) {
				return id, err
			}
		}
	}
	id = uuid.Must(uuid.NewV7()).String()
	null := func(s string) sql.NullString { return sql.NullString{String: s, Valid: s != ""} }
	_, err = tx.ExecContext(ctx, rebind(d.Dialect, "INSERT INTO agent_runs (id, user_id, actor_id, token_id, rule_id, name, run_key, started_at, last_at) VALUES ("+marks(9)+")"),
		id, a.Owner, a.Actor, null(a.TokenID), null(a.RuleID), a.Name, a.Key, now, now)
	return id, err
}

// remember notes what an op of an agent's changed, when it is one's: previous are the
// row's values before, and accepted the fields the op set.
func (s *Service) remember(ctx context.Context, tx *sql.Tx, v *viewer, e *entity, r *row, previous map[string]any, accepted []string, now time.Time) error {
	a := agentOf(ctx)
	if a == nil || a.Owner != v.userID || e.internal {
		return nil
	}
	d := s.st.DB()
	is := maps.Clone(r.values)
	if e.name == "note" && slices.Contains(accepted, "body") {
		// As the document has it by now.
		var body string
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT body FROM notes WHERE id = ?"), r.id).Scan(&body); err != nil {
			return err
		}
		is["body"] = body
	}
	var names []string
	for _, f := range e.fields {
		if slices.Contains(accepted, f.name) && !f.serverSet && (!r.exists || !sameValue(previous[f.name], is[f.name])) {
			names = append(names, f.name)
		}
	}
	if len(names) == 0 {
		return nil
	}
	run, err := s.currentRun(ctx, tx, a, now)
	if err != nil {
		return err
	}
	c := runChange{runID: run, notebookID: r.notebookID, entity: e.name, id: r.id, note: noteOf(e, r), made: !r.exists, was: values{}, became: values{}}
	was, became := "", ""
	err = tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT seq, made, was, became FROM agent_changes WHERE run_id = ? AND entity_id = ?"), run, r.id).Scan(&c.seq, &c.made, &was, &became)
	there := err == nil
	if there {
		err = errors.Join(json.Unmarshal([]byte(was), &c.was), json.Unmarshal([]byte(became), &c.became))
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	for _, name := range names {
		if !c.made {
			c.touch(e, name, previous[name])
		} else if _, known := c.became[name]; known && !c.became.same(name, previous[name]) {
			c.became[overwrote] = rawOf(true)
		}
		c.became[name] = rawOf(is[name])
	}
	size, err := c.save(ctx, tx, d.Dialect, there)
	if a.Kept != nil {
		a.Kept.Add(int64(max(0, size-len(was)-len(became))))
	}
	return err
}

// runChange is what a run did to one row.
type runChange struct {
	runID, notebookID, entity, id string
	seq                           int64
	note                          sql.NullString
	made                          bool
	was, became                   values
}

// touch keeps what a field held before the run, which writes it now over previous.
func (c *runChange) touch(e *entity, name string, previous any) {
	_, known := c.became[name]
	if known && c.became.same(name, previous) {
		return
	}
	if known && e.name == "note" && name == "body" {
		// Someone wrote in the text since the run last did: what it would be without the run.
		now, _ := previous.(string)
		without, clash := mergeWords(c.became.text(name), c.was.text(name), now)
		if !clash {
			c.was[name] = rawOf(without)
			return
		}
		c.became[overwrote] = rawOf(true)
	}
	c.was[name] = rawOf(previous)
}

func (v values) text(name string) string {
	var s string
	_ = json.Unmarshal(v[name], &s) // null is no text
	return s
}

// save writes it down and says how long it is.
func (c *runChange) save(ctx context.Context, tx *sql.Tx, dialect db.Dialect, there bool) (int, error) {
	was, err := json.Marshal(c.was)
	if err != nil {
		return 0, err
	}
	became, err := json.Marshal(c.became)
	if err != nil {
		return 0, err
	}
	size := len(was) + len(became)
	if there {
		_, err = tx.ExecContext(ctx, rebind(dialect, "UPDATE agent_changes SET was = ?, became = ? WHERE run_id = ? AND seq = ?"), string(was), string(became), c.runID, c.seq)
		return size, err
	}
	_, err = tx.ExecContext(ctx, rebind(dialect, "INSERT INTO agent_changes (run_id, seq, notebook_id, entity, entity_id, note_id, made, was, became)"+
		" SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ?, ?, ?, ? FROM agent_changes WHERE run_id = ?"),
		c.runID, c.notebookID, c.entity, c.id, c.note, c.made, string(was), string(became), c.runID)
	return size, err
}

// Run is what an agent or a rule did in one go.
type Run struct {
	ID string
	// Actor is who it shows as; TokenID or RuleID what did it, and Name what that was called.
	Actor, TokenID, RuleID, Name string
	StartedAt, LastAt            time.Time
	UndoneAt                     sql.NullTime
	// Notes are the first of the notes it touched that its person still sees, and More how
	// many other notes and things.
	Notes []RunNote
	More  int
	// Kept is what an undo left as it was.
	Kept []Kept
}

// RunNote is a note that a run made or changed.
type RunNote struct {
	NotebookID, ID, Name string
	Made                 bool
}

// Kept is something an undo left, and why. Name is what the note is called now, or empty if
// its person sees it no more.
type Kept struct {
	NotebookID string `json:"notebookId"`
	NoteID     string `json:"noteId"`
	Entity     string `json:"entity"`
	Why        string `json:"why"`
	Name       string `json:"-"`
}

const (
	maxRuns     = 50
	maxRunNotes = 10
	maxKept     = 100
)

const runColumns = "SELECT id, actor_id, COALESCE(token_id, ''), COALESCE(rule_id, ''), name, started_at, last_at, undone_at, kept FROM agent_runs"

// Runs lists what was done lately in someone's name, the newest first: by actor, who is
// them or a bot of theirs. byRule is what their rules did rather than what an agent did.
// after is the run that the page before ended with, or empty, and next the one that this
// one ends with, if there are more.
func (s *Service) Runs(ctx context.Context, userID, actor string, byRule bool, after string) (list []Run, next string, err error) {
	by := "rule_id IS NULL"
	if byRule {
		by = "rule_id IS NOT NULL"
	}
	where, args := " WHERE user_id = ? AND actor_id = ? AND "+by+" AND last_at > ?", []any{userID, actor, s.now().AddDate(0, 0, -RunDays)}
	if after != "" {
		const last = "(SELECT o.last_at FROM agent_runs o WHERE o.id = ? AND o.user_id = agent_runs.user_id)"
		where += " AND (last_at < " + last + " OR (last_at = " + last + " AND id < ?))"
		args = append(args, after, after, after)
	}
	list, err = s.runs(ctx, userID, where+" ORDER BY last_at DESC, id DESC LIMIT ?", append(args, maxRuns+1)...)
	if len(list) > maxRuns {
		list = list[:maxRuns]
		next = list[maxRuns-1].ID
	}
	return list, next, err
}

// UndoneRuns is what UndoSince did.
type UndoneRuns struct {
	// Runs is how many it took back, and Kept how many things in them it left.
	Runs, Kept int
	// More is whether some are left for another go.
	More bool
}

// sinceAtOnce is how many runs one call of UndoSince takes back.
const sinceAtOnce = 20

// UndoSince takes back a run and all that the same one did after it, the last first: a
// person's tokens, a bot of theirs, or their rules.
func (s *Service) UndoSince(ctx context.Context, userID, runID string) (*UndoneRuns, error) {
	d := s.st.DB()
	n := 0
	if err := d.QueryRowContext(ctx, rebind(d.Dialect, "SELECT COUNT(*) FROM agent_runs WHERE id = ? AND user_id = ?"), runID, userID).Scan(&n); err != nil {
		return nil, err
	}
	if n == 0 {
		return nil, errNoRun
	}
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT r.id FROM agent_runs r JOIN agent_runs o ON o.id = ? AND r.user_id = o.user_id AND r.actor_id = o.actor_id"+
		" AND (r.rule_id IS NULL) = (o.rule_id IS NULL) WHERE r.user_id = ? AND r.undone_at IS NULL AND (r.last_at > o.last_at OR (r.last_at = o.last_at AND r.id >= o.id))"+
		" ORDER BY r.last_at DESC, r.id DESC LIMIT ?"), runID, userID, sinceAtOnce+1)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return nil, err
	}
	out := &UndoneRuns{More: len(ids) > sinceAtOnce}
	for _, id := range ids[:min(len(ids), sinceAtOnce)] {
		run, err := s.UndoRun(ctx, userID, id)
		if apperr.KindOf(err) == apperr.Conflict || apperr.KindOf(err) == apperr.NotFound {
			continue // undone meanwhile, in another window
		}
		if err != nil {
			return nil, err
		}
		out.Runs++
		out.Kept += len(run.Kept)
	}
	return out, nil
}

func (s *Service) runs(ctx context.Context, userID, where string, args ...any) ([]Run, error) {
	d := s.st.DB()
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, runColumns+where), args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []Run
	for rows.Next() {
		var r Run
		kept := ""
		if err := rows.Scan(&r.ID, &r.Actor, &r.TokenID, &r.RuleID, &r.Name, &r.StartedAt, &r.LastAt, &r.UndoneAt, &kept); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(kept), &r.Kept); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil || len(out) == 0 {
		return out, err
	}
	return out, s.nameRuns(ctx, userID, out)
}

// nameRuns says which notes some runs touched, by what those are called now.
func (s *Service) nameRuns(ctx context.Context, userID string, runs []Run) error {
	d := s.st.DB()
	var ids []any
	at := map[string]*Run{}
	for i := range runs {
		ids = append(ids, runs[i].ID)
		at[runs[i].ID] = &runs[i]
	}
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT run_id, notebook_id, COALESCE(note_id, entity_id), note_id IS NOT NULL, made AND entity = 'note' FROM agent_changes WHERE run_id IN ("+marks(len(ids))+") ORDER BY run_id, seq"), ids...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	touched := map[string][]RunNote{}
	ofNote := map[string]map[string]bool{} // by notebook
	want := func(notebookID, id string) {
		if ofNote[notebookID] == nil {
			ofNote[notebookID] = map[string]bool{}
		}
		ofNote[notebookID][id] = true
	}
	for rows.Next() {
		var run string
		var n RunNote
		var isNote bool
		if err := rows.Scan(&run, &n.NotebookID, &n.ID, &isNote, &n.Made); err != nil {
			return err
		}
		i := slices.IndexFunc(touched[run], func(o RunNote) bool { return o.ID == n.ID })
		if i >= 0 {
			touched[run][i].Made = touched[run][i].Made || n.Made
			continue
		}
		touched[run] = append(touched[run], n)
		if isNote {
			want(n.NotebookID, n.ID)
		}
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	for i := range runs {
		for _, k := range runs[i].Kept {
			want(k.NotebookID, k.NoteID)
		}
	}
	name := map[string]string{}
	for notebookID, list := range ofNote {
		if err := s.nameNotes(ctx, userID, notebookID, slices.Sorted(maps.Keys(list)), name); err != nil {
			return err
		}
	}
	for run, list := range touched {
		r := at[run]
		for _, n := range list {
			if n.Name = name[n.ID]; n.Name != "" && len(r.Notes) < maxRunNotes {
				r.Notes = append(r.Notes, n)
			} else {
				r.More++
			}
		}
	}
	for i := range runs {
		for j := range runs[i].Kept {
			runs[i].Kept[j].Name = name[runs[i].Kept[j].NoteID]
		}
	}
	return nil
}

// nameNotes puts what notes are called in a map, of those that someone sees.
func (s *Service) nameNotes(ctx context.Context, userID, notebookID string, ids []string, into map[string]string) error {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if apperr.KindOf(err) == apperr.NotFound {
		return nil
	}
	if err != nil {
		return err
	}
	d := s.st.DB()
	for chunk := range slices.Chunk(ids, 200) {
		args := []any{notebookID}
		for _, id := range chunk {
			args = append(args, id)
		}
		list, err := queryRows(ctx, d, d.Dialect, entities["note"], " WHERE notebook_id = ? AND id IN ("+marks(len(chunk))+")", args...)
		if err != nil {
			return err
		}
		for _, r := range list {
			if v.sees(ownScope(entities["note"], r)) {
				into[r.id] = nameOf(r.values)
			}
		}
	}
	return nil
}

var errNoRun = apperr.New(apperr.NotFound, "There is nothing like that to undo.")

// UndoRun takes back what a run did, as its person: fields go back to what they were, words
// put in a text go out and those taken out come back, and what the run made goes to the
// trash. What someone has changed since stays, and so does what the person may not change
// any more; the run then says so.
func (s *Service) UndoRun(ctx context.Context, userID, runID string) (*Run, error) {
	ctx = withoutRules(asPerson(ctx))
	d := s.st.DB()
	list, err := s.runs(ctx, userID, " WHERE id = ? AND user_id = ?", runID, userID)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, errNoRun
	}
	res, err := d.ExecContext(ctx, rebind(d.Dialect, "UPDATE agent_runs SET undone_at = ? WHERE id = ? AND undone_at IS NULL"), s.now(), runID)
	if err != nil {
		return nil, err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return nil, errors.Join(err, apperr.New(apperr.Conflict, "That is undone already."))
	}
	kept, err := s.takeBack(ctx, userID, list[0])
	raw, _ := json.Marshal(kept)
	if err != nil {
		// What is back already is left alone by another try.
		_, again := d.ExecContext(context.WithoutCancel(ctx), rebind(d.Dialect, "UPDATE agent_runs SET undone_at = NULL WHERE id = ?"), runID)
		return nil, errors.Join(err, again)
	}
	if _, err := d.ExecContext(ctx, rebind(d.Dialect, "UPDATE agent_runs SET kept = ? WHERE id = ?"), string(raw), runID); err != nil {
		return nil, err
	}
	if list, err = s.runs(ctx, userID, " WHERE id = ? AND user_id = ?", runID, userID); err != nil || len(list) == 0 {
		return nil, errors.Join(err, errNoRun)
	}
	return &list[0], nil
}

func (s *Service) takeBack(ctx context.Context, userID string, run Run) ([]Kept, error) {
	d := s.st.DB()
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT seq, notebook_id, entity, entity_id, note_id, made, was, became FROM agent_changes WHERE run_id = ? ORDER BY seq DESC"), run.ID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var todo []runChange
	for rows.Next() {
		c := runChange{runID: run.ID}
		was, became := "", ""
		if err := rows.Scan(&c.seq, &c.notebookID, &c.entity, &c.id, &c.note, &c.made, &was, &became); err != nil {
			return nil, err
		}
		if err := errors.Join(json.Unmarshal([]byte(was), &c.was), json.Unmarshal([]byte(became), &c.became)); err != nil {
			return nil, err
		}
		todo = append(todo, c)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return nil, err
	}
	kept := []Kept{}
	keep := func(c runChange, why string) {
		k := Kept{NotebookID: c.notebookID, NoteID: c.note.String, Entity: c.entity, Why: why}
		if len(kept) < maxKept && !slices.Contains(kept, k) {
			kept = append(kept, k)
		}
	}
	// The last first. What still holds something is left for another round, when that may
	// have gone.
	for {
		var again []runChange
		for _, c := range todo {
			why, err := s.takeBackOne(ctx, userID, run.Actor, c)
			var refused *apperr.Error
			switch {
			case errors.Is(err, errHolds):
				again = append(again, c)
			case errors.As(err, &refused):
				keep(c, refused.Message)
			case err != nil:
				return nil, err
			case why != "":
				keep(c, why)
			}
		}
		if len(again) == len(todo) {
			for _, c := range again {
				keep(c, "Someone has put something in it since.")
			}
			return kept, nil
		}
		todo = again
	}
}

var errHolds = errors.New("something is in it")

const changedSince = "Someone has changed it since."

// outOfSight is all that an undo says of what its person doesn't see, whether it is gone,
// or somewhere they are not, and whatever became of it there.
const outOfSight = "It is gone, or you no longer see it."

// takeBackOne takes back what a run did to one row, or says why some of it stays.
func (s *Service) takeBackOne(ctx context.Context, userID, actor string, c runChange) (string, error) {
	v, err := s.viewer(ctx, s.st, userID, c.notebookID)
	if apperr.KindOf(err) == apperr.NotFound {
		return outOfSight, nil
	}
	if err != nil {
		return "", err
	}
	v.undoes = actor
	e, why := entities[c.entity], ""
	if e == nil {
		return "", nil
	}
	err = s.applyTogether(ctx, v, c.notebookID, func(_ store.Queries, tx *sql.Tx, add func(Op) error) error {
		why = ""
		r, err := loadRow(ctx, tx, s.st.DB().Dialect, e, c.id)
		if err != nil {
			return err
		}
		in, err := scopeOf(ctx, tx, s.st.DB().Dialect, e, r)
		if err != nil {
			return err
		}
		if !r.exists || r.notebookID != c.notebookID || !v.sees(in) {
			why = outOfSight
			return nil
		}
		fields := map[string]json.RawMessage{}
		if c.made {
			if r.values["deleted_at"] != nil {
				return nil
			}
			if c.changedSince(e, r) {
				why = changedSince
				return nil
			}
			if holds, err := s.holdsSomething(ctx, tx, v, e, r); err != nil || holds {
				return errors.Join(err, errHolds)
			}
			fields["deleted_at"] = rawOf(s.now())
		} else if why, err = c.before(e, r, fields); err != nil || len(fields) == 0 {
			return err
		}
		return add(Op{OpID: uuid.NewString(), Entity: e.name, ID: r.id, Fields: fields, rest: &restCond{mode: Update}})
	})
	return why, err
}

// changedSince is whether something a run made is not as the run left it. Its place in a
// list is nobody's words.
func (c *runChange) changedSince(e *entity, r *row) bool {
	for name := range c.became {
		if name == overwrote || e.field(name) != nil && name != "sort_key" && !c.became.same(name, r.values[name]) {
			return true
		}
	}
	return false
}

// before puts in fields what a row is to hold again, and says why some of it stays.
func (c *runChange) before(e *entity, r *row, fields map[string]json.RawMessage) (string, error) {
	why := ""
	if c.became[overwrote] != nil {
		why = changedSince
	}
	place := []string{"subnotebook_id", "unfiled_by", "parent_id"}
	movedSince := slices.ContainsFunc(place, func(name string) bool {
		return c.became[name] != nil && !c.became.same(name, r.values[name])
	})
	for name, was := range c.was {
		f := e.field(name)
		if f == nil || f.immutable || name == "unfiled_by" || c.was.same(name, r.values[name]) {
			continue
		}
		if slices.Contains(place, name) && e.name == "note" {
			if movedSince {
				why = "Someone has moved it since."
				continue
			}
		} else if !c.became.same(name, r.values[name]) {
			if name == "sort_key" {
				continue
			}
			back, ok, err := c.without(e, f, r)
			if err != nil {
				return "", err
			}
			if !ok {
				why = changedSince
				continue
			}
			was = back
		}
		fields[name] = was
	}
	if fields["subnotebook_id"] != nil && e.name == "note" && fields["parent_id"] == nil {
		// The two say together where it is.
		fields["parent_id"] = rawOf(r.values["parent_id"])
	} else if fields["parent_id"] != nil && e.name == "note" && fields["subnotebook_id"] == nil {
		fields["subnotebook_id"] = rawOf(r.values["subnotebook_id"])
	}
	return why, nil
}

// without is what a field that someone has changed since is without what the run did to it,
// if the two can be told apart.
func (c *runChange) without(e *entity, f *field, r *row) (json.RawMessage, bool, error) {
	now := r.values[f.name]
	if f.list {
		mine, err := decode(f, c.was[f.name])
		if err != nil {
			return nil, false, err
		}
		out, _, err := mergedList(f, now, mine, c.became[f.name], 0, nil, Op{}, time.Time{})
		return rawOf(out), err == nil, nil
	}
	if e.name != "note" || f.name != "body" {
		if wordsIn(e, f, r) == oneValue {
			return nil, false, nil
		}
	}
	text, _ := now.(string)
	out, clash := mergeWords(c.became.text(f.name), c.was.text(f.name), text)
	if !strings.HasSuffix(text, "\n") {
		out = strings.TrimRight(out, "\n") // the gap before a last paragraph that went
	}
	return rawOf(out), !clash, nil
}

// holdsSomething is whether anything that someone sees, and that is not in the trash, names
// a row: a note under it, a comment on it, a file in it. What they don't see goes the way
// it does when they delete the row themselves, unsaid.
func (s *Service) holdsSomething(ctx context.Context, tx *sql.Tx, v *viewer, e *entity, r *row) (bool, error) {
	d := s.st.DB().Dialect
	for _, name := range slices.Sorted(maps.Keys(entities)) {
		by := entities[name]
		if by.internal || by.field("deleted_at") == nil {
			continue
		}
		for _, f := range by.fields {
			if f.kind != kRef || f.ref != e.name {
				continue
			}
			// The versions of a file are the file.
			if name == "file_version" {
				continue
			}
			ids, err := queryIDs(ctx, tx, rebind(d, "SELECT id FROM "+by.table+" WHERE notebook_id = ? AND "+f.name+" = ? AND deleted_at IS NULL"), r.notebookID, r.id)
			if err != nil {
				return false, err
			}
			for chunk := range slices.Chunk(ids, 200) {
				args := make([]any, len(chunk))
				for i, id := range chunk {
					args[i] = id
				}
				rows, err := scopeRows(ctx, tx, d, by, args)
				if err != nil {
					return false, err
				}
				scopes, err := scopesOf(ctx, tx, d, by, rows)
				if err != nil {
					return false, err
				}
				for _, in := range scopes {
					if v.sees(in) {
						return true, nil
					}
				}
			}
		}
	}
	return false, nil
}

// ForgetRuns takes away the runs that are too old to undo, and returns how many.
func (s *Service) ForgetRuns(ctx context.Context, now time.Time) (int64, error) {
	d := s.st.DB()
	res, err := d.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM agent_runs WHERE last_at < ?"), now.AddDate(0, 0, -RunDays))
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

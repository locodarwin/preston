package syncer

// Rules: what happens by itself to a person's notes, such as "a note tagged recipe goes to
// Recipes". They are the person's own and run on what they, or a bot or token of theirs, do;
// never on what others do. They do what the person could, and nothing where they couldn't.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

const (
	// What a rule waits for: a note gets a tag, comes to a subnotebook or to Unfiled, is
	// made from a template.
	OnTag      = "tag"
	OnPlace    = "place"
	OnUnfiled  = "unfiled"
	OnTemplate = "template"
	// What it does.
	ThenMove   = "move"
	ThenUnfile = "unfile"
	ThenTag    = "tag"
	ThenPin    = "pin"

	maxRules = 50
	// maxRuled bounds what rules do after one change.
	maxRuled = 10_000
)

// Rule is one of someone's rules. The values are a tag, a subnotebook's ID or a
// template's ID; the names are what those are called now, or empty for what is gone, or is
// the person's no more. Such a rule does nothing.
type Rule struct {
	ID, NotebookID, Event, EventValue, Action, ActionValue string
	Enabled                                                bool
	CreatedAt                                              time.Time
	EventName, ActionName                                  string
}

// noteEvent is what happened to a note that a rule may wait for.
type noteEvent struct {
	notebookID, noteID string
	// before and after are its tags. place and template are set when it came to one, or
	// was made from one, and unfiled when it came there.
	before, after   []string
	place, template string
	unfiled         bool
}

// eventOf is what an op did to a note, for the rules; ok is whether they could wait for it.
func eventOf(notebookID string, r *row, previous map[string]any) (noteEvent, bool) {
	ev := noteEvent{notebookID: notebookID, noteID: r.id}
	if r.values["deleted_at"] != nil {
		return ev, false
	}
	now := func(name string) string {
		id, _ := r.values[name].(string)
		if was, _ := previous[name].(string); r.exists && was == id {
			return ""
		}
		return id
	}
	ev.after = tagsOf(r.values["tags"])
	if r.exists {
		ev.before = tagsOf(previous["tags"])
	}
	ev.place, ev.template = now("subnotebook_id"), now("template_id")
	if r.values["subnotebook_id"] == nil && now("unfiled_by") != "" {
		ev.unfiled = true
	}
	return ev, ev.unfiled || ev.place != "" || ev.template != "" || !slices.Equal(ev.before, ev.after)
}

func hasTag(tags []string, tag string) bool {
	return slices.ContainsFunc(tags, func(t string) bool { return isInside(t, tag) })
}

func (r *Rule) waitsFor(ev noteEvent) bool {
	switch {
	case r.NotebookID != ev.notebookID:
		return false
	case r.Event == OnTag:
		return hasTag(ev.after, r.EventValue) && !hasTag(ev.before, r.EventValue)
	case r.Event == OnPlace:
		return ev.place == r.EventValue
	case r.Event == OnUnfiled:
		return ev.unfiled
	}
	return ev.template == r.EventValue
}

// does are the fields a rule sets on a note as it is now, or none if there is nothing to do.
func (r *Rule) does(note *row, now time.Time) map[string]json.RawMessage {
	switch r.Action {
	case ThenMove, ThenUnfile:
		var to any
		if r.Action == ThenMove {
			to = r.ActionValue
		}
		if note.values["subnotebook_id"] == to {
			return nil
		}
		return map[string]json.RawMessage{"subnotebook_id": rawOf(to), "parent_id": rawOf(nil)}
	case ThenTag:
		tags := tagsOf(note.values["tags"])
		if hasTag(tags, r.ActionValue) {
			return nil
		}
		return map[string]json.RawMessage{"tags": rawOf(append(tags, r.ActionValue))}
	}
	if note.values["pinned_at"] != nil {
		return nil
	}
	return map[string]json.RawMessage{"pinned_at": rawOf(now)}
}

// chain is what happened in one go, until the rules have done what they do about it, and
// about what they did themselves.
type chain struct {
	id     string
	events []noteEvent
	// did are the rules that did something, by rule and note: each does so once, so two
	// that undo each other's work end.
	did map[string]bool
	off bool
}

type chainKey struct{}

// withoutRules is a context in which no rule does anything.
func withoutRules(ctx context.Context) context.Context {
	return context.WithValue(ctx, chainKey{}, &chain{off: true})
}

// thenRules starts to gather what happens under the context it returns. run lets the
// person's rules do what they do about it, and says whether they did anything. Within
// another, it is the other that does.
func (s *Service) thenRules(ctx context.Context, userID string) (context.Context, func() bool) {
	if c, _ := ctx.Value(chainKey{}).(*chain); c != nil {
		return ctx, func() bool { return false }
	}
	c := &chain{did: map[string]bool{}}
	ctx = context.WithValue(ctx, chainKey{}, c)
	return ctx, func() bool {
		did := s.runRules(ctx, userID, c)
		c.events = nil
		return did
	}
}

// happened keeps what happened to notes, once it is saved.
func happened(ctx context.Context, events []noteEvent) {
	if c, _ := ctx.Value(chainKey{}).(*chain); c != nil && !c.off {
		c.events = append(c.events, events...)
	}
}

func (s *Service) runRules(ctx context.Context, userID string, c *chain) bool {
	if len(c.events) == 0 {
		return false
	}
	// The change is made, whatever became of the request that made it.
	ctx = context.WithoutCancel(ctx)
	rules, err := s.readRules(ctx, " WHERE user_id = ? AND enabled ORDER BY created_at, id", userID)
	if err != nil {
		s.log.Error("reading someone's rules", "user", userID, "err", err)
		return false
	}
	done := 0
	for i := 0; i < len(c.events) && len(rules) > 0 && done < maxRuled; i++ {
		ev := c.events[i]
		for _, r := range rules {
			key := r.ID + " " + ev.noteID
			if c.did[key] || !r.waitsFor(ev) {
				continue
			}
			did, err := s.runRule(ctx, userID, c, r, ev.noteID)
			var refused *apperr.Error
			if errors.As(err, &refused) {
				s.log.Debug("a rule was refused", "rule", r.ID, "note", ev.noteID, "err", err)
			} else if err != nil {
				s.log.Error("a rule failed", "rule", r.ID, "note", ev.noteID, "err", err)
			}
			if did {
				c.did[key] = true
				done++
			}
		}
	}
	return done > 0
}

// runRule does what a rule does to one note. What comes of something an agent did is part
// of the agent's run, and goes back with it.
func (s *Service) runRule(ctx context.Context, userID string, c *chain, r Rule, noteID string) (bool, error) {
	if c.id == "" {
		c.id = uuid.NewString()
	}
	by := Agent{Owner: userID, Actor: userID, RuleID: r.ID, Name: r.words(), Key: c.id}
	if a := agentOf(ctx); a != nil {
		by = *a
	}
	by.Within = func(string) ([]places.Place, bool) { return nil, true }
	ctx = WithAgent(ctx, &by)
	v, err := s.viewer(ctx, s.st, userID, r.NotebookID)
	if err != nil {
		return false, err
	}
	did := false
	err = s.applyTogether(ctx, v, r.NotebookID, func(_ store.Queries, tx *sql.Tx, add func(Op) error) error {
		did = false
		note, err := s.noteToWorkOn(ctx, tx, v, r.NotebookID, noteID)
		if err != nil {
			return err
		}
		fields := r.does(note, s.now())
		if did = len(fields) > 0; !did {
			return nil
		}
		return add(Op{OpID: uuid.NewString(), Entity: "note", ID: noteID, Fields: fields, rest: &restCond{mode: Update}})
	})
	return did && err == nil, err
}

// words is a rule in a few of them, by the names things have.
func (r *Rule) words() string {
	return map[string]string{OnTag: "Tagged ", OnPlace: "In ", OnUnfiled: "In ", OnTemplate: "Made from "}[r.Event] + r.EventName + ": " +
		map[string]string{ThenMove: "move to ", ThenUnfile: "move to ", ThenTag: "tag ", ThenPin: "pin"}[r.Action] + r.ActionName
}

func (s *Service) readRules(ctx context.Context, where string, args ...any) ([]Rule, error) {
	d := s.st.DB()
	rows, err := d.QueryContext(ctx, rebind(d.Dialect, "SELECT id, notebook_id, event, event_value, action, action_value, enabled, created_at,"+
		" COALESCE(CASE event WHEN 'place' THEN (SELECT name FROM subnotebooks p WHERE p.id = event_value) WHEN 'template' THEN (SELECT name FROM note_templates t WHERE t.id = event_value) END, ''),"+
		" COALESCE(CASE action WHEN 'move' THEN (SELECT name FROM subnotebooks p WHERE p.id = action_value) END, '') FROM rules"+where), args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []Rule
	for rows.Next() {
		var r Rule
		if err := rows.Scan(&r.ID, &r.NotebookID, &r.Event, &r.EventValue, &r.Action, &r.ActionValue, &r.Enabled, &r.CreatedAt, &r.EventName, &r.ActionName); err != nil {
			return nil, err
		}
		if r.Event == OnTag {
			r.EventName = r.EventValue
		}
		if r.Action == ThenTag {
			r.ActionName = r.ActionValue
		}
		if r.Event == OnUnfiled {
			r.EventName = "Unfiled"
		}
		if r.Action == ThenUnfile {
			r.ActionName = "Unfiled"
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Rules lists someone's rules, the oldest first, in the notebooks they are in.
func (s *Service) Rules(ctx context.Context, userID string) ([]Rule, error) {
	list, err := s.readRules(ctx, " WHERE user_id = ? ORDER BY created_at, id", userID)
	if err != nil {
		return nil, err
	}
	viewers := map[string]*viewer{}
	out := make([]Rule, 0, len(list))
	for _, r := range list {
		v, known := viewers[r.NotebookID]
		if !known {
			if v, err = s.viewer(ctx, s.st, userID, r.NotebookID); err != nil && apperr.KindOf(err) != apperr.NotFound {
				return nil, err
			}
			viewers[r.NotebookID] = v
		}
		if v == nil {
			continue
		}
		// Not the name of what they see no more.
		if s.checkRule(ctx, v, Rule{NotebookID: r.NotebookID, Event: r.Event, EventValue: r.EventValue, Action: ThenPin}) != nil {
			r.EventName = ""
		}
		if s.checkRule(ctx, v, Rule{NotebookID: r.NotebookID, Event: OnTag, EventValue: "x", Action: r.Action, ActionValue: r.ActionValue}) != nil {
			r.ActionName = ""
		}
		out = append(out, r)
	}
	return out, nil
}

// checkRule says what is wrong with a rule.
func (s *Service) checkRule(ctx context.Context, v *viewer, r Rule) error {
	d := s.st.DB()
	there := func(field, entity, id string) error {
		e := entities[entity]
		row, err := loadRow(ctx, d, d.Dialect, e, id)
		if err != nil {
			return err
		}
		if !row.exists || row.notebookID != r.NotebookID || row.values["deleted_at"] != nil || !v.sees(ownScope(e, row)) {
			return fieldError(field, "No such %s.", e.label())
		}
		return nil
	}
	tag := func(field, tag string) error {
		if err := checkTag(tag); err != nil {
			return fieldError(field, "A tag %v.", err)
		}
		return nil
	}
	none := func(field, val string) error {
		if val != "" {
			return fieldError(field, "That takes no value.")
		}
		return nil
	}
	var err error
	switch r.Event {
	case OnTag:
		err = tag("eventValue", r.EventValue)
	case OnPlace:
		err = there("eventValue", "subnotebook", r.EventValue)
	case OnUnfiled:
		err = none("eventValue", r.EventValue)
	case OnTemplate:
		err = there("eventValue", "note_template", r.EventValue)
	default:
		err = fieldError("event", "A rule waits for a tag, a place or a template.")
	}
	if err != nil {
		return err
	}
	switch r.Action {
	case ThenMove:
		if r.Event == OnPlace && r.EventValue == r.ActionValue {
			return fieldError("actionValue", "Those notes are there already.")
		}
		return there("actionValue", "subnotebook", r.ActionValue)
	case ThenUnfile:
		if r.Event == OnUnfiled {
			return fieldError("action", "Those notes are there already.")
		}
		return none("actionValue", r.ActionValue)
	case ThenTag:
		if r.Event == OnTag && isInside(r.EventValue, r.ActionValue) {
			return fieldError("actionValue", "Those notes have that tag already.")
		}
		return tag("actionValue", r.ActionValue)
	case ThenPin:
		return none("actionValue", r.ActionValue)
	}
	return fieldError("action", "A rule moves, tags or pins.")
}

// CreateRule makes a rule, which acts on what happens from now on.
func (s *Service) CreateRule(ctx context.Context, userID string, r Rule) (*Rule, error) {
	v, err := s.viewer(ctx, s.st, userID, r.NotebookID)
	if err != nil {
		return nil, err
	}
	if err := s.checkRule(ctx, v, r); err != nil {
		return nil, err
	}
	d := s.st.DB()
	r.ID = uuid.Must(uuid.NewV7()).String()
	now := s.now()
	err = s.st.InTxConn(ctx, func(q store.Queries, tx *sql.Tx) error {
		if err := q.LockUser(ctx, userID); err != nil {
			return err
		}
		n := 0
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT COUNT(*) FROM rules WHERE user_id = ?"), userID).Scan(&n); err != nil {
			return err
		}
		if n >= maxRules {
			return apperr.New(apperr.Invalid, "You can have %d rules at most. Delete one you no longer use.", maxRules)
		}
		_, err := tx.ExecContext(ctx, rebind(d.Dialect, "INSERT INTO rules (id, notebook_id, user_id, event, event_value, action, action_value, enabled, created_at, updated_at) VALUES ("+marks(10)+")"),
			r.ID, r.NotebookID, userID, r.Event, r.EventValue, r.Action, r.ActionValue, true, now, now)
		return err
	})
	if err != nil {
		return nil, err
	}
	return s.rule(ctx, userID, r.ID)
}

func (s *Service) rule(ctx context.Context, userID, id string) (*Rule, error) {
	list, err := s.Rules(ctx, userID)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(list, func(r Rule) bool { return r.ID == id })
	if i < 0 {
		return nil, apperr.New(apperr.NotFound, "No such rule.")
	}
	return &list[i], nil
}

// TurnRule switches a rule on or off.
func (s *Service) TurnRule(ctx context.Context, userID, id string, on bool) (*Rule, error) {
	d := s.st.DB()
	if _, err := s.rule(ctx, userID, id); err != nil {
		return nil, err
	}
	if _, err := d.ExecContext(ctx, rebind(d.Dialect, "UPDATE rules SET enabled = ?, updated_at = ? WHERE id = ? AND user_id = ?"), on, s.now(), id, userID); err != nil {
		return nil, err
	}
	return s.rule(ctx, userID, id)
}

// DeleteRule takes a rule away. What it did stays.
func (s *Service) DeleteRule(ctx context.Context, userID, id string) error {
	if _, err := s.rule(ctx, userID, id); err != nil {
		return err
	}
	d := s.st.DB()
	_, err := d.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM rules WHERE id = ? AND user_id = ?"), id, userID)
	return err
}

// PreviewRule says which of the notes there are now a rule would touch, had what it waits
// for just happened: the first few by name, and how many more.
func (s *Service) PreviewRule(ctx context.Context, userID string, r Rule) ([]RunNote, int, error) {
	v, err := s.viewer(ctx, s.st, userID, r.NotebookID)
	if err != nil {
		return nil, 0, err
	}
	if err := s.checkRule(ctx, v, r); err != nil {
		return nil, 0, err
	}
	e := entities["note"]
	where, args, err := listWhere(e, v, r.NotebookID, Query{})
	if err != nil {
		return nil, 0, err
	}
	switch {
	case r.Event == OnTag:
		where += " AND tags <> '[]'"
	case r.Event == OnTemplate:
		where, args = where+" AND template_id = ?", append(args, r.EventValue)
	case r.Event == OnUnfiled:
		where, args = where+" AND unfiled_by = ?", append(args, userID)
	default:
		where, args = where+" AND subnotebook_id = ?", append(args, r.EventValue)
	}
	d := s.st.DB()
	list, err := queryRows(ctx, d, d.Dialect, e, where+" ORDER BY updated_at DESC, id", args...)
	if err != nil {
		return nil, 0, err
	}
	out, n := []RunNote{}, 0
	for _, note := range list {
		in := ownScope(e, note)
		if r.Event == OnTag && !hasTag(tagsOf(note.values["tags"]), r.EventValue) || !v.sees(in) ||
			note.values["locked_by"] != nil || len(r.does(note, s.now())) == 0 {
			continue
		}
		if n++; n <= maxRunNotes {
			out = append(out, RunNote{NotebookID: r.NotebookID, ID: note.id, Name: nameOf(note.values)})
		}
	}
	return out, n - len(out), nil
}

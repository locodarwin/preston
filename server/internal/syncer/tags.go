package syncer

// Tags. A tag is only its name, kept on the notes that have it (notes.tags) and on the
// templates whose notes start with it: there is no table of them, and one that is on none
// is gone. house/roof is a tag inside house.
// What tags there are, and how many notes have each, is always worked out from the notes
// that whoever asks sees, so a tag used only where they are not is nothing they can
// learn of. web/src/lib/tags.ts and tagWords.ts have the same rules, and
// shared/tag-vectors.json holds both to them.

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/text/unicode/norm"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
)

// maxTags bounds a note's tags, and maxTag the characters of one.
const (
	maxTags = 50
	maxTag  = 100
)

var tagsSchema = []string{"type: array", "maxItems: 50", "items: { type: string, minLength: 1, maxLength: 100 }"}

// sameCase is a tag as it is compared: each character made a capital and then small, one
// at a time, which brings together those with more than one small form.
func sameCase(tag string) string {
	return strings.Map(func(r rune) rune { return unicode.ToLower(unicode.ToUpper(r)) }, tag)
}

// tagsShape: a list of tags, none of them twice.
func tagsShape(v any) error {
	list, ok := v.([]any)
	if !ok {
		return errors.New("must be a list of tags")
	}
	if len(list) > maxTags {
		return fmt.Errorf("holds %d tags at most", maxTags)
	}
	seen := map[string]bool{}
	for i, item := range list {
		tag, ok := item.(string)
		if !ok {
			return fmt.Errorf("tag %d must be a string", i+1)
		}
		if err := checkTag(tag); err != nil {
			return fmt.Errorf("tag %d %w", i+1, err)
		}
		if seen[sameCase(tag)] {
			return fmt.Errorf("tag %d, %q, is there already", i+1, tag)
		}
		seen[sameCase(tag)] = true
	}
	return nil
}

// checkTag says what is wrong with a tag.
func checkTag(tag string) error {
	switch {
	case tag == "":
		return errors.New("must not be empty")
	case utf8.RuneCountInString(tag) > maxTag:
		return fmt.Errorf("must be at most %d characters", maxTag)
	case !utf8.ValidString(tag) || strings.ContainsFunc(tag, func(r rune) bool { return r != '/' && !inTag(r) }):
		return errors.New("may hold only letters, digits, - and _, with / between a tag and one inside it")
	case slices.Contains(strings.Split(tag, "/"), ""):
		return errors.New("must have something before and after each /")
	case !norm.NFC.IsNormalString(tag):
		return errors.New("must be in the Unicode form NFC")
	}
	return nil
}

func inTag(r rune) bool {
	return r == '-' || r == '_' || unicode.In(r, unicode.L, unicode.M, unicode.N)
}

// tagsOf is a note's tags field as words.
func tagsOf(val any) []string {
	var out []string
	for _, item := range listOf(val) {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// isInside is whether a tag is another or inside it.
func isInside(tag, other string) bool {
	tag, other = sameCase(tag), sameCase(other)
	return tag == other || strings.HasPrefix(tag, other+"/")
}

// tagsChangedTo is a note's tags with one of them, and those inside it, under another
// name, or off for "". One that the note then has twice stays as it was before, where it
// was. It says whether that is any change.
func tagsChangedTo(tags []string, from, to string) ([]string, bool) {
	depth := strings.Count(from, "/") + 1
	has := map[string]bool{}
	for _, t := range tags {
		if !isInside(t, from) {
			has[sameCase(t)] = true
		}
	}
	out := make([]string, 0, len(tags))
	for _, t := range tags {
		if isInside(t, from) {
			if to == "" {
				continue
			}
			t = strings.Join(append([]string{to}, strings.Split(t, "/")[depth:]...), "/")
			if has[sameCase(t)] {
				continue
			}
			has[sameCase(t)] = true
		}
		out = append(out, t)
	}
	return out, !slices.Equal(out, tags)
}

// taggedNote is a note with tags, or a template, and whether the one asking may change them.
type taggedNote struct {
	id       string
	tags     []string
	editable bool
}

// taggedNotes are the notes with tags that the viewer sees and that are not in the
// trash, by themselves or with their subnotebook, the oldest first.
func (s *Service) taggedNotes(ctx context.Context, q querier, dialect db.Dialect, v *viewer, notebookID string) ([]taggedNote, error) {
	e := entities["note"]
	where, args, err := listWhere(e, v, notebookID, Query{})
	if err != nil {
		return nil, err
	}
	rows, err := q.QueryContext(ctx, rebind(dialect, "SELECT id, tags, subnotebook_id, unfiled_by, locked_by IS NOT NULL FROM notes"+where+" AND tags <> '[]'"+
		" AND NOT EXISTS (SELECT 1 FROM subnotebooks p WHERE p.id = notes.subnotebook_id AND p.deleted_at IS NOT NULL) ORDER BY created_at, id"), args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []taggedNote
	for rows.Next() {
		var n taggedNote
		var tags string
		var subnotebook, unfiledBy sql.NullString
		var locked bool
		if err := rows.Scan(&n.id, &tags, &subnotebook, &unfiledBy, &locked); err != nil {
			return nil, err
		}
		in := scopeFor(subnotebook.String, unfiledBy.String)
		if !v.sees(in) {
			s.log.Warn("the tags left out a note their query let through", "row", n.id, "user", v.userID)
			continue
		}
		n.tags = tagsOf(jsonText(tags))
		n.editable = !locked && v.mayWriteIn(e, in, authz.All, nil) == nil
		out = append(out, n)
	}
	return out, rows.Err()
}

// taggedTemplates are the live templates with tags that the viewer sees, the oldest first.
func (s *Service) taggedTemplates(ctx context.Context, q querier, dialect db.Dialect, v *viewer, notebookID string) ([]taggedNote, error) {
	if !v.sees(members) {
		return nil, nil
	}
	rows, err := q.QueryContext(ctx, rebind(dialect, "SELECT id, tags FROM note_templates WHERE notebook_id = ? AND deleted_at IS NULL AND tags <> '[]' ORDER BY created_at, id"), notebookID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []taggedNote
	for rows.Next() {
		var id, tags string
		if err := rows.Scan(&id, &tags); err != nil {
			return nil, err
		}
		out = append(out, taggedNote{id: id, tags: tagsOf(jsonText(tags)), editable: v.mayWriteIn(entities["note_template"], members, authz.All, nil) == nil})
	}
	return out, rows.Err()
}

// startWithTags gives a note that is made from a template, and says nothing of tags, the
// template's, if whoever makes it sees it. One in the trash is a template still: a note
// may name it, and has the fields and text that whoever makes the note takes from it.
func (s *Service) startWithTags(ctx context.Context, v *viewer, notebookID string, fields map[string]json.RawMessage) error {
	var template string
	if _, given := fields["tags"]; given || !v.sees(members) || json.Unmarshal(fields["template_id"], &template) != nil || template == "" {
		return nil
	}
	d := s.st.DB()
	var tags string
	err := d.QueryRowContext(ctx, rebind(d.Dialect, "SELECT tags FROM note_templates WHERE id = ? AND notebook_id = ?"), template, notebookID).Scan(&tags)
	if errors.Is(err, sql.ErrNoRows) {
		return nil // there is none, for which the note is refused
	}
	if err != nil {
		return err
	}
	fields["tags"] = json.RawMessage(tags)
	return nil
}

// tagsLeftOut tells whoever had a note go by a template that not all of its tags fit.
func tagsLeftOut(n int) string {
	were := "of the template's tags were"
	if n == 1 {
		were = "of the template's tags was"
	}
	return fmt.Sprintf("A note has %d tags at most, so %d %s left out.", maxTags, n, were)
}

// Tag is a tag and how many notes have it, of those that whoever asks sees.
type Tag struct {
	Tag string `json:"tag"`
	// Notes have it or a tag inside it, each counted once, and Own have it itself: none
	// for one that is there only for those inside it. Both are none for one that is only
	// on templates.
	Notes int `json:"notes"`
	Own   int `json:"own"`
}

// Tags are the tags on the notes and templates the user sees, those that tags are inside
// among them, in order of name. One that notes spell differently is as the oldest of them has it.
func (s *Service) Tags(ctx context.Context, userID, notebookID string) ([]Tag, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	notes, err := s.taggedNotes(ctx, d, d.Dialect, v, notebookID)
	if err != nil {
		return nil, err
	}
	templates, err := s.taggedTemplates(ctx, d, d.Dialect, v, notebookID)
	if err != nil {
		return nil, err
	}
	byKey := map[string]*Tag{}
	for i, n := range slices.Concat(notes, templates) {
		isNote := i < len(notes)
		counted := map[string]bool{}
		for _, t := range n.tags {
			parts := strings.Split(t, "/")
			for i := range parts {
				name := strings.Join(parts[:i+1], "/")
				key := sameCase(name)
				if byKey[key] == nil {
					byKey[key] = &Tag{Tag: name}
				}
				if !isNote {
					continue
				}
				if !counted[key] {
					counted[key] = true
					byKey[key].Notes++
				}
				if i == len(parts)-1 {
					byKey[key].Own++
				}
			}
		}
	}
	out := make([]Tag, 0, len(byKey))
	for _, t := range byKey {
		out = append(out, *t)
	}
	// By their parts, so that one's inside come right after it.
	slices.SortFunc(out, func(a, b Tag) int {
		return cmp.Or(slices.Compare(strings.Split(sameCase(a.Tag), "/"), strings.Split(sameCase(b.Tag), "/")), cmp.Compare(a.Tag, b.Tag))
	})
	return out, nil
}

// MaxTagNotes is how many notes one TagChange changes at most.
const MaxTagNotes = 200

// TagChange asks for a tag, with those inside it, to be called something else on every
// note, which may be a tag there is, or for "" to be taken off them.
type TagChange struct {
	Tag, To string
}

// TagChanged is what came of a TagChange.
type TagChanged struct {
	// Changed is how many notes were changed.
	Changed int `json:"changed"`
	// CannotChange is how many more have the tag that the caller sees but may only
	// read, or that are locked.
	CannotChange int `json:"cannot_change"`
	// Left is how many are still to be changed, by asking again.
	Left int `json:"left"`
	// Templates is how many templates were changed, which are no notes and not counted
	// as such.
	Templates int `json:"templates"`
}

// ChangeTag does a TagChange on the notes the user may edit, up to MaxTagNotes of them,
// and on the templates, all of those or none. spend is asked once whether they may write
// that many rows.
func (s *Service) ChangeTag(ctx context.Context, userID, notebookID string, c TagChange, spend func(rows int) error) (TagChanged, error) {
	if err := checkTag(c.Tag); err != nil {
		return TagChanged{}, fieldError("tag", "tag %v.", err)
	}
	if c.To != "" {
		if err := checkTag(c.To); err != nil {
			return TagChanged{}, fieldError("to", "to %v.", err)
		}
		if isInside(c.To, c.Tag) && sameCase(c.To) != sameCase(c.Tag) {
			return TagChanged{}, fieldError("to", "A tag cannot go inside itself.")
		}
	}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return TagChanged{}, err
	}
	var out TagChanged
	spent := false
	dialect := s.st.DB().Dialect
	err = s.applyTogether(ctx, v, notebookID, func(q store.Queries, tx *sql.Tx, add func(Op) error) error {
		out = TagChanged{}
		// Who they are there as it is now.
		v, err := s.viewer(ctx, q, userID, notebookID)
		if err != nil {
			return err
		}
		notes, err := s.taggedNotes(ctx, tx, dialect, v, notebookID)
		if err != nil {
			return err
		}
		templates, err := s.taggedTemplates(ctx, tx, dialect, v, notebookID)
		if err != nil {
			return err
		}
		var ops []Op
		// The templates come first, and all of them each time: a notebook has few.
		for i, n := range slices.Concat(templates, notes) {
			isNote := i >= len(templates)
			tags, changes := tagsChangedTo(n.tags, c.Tag, c.To)
			if !changes {
				continue
			}
			if !n.editable {
				if isNote {
					out.CannotChange++
				}
				continue
			}
			for _, t := range tags {
				if utf8.RuneCountInString(t) > maxTag {
					return fieldError("to", "One of the tags inside it would be longer than %d characters.", maxTag)
				}
			}
			if isNote && out.Changed == MaxTagNotes {
				out.Left++
				continue
			}
			raw, err := json.Marshal(tags)
			if err != nil {
				return err
			}
			entity := "note_template"
			if isNote {
				entity = "note"
				out.Changed++
			} else {
				out.Templates++
			}
			ops = append(ops, Op{OpID: uuid.NewString(), Entity: entity, ID: n.id, Fields: map[string]json.RawMessage{"tags": raw}, rest: &restCond{mode: Update}})
		}
		if !spent {
			if err := spend(len(ops)); err != nil {
				return err
			}
			spent = true
		}
		for _, op := range ops {
			if err := add(op); err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}

package syncer

// What a script or an agent does with a note's text and its templates beyond writing a
// row: changing part of the text as it is at that moment, a note made from a template
// with its text and fields, and a person's note for a day.

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/store"
)

// TextEdit is a change to part of a note's text: words added at its end, or a part of it
// replaced.
type TextEdit struct {
	Append  string
	Find    string
	Replace string
	// All replaces every place that has the words. Without, there must be one.
	All bool
	// Key makes a retry safe, as an Idempotency-Key does.
	Key string
}

// edited is a text with the edit made.
func (t TextEdit) edited(body string) (string, error) {
	if t.Find == "" {
		if strings.TrimSpace(t.Append) == "" {
			return "", fieldError("append", "Say what to add, or what to find and replace.")
		}
		if body = strings.TrimRight(body, "\n"); body == "" {
			return t.Append, nil
		}
		return body + "\n\n" + t.Append, nil
	}
	if t.Append != "" {
		return "", fieldError("append", "Add to the text or replace a part of it, one at a time.")
	}
	n := strings.Count(body, t.Find)
	switch {
	case n == 0:
		return "", &apperr.Error{Kind: apperr.Conflict, Field: "find", Code: "text_not_found", Message: "The note's text has no such words now. Read it again: they must be exactly as they are there."}
	case n > 1 && !t.All:
		return "", &apperr.Error{Kind: apperr.Conflict, Field: "find", Code: "text_not_unique", Message: "The note's text has those words in more than one place. Give more of what is around them, or replace all."}
	}
	// Counted first: a short text in many places can become far more than the server holds.
	most := entities["note"].field("body").max
	if utf8.RuneCountInString(body)+n*(utf8.RuneCountInString(t.Replace)-utf8.RuneCountInString(t.Find)) > most {
		return "", fieldError("replace", "The note's text would be longer than %d characters.", most)
	}
	return strings.ReplaceAll(body, t.Find, t.Replace), nil
}

// keyed is the ID of the op that a request with an Idempotency-Key makes, or a new one.
func keyed(key string, of ...string) string {
	if key == "" {
		return uuid.NewString()
	}
	sum := sha256.Sum256([]byte(strings.Join(append(of, key), "\n")))
	return "rest-" + hex.EncodeToString(sum[:])[:40]
}

// EditText changes part of a note's text, from the text as it is when the change is made,
// so that nothing written meanwhile is lost.
func (s *Service) EditText(ctx context.Context, userID, notebookID, noteID string, t TextEdit) (*Record, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	opID := keyed(t.Key, v.actor, notebookID, "text", noteID)
	err = s.applyTogether(ctx, v, notebookID, func(_ store.Queries, tx *sql.Tx, add func(Op) error) error {
		r, err := s.noteToWorkOn(ctx, tx, v, notebookID, noteID)
		if err != nil {
			return err
		}
		if t.Key != "" {
			var done int
			if err := tx.QueryRowContext(ctx, rebind(s.st.DB().Dialect, "SELECT COUNT(*) FROM applied_ops WHERE op_id = ?"), opID).Scan(&done); err != nil || done > 0 {
				return err
			}
		}
		body, _ := r.values["body"].(string)
		next, err := t.edited(body)
		if err != nil {
			return err
		}
		raw, _ := json.Marshal(next)
		return add(Op{OpID: opID, Entity: "note", ID: noteID, Fields: map[string]json.RawMessage{"body": raw}, rest: &restCond{mode: Update}})
	})
	if err != nil {
		return nil, err
	}
	return s.recordOf(ctx, v, entities["note"], notebookID, noteID)
}

// NoteFromTemplate makes a note as the app does from a template: with its text, its tags
// and its fields, still empty. fields are the note's own, such as its title and its place.
func (s *Service) NoteFromTemplate(ctx context.Context, userID, notebookID, templateID string, fields map[string]json.RawMessage, key string) (*Record, bool, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, false, err
	}
	d := s.st.DB()
	e := entities["note_template"]
	template, err := loadRow(ctx, d, d.Dialect, e, templateID)
	if err != nil {
		return nil, false, err
	}
	if !template.exists || template.notebookID != notebookID || template.values["deleted_at"] != nil || !v.sees(ownScope(e, template)) {
		return nil, false, noSuch(e)
	}
	if fields == nil {
		fields = map[string]json.RawMessage{}
	}
	fields["template_id"], _ = json.Marshal(templateID)
	if _, given := fields["body"]; !given {
		fields["body"], _ = json.Marshal(template.values["body"])
	}
	// The rules come when the note has its fields: they may take it out of an agent's places.
	ctx, rules := s.thenRules(ctx, userID)
	defer rules()
	rec, made, err := s.Write(ctx, userID, notebookID, Write{Entity: "note", Fields: fields, Mode: Create, Key: key})
	if err != nil || !made {
		return rec, made, err
	}
	at := ""
	err = s.applyTogether(ctx, v, notebookID, func(_ store.Queries, _ *sql.Tx, add func(Op) error) error {
		for _, f := range templateFields(template.values["fields"]) {
			if at, err = keyAfter(at); err != nil {
				return err
			}
			if err := add(s.serverOp("note_field", NoteFieldID(rec.ID, f.ID), map[string]any{
				"note_id": rec.ID, "field_id": f.ID, "name": f.Name, "kind": f.Kind, "value": "", "sort_key": at, "deleted_at": nil,
			})); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil && rules() {
		rec = s.afterRules(ctx, v, notebookID, rec)
	}
	return rec, true, err
}

// DayNote is the person's note for a day, such as 2026-12-22, made if there is none: from
// a template if one is given that is still there.
func (s *Service) DayNote(ctx context.Context, userID, notebookID, day, templateID string) (*Record, bool, error) {
	if err := validDay(day); err != nil {
		return nil, false, fieldError("day", "day: %v", err)
	}
	raw, _ := json.Marshal(day)
	fields := func() map[string]json.RawMessage { return map[string]json.RawMessage{"day": raw} }
	if templateID != "" {
		rec, made, err := s.NoteFromTemplate(ctx, userID, notebookID, templateID, fields(), "")
		if apperr.KindOf(err) != apperr.NotFound {
			return rec, made, err
		}
	}
	return s.Write(ctx, userID, notebookID, Write{Entity: "note", Fields: fields(), Mode: Create})
}

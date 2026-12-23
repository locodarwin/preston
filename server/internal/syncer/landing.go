package syncer

// Where writing lands when what it names has gone, for what has no tree to find
// room in (place.go does the trees). A device that was offline may hold a note
// made from a template that was deleted meanwhile, or a word for a subnotebook. What
// someone wrote is never refused for what others did since: it is kept without
// what it named, or goes to the nearest place that is still there, and the
// device that sent it is put right by its next pull. This is for what devices
// sync; a script is there to be told no.

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/notetemplates"
	"github.com/locodarwin/preston/server/internal/store"
)

// PlacedCode marks an op refused because what it holds was saved as another
// row: the device drops the row it made, and its next pull brings the other.
const PlacedCode = "placed_elsewhere"

// correct sets a field to something other than what an op left it at. The
// server's word on it is newer than the op's, so the device that sent the op
// takes it.
func correct(r *row, previous map[string]any, op Op, name string, to any, accepted, news *[]string) {
	r.values[name] = to
	r.clocks[name] = clockAfter(op.HLC, r.clocks[name])
	if !slices.Contains(*accepted, name) {
		*accepted = append(*accepted, name)
	}
	*news = slices.DeleteFunc(*news, func(n string) bool { return n == name })
	if previous[name] != to {
		*news = append(*news, name)
	}
}

// landRefs lets go of what a row names that is gone, or cannot be named any
// longer: the field goes back to what it was, or to nothing on a new row,
// and the rest of what was written is kept. A change of that field alone is
// left to be refused, which loses nothing and tells whoever made it.
func (s *Service) landRefs(ctx context.Context, tx *sql.Tx, v *viewer, e *entity, r *row, previous map[string]any, op Op, notebookID string, accepted, news *[]string) error {
	name := map[string]string{"note": "template_id", "note_field": "value"}[e.name]
	if !op.synced() || name == "" || r.exists && len(*accepted) == 1 {
		return nil
	}
	back := func(name string) {
		to := previous[name]
		if to == nil && e.name == "note_field" {
			to = ""
		}
		correct(r, previous, op, name, to, accepted, news)
	}
	if picture, _ := r.values["picture_id"].(string); picture != "" && slices.Contains(*accepted, "picture_id") {
		ok, err := isNotesOwn(ctx, tx, s.st.DB().Dialect, r.id, picture)
		if err != nil {
			return err
		}
		if !ok {
			back("picture_id")
		}
	}
	value, _ := r.values[name].(string)
	if value == "" || !slices.Contains(*accepted, name) {
		return nil
	}
	ok, err := true, error(nil)
	switch e.name {
	case "note_field":
		kind := r.values["kind"]
		// Words that are no ID name nothing that could have gone: they are
		// refused, not dropped.
		if (kind == notetemplates.Link || kind == notetemplates.Picture) && uuid.Validate(value) == nil {
			ok, err = s.fieldNames(ctx, tx, v, r, notebookID)
		}
	default:
		var target *row
		target, err = s.visibleRow(ctx, tx, v, entities[e.field(name).ref], value, notebookID)
		ok = target != nil
	}
	if err == nil && !ok {
		back(name)
	}
	return err
}

// landWord saves a word for the list of a subnotebook that is gone, or that they no
// longer see, in the person's own list. Its ID there is
// another, so the op is answered as refused, with a code that says it was
// kept. Asked again (the answer was lost), it does and says the same.
func (s *Service) landWord(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, notebookID string, op Op, now time.Time, res *Result) (bool, error) {
	if op.Entity != "dictionary_word" || !op.synced() {
		return false, nil
	}
	e := entities["dictionary_word"]
	given := map[string]string{}
	for _, name := range append([]string{"word"}, wordLists...) {
		if raw, ok := op.Fields[name]; ok {
			val, err := decode(e.field(name), raw)
			if err != nil {
				return false, nil // refused for it, as any other
			}
			given[name], _ = val.(string)
		}
	}
	list := given["subnotebook_id"]
	if list == "" || op.ID != workedIDs[e.name].of(notebookID, func(name string) string { return given[name] }) {
		return false, nil
	}
	if there, err := s.visibleRow(ctx, tx, v, entities["subnotebook"], list, notebookID); err != nil || there != nil {
		return false, err
	}
	var deleted any
	if raw, ok := op.Fields["deleted_at"]; ok {
		if err := json.Unmarshal(raw, &deleted); err != nil {
			return false, nil
		}
	}
	message := "The subnotebook this word was for is gone."
	if deleted == nil {
		message = "The subnotebook this word was for is gone, so it is in your own dictionary."
		fields := map[string]any{"user_id": v.userID, "word": given["word"], "deleted_at": nil}
		if raw, ok := op.Fields["ignored"]; ok {
			fields["ignored"] = raw
		}
		if err := s.derivedOp(ctx, q, tx, v, notebookID, e.name, WordID(notebookID, v.userID, given["word"]), op.HLC, fields, now); err != nil {
			return false, err
		}
	}
	res.Status, res.Code, res.Message = "rejected", PlacedCode, message
	return true, nil
}

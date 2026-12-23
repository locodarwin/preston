package syncer

// Where writing lands when what it was for has gone, for what has no tree to
// find room in (place.go does the trees). A device that was offline may hold
// a page for a bible that was emptied out of the trash meanwhile, a jot for a
// book, a word for a series. What someone wrote is never refused for what
// others did since: it goes to the nearest place that is still there, and the
// device that sent it is put right by its next pull. This is for what devices
// sync; a script is there to be told no.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/ids"
	"github.com/locodarwin/preston/server/internal/pagetemplates"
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

// landPage finds a new page a space when the one it names is gone. A move to
// one that is gone and can't be made again is refused, which leaves the page
// where it was (staysPut).
func (s *Service) landPage(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, r *row, previous map[string]any, op Op, libraryID string, accepted, news *[]string, now time.Time) error {
	if parent, _ := r.values["parent_id"].(string); !op.synced() || parent != "" || !slices.Contains(*accepted, "space_id") {
		return nil
	}
	at, _ := r.values["space_id"].(string)
	space, err := loadRow(ctx, tx, s.st.DB().Dialect, entities["space"], at)
	if err != nil {
		return err
	}
	if space.exists && space.libraryID == libraryID {
		if r.exists && !v.sees(ownScope(entities["space"], space)) {
			return missingRef(entities["page"], entities["page"].field("space_id"))
		}
		return nil
	}
	if made, err := s.remakeSpace(ctx, q, tx, v, libraryID, at, op.HLC, now); err != nil || made {
		return err
	}
	if r.exists {
		return missingRef(entities["page"], entities["page"].field("space_id"))
	}
	if v.guest() {
		// Whether there was ever such a space is not theirs to know.
		return notAllowed(guestRule)
	}
	to, err := s.recoveredSpace(ctx, q, tx, v, libraryID, op.HLC, now)
	if err != nil {
		return err
	}
	correct(r, previous, op, "space_id", to, accepted, news)
	return nil
}

// remakeSpace makes a space again that was purged while its project or
// series was not, which its ID tells: it is worked out from its owner.
func (s *Service) remakeSpace(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID, id, hlc string, now time.Time) (bool, error) {
	for _, owner := range []string{"project", "series"} {
		all, err := queryIDs(ctx, tx, rebind(s.st.DB().Dialect, "SELECT id FROM "+entities[owner].table+" WHERE library_id = ?"), libraryID)
		if err != nil {
			return false, err
		}
		for _, of := range all {
			for _, kind := range spaceKinds {
				if SpaceID(of, kind) == id {
					in := ownScope(entities["space"], &row{id: id, values: map[string]any{owner + "_id": of, "kind": kind}})
					if !v.sees(in) {
						return false, missingRef(entities["page"], entities["page"].field("space_id"))
					}
					return true, s.derivedOp(ctx, q, tx, v, libraryID, "space", id, hlc, map[string]any{"kind": kind, owner + "_id": of}, now)
				}
			}
		}
	}
	return false, nil
}

// recoveredSpace is where a page goes whose book or series is gone as well:
// the notes of a project made for them, one to a library, for its members to
// move them out of.
func (s *Service) recoveredSpace(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID, hlc string, now time.Time) (string, error) {
	d := s.st.DB()
	v = serverViewer(v.userID)
	project := ids.HashID("recovered\n" + libraryID)
	space := SpaceID(project, "notes")
	made := []struct {
		entity, id string
		fields     map[string]any
	}{
		{"project", project, map[string]any{"name": "Recovered pages", "type": "other", "sort_key": "a0"}},
		{"space", space, map[string]any{"kind": "notes", "project_id": project}},
	}
	for _, m := range made {
		r, err := loadRow(ctx, tx, d.Dialect, entities[m.entity], m.id)
		if err != nil {
			return "", err
		}
		at := hlc
		if r.exists {
			if r.values["deleted_at"] == nil {
				continue
			}
			at, m.fields = clockAfter(hlc, r.clocks["deleted_at"]), map[string]any{"deleted_at": nil}
		}
		if err := s.derivedOp(ctx, q, tx, v, libraryID, m.entity, m.id, at, m.fields, now); err != nil {
			return "", err
		}
	}
	return space, nil
}

// landRefs lets go of what a row names that is gone, or cannot be named any
// longer: the field goes back to what it was, or to nothing on a new row,
// and the rest of what was written is kept. A change of that field alone is
// left to be refused, which loses nothing and tells whoever made it.
func (s *Service) landRefs(ctx context.Context, tx *sql.Tx, v *viewer, e *entity, r *row, previous map[string]any, op Op, libraryID string, accepted, news *[]string) error {
	name := map[string]string{"page": "template_id", "jot": "project_id", "space": "moved_to_id", "page_field": "value"}[e.name]
	if !op.synced() || name == "" || r.exists && len(*accepted) == 1 {
		return nil
	}
	back := func(name string) {
		to := previous[name]
		if to == nil && e.name == "page_field" {
			to = ""
		}
		correct(r, previous, op, name, to, accepted, news)
	}
	if picture, _ := r.values["picture_id"].(string); picture != "" && slices.Contains(*accepted, "picture_id") {
		ok, err := isPagesOwn(ctx, tx, s.st.DB().Dialect, r.id, picture)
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
	case "space":
		var rej *rejection
		if err = s.checkSpace(ctx, tx, r, previous, *accepted); errors.As(err, &rej) {
			ok, err = false, nil
		}
	case "page_field":
		kind := r.values["kind"]
		// Words that are no ID name nothing that could have gone: they are
		// refused, not dropped.
		if (kind == pagetemplates.Link || kind == pagetemplates.Picture) && uuid.Validate(value) == nil {
			ok, err = s.fieldNames(ctx, tx, v, r, libraryID)
		}
	default:
		var target *row
		target, err = s.visibleRow(ctx, tx, v, entities[e.field(name).ref], value, libraryID)
		ok = target != nil
	}
	if err == nil && !ok {
		back(name)
	}
	return err
}

// landWord saves a word for the list of a project or series that is gone, or
// that a guest no longer sees, in the person's own list. Its ID there is
// another, so the op is answered as refused, with a code that says it was
// kept. Asked again (the answer was lost), it does and says the same.
func (s *Service) landWord(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, op Op, now time.Time, res *Result) (bool, error) {
	if op.Entity != "dictionary_word" || !op.synced() {
		return false, nil
	}
	e := entities["dictionary_word"]
	given := map[string]string{}
	for _, name := range append([]string{"word"}, oneOf[e.name]...) {
		if raw, ok := op.Fields[name]; ok {
			val, err := decode(e.field(name), raw)
			if err != nil {
				return false, nil // refused for it, as any other
			}
			given[name], _ = val.(string)
		}
	}
	list, owner := given["project_id"], "project"
	if list == "" {
		list, owner = given["series_id"], "series"
	}
	if list == "" || op.ID != workedIDs[e.name].of(libraryID, func(name string) string { return given[name] }) {
		return false, nil
	}
	if there, err := s.visibleRow(ctx, tx, v, entities[owner], list, libraryID); err != nil || there != nil {
		return false, err
	}
	var deleted any
	if raw, ok := op.Fields["deleted_at"]; ok {
		if err := json.Unmarshal(raw, &deleted); err != nil {
			return false, nil
		}
	}
	message := "The " + owner + " this word was for is gone."
	if deleted == nil {
		message = "The " + owner + " this word was for is gone, so it is in your own dictionary."
		fields := map[string]any{"user_id": v.userID, "word": given["word"], "deleted_at": nil}
		if raw, ok := op.Fields["ignored"]; ok {
			fields["ignored"] = raw
		}
		if err := s.derivedOp(ctx, q, tx, v, libraryID, e.name, WordID(libraryID, v.userID, given["word"]), op.HLC, fields, now); err != nil {
			return false, err
		}
	}
	res.Status, res.Code, res.Message = "rejected", PlacedCode, message
	return true, nil
}

package syncer

// Placing what a device sends. A device works on its copy, and by the time
// its edits arrive others may have moved, deleted or purged what they point
// at. Writing already on someone's device is never refused for that: a row
// it made goes somewhere sensible, a move that can no longer be made leaves
// the row where it was, and the device pulls the place the server gave it.
// A REST write is refused instead, since its caller is there to hear why.

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"
)

// placeOf names the field that says what a row of a tree is in.
var placeOf = map[string]string{"note": "parent_id", "folder": "parent_id", "file": "folder_id"}

// placeFields are the fields that say where a row is, and nothing else: a
// move is one or more of these.
var placeFields = []string{"parent_id", "folder_id", "subnotebook_id", "unfiled_by", "sort_key"}

// maxAbove is how many rows of a tree may be above one of its rows.
var maxAbove = map[string]int{"note": maxNoteDepth, "folder": maxFolderDepth}

// synced is whether an op came from a device, which may have made it long
// before it is applied, rather than from REST or the server.
func (op *Op) synced() bool { return op.rest == nil && !op.trusted && !op.derived }

// placeNew finds room for a folder a device made. It promises that such a row
// is never refused because of what became of the parent it was made in: when
// that is gone, or by now too deep to hold it, it goes under the deepest one
// above that still has room, or to the top. Notes have more to them
// (settleNote).
func (s *Service) placeNew(ctx context.Context, tx *sql.Tx, v *viewer, e *entity, r *row, op *Op, notebookID string) error {
	if r.exists || !op.synced() || e.name != "folder" {
		return nil
	}
	parent, _ := r.values["parent_id"].(string)
	if parent == "" || parent == r.id {
		return nil
	}
	to, err := s.roomAbove(ctx, tx, v, e, r, parent, notebookID)
	if err != nil || to == parent {
		return err
	}
	s.replace(r, op, "parent_id", nilIfEmpty(to))
	return nil
}

// roomAbove is where a new row of a tree goes when it was made in parent:
// parent, the deepest row above parent with room for it, or "" for the top.
func (s *Service) roomAbove(ctx context.Context, tx *sql.Tx, v *viewer, e *entity, r *row, parent, notebookID string) (string, error) {
	// What is above the row, its parent first.
	var above []string
	for at := parent; at != "" && len(above) <= maxNoteDepth; {
		p, err := s.visibleRow(ctx, tx, v, e, at, notebookID)
		if err != nil {
			return "", err
		}
		if p == nil {
			return "", nil
		}
		// A note goes where its parent is, whatever place that is in by now
		// (settleNote).
		if e.name == "folder" && p.values["subnotebook_id"] != r.values["subnotebook_id"] {
			return "", nil // moved to another subnotebook's files since
		}
		above = append(above, at)
		at, _ = p.values["parent_id"].(string)
	}
	return above[max(0, len(above)-maxAbove[e.name])], nil
}

// visibleRow is a row the viewer can see in the notebook, or nil: one that
// is gone, one of another notebook and one they are not shown are all the
// same to whoever asks.
func (s *Service) visibleRow(ctx context.Context, tx *sql.Tx, v *viewer, e *entity, id, notebookID string) (*row, error) {
	d := s.st.DB()
	r, err := loadRow(ctx, tx, d.Dialect, e, id)
	if err != nil || !r.exists || r.notebookID != notebookID || isEmptied(e, r) {
		return nil, err
	}
	in, err := scopeOf(ctx, tx, d.Dialect, e, r)
	if err != nil || !v.sees(in) {
		return nil, err
	}
	return r, nil
}

// replace gives a field the server's value in place of the one a device
// sent, under a clock just after the device's, so that the device takes it.
func (s *Service) replace(r *row, op *Op, name string, val any) {
	s.log.Info("a synced row was placed elsewhere", "id", r.id, "field", name, "asked", string(op.Fields[name]), "given", val)
	r.values[name] = val
	r.clocks[name] = clockAfter(op.HLC, r.clocks[name])
}

// staysPut says whether a move refused with err is to be left out of a
// device's op, and takes it out: it promises that a move which can no longer
// be made (its new parent gone, too deep by now, or inside the row itself)
// never takes the op's other fields down with it. The row stays where it
// was. An op that only moves the row is refused as ever, which loses
// nothing and tells whoever made it.
func (s *Service) staysPut(e *entity, r *row, previous map[string]any, op *Op, accepted, news *[]string, err error) bool {
	place := placeOf[e.name]
	var rej *rejection
	if place == "" || !r.exists || !op.synced() || !errors.As(err, &rej) || !slices.Contains(placeFields, rej.field) ||
		!slices.ContainsFunc(*accepted, func(name string) bool { return name == place || name == "subnotebook_id" || name == "unfiled_by" }) ||
		!slices.ContainsFunc(*accepted, func(name string) bool { return !slices.Contains(placeFields, name) }) {
		return false
	}
	for _, name := range placeFields {
		if !slices.Contains(*accepted, name) {
			continue
		}
		s.replace(r, op, name, previous[name])
		*news = slices.DeleteFunc(*news, func(n string) bool { return n == name })
	}
	return true
}

// clockAfter is the clock of what an op of hlc leads to in a field last set
// at clock: the op's own, or just after clock where that is not older.
func clockAfter(hlc, clock string) string {
	if hlc > clock {
		return hlc
	}
	next := stampAfter(time.UnixMilli(0), map[string]string{"": clock}, []string{""})
	if made, ok := madeAt(clock); ok {
		// It still says when the edit was made: see overAhead.
		next = madeOn(next, max(made.UnixMilli(), hlcTime(hlc).UnixMilli()))
	}
	return next
}

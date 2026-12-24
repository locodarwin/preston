package syncer

// Emptying the trash. A purged row goes from the database, and what hangs off
// it goes with it. A note that goes is told to the devices that have it by the
// entries the change log still holds of it (Pull); to those that heard of its
// deletion long ago it stays deleted, which they show nowhere (but for daily notes,
// whose IDs come again: rememberGone). But rows that
// stay may name one that went (a note its template), and those are changed, so
// their change is logged as any other for every device to take.

import (
	"context"
	"database/sql"
	"slices"
	"time"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// loosened are the references that a purge of what they name sets to null.
// The database does it (ON DELETE SET NULL), but for a note's picture, which
// it does not hold as a reference.
var loosened = []struct{ entity, field string }{
	{"note", "template_id"},
	{"note", "picture_id"},
	{"drawing_shape", "image_id"},
	{"folder", "parent_id"},
	{"file", "folder_id"},
}

// Purge permanently removes what has been in the trash more than TrashDays
// days. The time counted is the server's own, updated_at, from the last
// write it took to the row, never its deleted_at: that is whatever the
// device or script that deleted it sent, which may be days old (a device
// that was offline) or any time at all, and must not cut the stay short.
// Rows hanging off a purged one go with it, so one with something under it
// that is not due stays (heldInTrash), and one with a picture that is shown
// elsewhere stays without the rest of it (keepPictures).
func (s *Service) Purge(ctx context.Context) (int64, error) {
	d := s.st.DB()
	now := s.now()
	before := now.Add(-TrashDays * 24 * time.Hour)
	named := namedElsewhere{}
	var due []string
	for _, name := range syncOrder {
		ids, err := queryIDs(ctx, d, rebind(d.Dialect, "SELECT DISTINCT notebook_id FROM "+entities[name].table+" WHERE deleted_at IS NOT NULL AND updated_at < ?"), before)
		if err != nil {
			return 0, err
		}
		due = append(due, ids...)
	}
	slices.Sort(due)
	var total int64
	for _, notebookID := range slices.Compact(due) {
		n, err := s.purgeNotebook(ctx, notebookID, before, now, named)
		total += n
		delete(named, notebookID) // some of its texts may have gone
		if err != nil {
			return total, err
		}
	}
	return total, s.SettleAll(ctx)
}

func (s *Service) purgeNotebook(ctx context.Context, notebookID string, before, now time.Time, named namedElsewhere) (int64, error) {
	d := s.st.DB()
	var total int64
	// What takes long is read before anything has to wait for it.
	if goes, err := picturesGoing(ctx, d, d.Dialect, notebookID, before); err != nil {
		return 0, err
	} else if len(goes.pictures) > 0 {
		if err := named.read(ctx, d, d.Dialect, notebookID); err != nil {
			return 0, err
		}
	}
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return 0, err
	}
	told := false
	var reset []string
	err = s.inNotebook(ctx, notebookID, func(q store.Queries, tx *sql.Tx) error {
		total, told, reset = 0, false, nil
		private, err := queryIDs(ctx, tx, rebind(d.Dialect, privateSubnotebooks), notebookID)
		if err != nil {
			return err
		}
		people, err := everyViewer(ctx, q, notebookID)
		if err != nil {
			return err
		}
		naming := make([]map[string]bool, len(loosened))
		for i, l := range loosened {
			ids, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM "+entities[l.entity].table+" WHERE notebook_id = ? AND "+l.field+" IS NOT NULL"), notebookID)
			if err != nil {
				return err
			}
			naming[i] = make(map[string]bool, len(ids))
			for _, id := range ids {
				naming[i][id] = true
			}
		}
		days, err := s.goingDays(ctx, tx, notebookID, people)
		if err != nil {
			return err
		}
		kept, err := s.keepPictures(ctx, tx, notebookID, before, named)
		if err != nil {
			return err
		}
		for _, name := range slices.Backward(syncOrder) {
			where, args := dueToGo(entities[name], notebookID, before)
			res, err := tx.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM "+entities[name].table+" WHERE "+where), args...)
			if err != nil {
				return err
			}
			n, _ := res.RowsAffected()
			total += n
		}
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, `UPDATE notes SET picture_id = NULL WHERE notebook_id = ? AND picture_id IS NOT NULL
			AND NOT EXISTS (SELECT 1 FROM note_attachments a WHERE a.id = notes.picture_id)`), notebookID); err != nil {
			return err
		}
		for i, l := range loosened {
			e := entities[l.entity]
			ids, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM "+e.table+" WHERE notebook_id = ? AND "+l.field+" IS NULL ORDER BY id"), notebookID)
			if err != nil {
				return err
			}
			for _, id := range ids {
				if !naming[i][id] {
					continue
				}
				r, err := loadRow(ctx, tx, d.Dialect, e, id)
				if err != nil {
					return err
				}
				in, err := scopeOf(ctx, tx, d.Dialect, e, r)
				if err != nil {
					return err
				}
				// Nobody did it, so the log names nobody.
				if err := s.follow(ctx, q, tx, "", notebookID, e, id, serverHLC(now), map[string]any{l.field: nil}, in, now); err != nil {
					return err
				}
				told = true
			}
		}
		daysTold, away, err := s.rememberGone(ctx, q, tx, notebookID, days, now)
		if err != nil {
			return err
		}
		told = told || daysTold
		// After what it left is told of the rows that stay, as these are not among them.
		if err := s.putBack(ctx, tx, kept, now); err != nil {
			return err
		}
		total -= kept.due()
		if reset, err = forgetPrivate(ctx, q, tx, d.Dialect, notebookID, private, people); err != nil {
			return err
		}
		reset = append(reset, away...)
		slices.Sort(reset)
		reset = slices.Compact(reset)
		return nil
	})
	if err == nil {
		s.tellAccessChanged(notebookID, reset)
	}
	if err != nil || !told {
		return total, err
	}
	return total, s.changed(ctx, notebookID, since)
}

// privateSubnotebooks are the private ones of a notebook, but those that a purge emptied and
// left for a picture's sake: what the change log said of one went as it was emptied.
const privateSubnotebooks = "SELECT id FROM subnotebooks WHERE notebook_id = ? AND private = TRUE AND NOT (" + emptied + ") ORDER BY id"

// forgetPrivate takes what the change log says of private subnotebooks that are
// gone out of it. Once a subnotebook is gone nothing says that it was private,
// and its changes would read as any other's. One that was emptied and left
// has none of its words kept there either. The people who were in it load
// the notebook afresh, as a device of theirs may not have heard yet that it
// went. It returns them, to be told.
func forgetPrivate(ctx context.Context, q store.Queries, tx *sql.Tx, dialect db.Dialect, notebookID string, private []string, people []*viewer) ([]string, error) {
	left, err := queryIDs(ctx, tx, rebind(dialect, privateSubnotebooks), notebookID)
	if err != nil {
		return nil, err
	}
	gone := slices.DeleteFunc(slices.Clone(private), func(id string) bool { return slices.Contains(left, id) })
	for _, id := range gone {
		if err := q.DeleteScopeChanges(ctx, sqlitedb.DeleteScopeChangesParams{NotebookID: notebookID, Scope: scope(id).null()}); err != nil {
			return nil, err
		}
	}
	var reset []string
	for _, v := range people {
		if !slices.ContainsFunc(gone, func(id string) bool { return v.in(id).Valid() }) {
			continue
		}
		if err := store.ResetMember(ctx, q, notebookID, v.userID); err != nil {
			return nil, err
		}
		reset = append(reset, v.userID)
	}
	return reset, nil
}

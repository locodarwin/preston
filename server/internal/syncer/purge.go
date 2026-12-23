package syncer

// Emptying the trash. A purged row goes from the database, and what hangs off
// it goes with it. Nothing says so to devices: to them it stays deleted, or
// in something deleted, which they show nowhere. But rows that stay may name
// one that went (a project its series, a page its template), and those are
// changed, so their change is logged as any other for every device to take.
// So is the end of a link to a bible that went, whose other end is live.

import (
	"context"
	"database/sql"
	"slices"
	"time"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
)

// loosened are the references that a purge of what they name sets to null.
// The database does it (ON DELETE SET NULL), but for a page's picture, which
// it does not hold as a reference.
var loosened = []struct{ entity, field string }{
	{"project", "series_id"},
	{"space", "moved_to_id"},
	{"page", "template_id"},
	{"page", "picture_id"},
	{"drawing_shape", "image_id"},
	{"folder", "parent_id"},
	{"file", "folder_id"},
	{"jot", "project_id"},
}

// Purge permanently removes what has been in the trash more than TrashDays
// days. The time counted is the server's own, updated_at, from the last
// write it took to the row, never its deleted_at: that is whatever the
// device or script that deleted it sent, which may be days old (a device
// that was offline) or any time at all, and must not cut the stay short.
// Rows hanging off a purged one go with it, so one with something under it
// that is not due stays (heldInTrash).
func (s *Service) Purge(ctx context.Context) (int64, error) {
	d := s.st.DB()
	now := s.now()
	before := now.Add(-TrashDays * 24 * time.Hour)
	var due []string
	for _, name := range syncOrder {
		ids, err := queryIDs(ctx, d, rebind(d.Dialect, "SELECT DISTINCT library_id FROM "+entities[name].table+" WHERE deleted_at IS NOT NULL AND updated_at < ?"), before)
		if err != nil {
			return 0, err
		}
		due = append(due, ids...)
	}
	slices.Sort(due)
	var total int64
	for _, libraryID := range slices.Compact(due) {
		n, err := s.purgeLibrary(ctx, libraryID, before, now)
		total += n
		if err != nil {
			return total, err
		}
	}
	if err := s.dropTexts(ctx, now); err != nil {
		return total, err
	}
	return total, s.SettleAllBooks(ctx)
}

func (s *Service) purgeLibrary(ctx context.Context, libraryID string, before, now time.Time) (int64, error) {
	d := s.st.DB()
	var total int64
	since, err := s.st.GetChangeSeq(ctx, libraryID)
	if err != nil {
		return 0, err
	}
	told := false
	var reset []string
	err = s.inLibrary(ctx, libraryID, func(q store.Queries, tx *sql.Tx) error {
		total, told, reset = 0, false, nil
		private, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM projects WHERE library_id = ? AND private = TRUE ORDER BY id"), libraryID)
		if err != nil {
			return err
		}
		people, err := everyViewer(ctx, q, libraryID)
		if err != nil {
			return err
		}
		naming := make([]map[string]bool, len(loosened))
		for i, l := range loosened {
			ids, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM "+entities[l.entity].table+" WHERE library_id = ? AND "+l.field+" IS NOT NULL"), libraryID)
			if err != nil {
				return err
			}
			naming[i] = make(map[string]bool, len(ids))
			for _, id := range ids {
				naming[i][id] = true
			}
		}
		links, err := queryRows(ctx, tx, d.Dialect, entities["space_link"], " WHERE library_id = ? AND deleted_at IS NULL ORDER BY id", libraryID)
		if err != nil {
			return err
		}
		for _, name := range slices.Backward(syncOrder) {
			query, args := "DELETE FROM "+entities[name].table+" WHERE library_id = ? AND deleted_at IS NOT NULL AND updated_at < ?", []any{libraryID, before}
			if held, more := heldInTrash(entities[name], before); held != "" {
				query, args = query+" AND NOT "+held, append(args, more...)
			}
			res, err := tx.ExecContext(ctx, rebind(d.Dialect, query), args...)
			if err != nil {
				return err
			}
			n, _ := res.RowsAffected()
			total += n
		}
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, `UPDATE pages SET picture_id = NULL WHERE library_id = ? AND picture_id IS NOT NULL
			AND NOT EXISTS (SELECT 1 FROM page_attachments a WHERE a.id = pages.picture_id)`), libraryID); err != nil {
			return err
		}
		for i, l := range loosened {
			e := entities[l.entity]
			ids, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM "+e.table+" WHERE library_id = ? AND "+l.field+" IS NULL ORDER BY id"), libraryID)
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
				if err := s.follow(ctx, q, tx, "", libraryID, e, id, serverHLC(now), map[string]any{l.field: nil}, in, now); err != nil {
					return err
				}
				told = true
			}
		}
		if reset, err = forgetPrivate(ctx, q, tx, d.Dialect, libraryID, private, people); err != nil {
			return err
		}
		left, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM space_links WHERE library_id = ? AND deleted_at IS NULL"), libraryID)
		if err != nil {
			return err
		}
		for _, l := range links {
			if slices.Contains(left, l.id) {
				continue
			}
			l.values["deleted_at"] = now
			l.clocks["deleted_at"] = clockAfter(serverHLC(now), l.clocks["deleted_at"])
			if err := logChange(ctx, q, "", libraryID, entities["space_link"], l, []string{"deleted_at"}, ownScope(entities["space_link"], l), now); err != nil {
				return err
			}
			told = true
		}
		return nil
	})
	if err == nil {
		s.tellAccessChanged(libraryID, reset)
	}
	if err != nil || !told {
		return total, err
	}
	return total, s.changed(ctx, libraryID, since)
}

// forgetPrivate takes what the change log says of private projects that are
// gone out of it. Once a project is gone nothing says that it was private,
// and its changes would read as any other's. The people who were in it load
// the library afresh, as a device of theirs may not have heard yet that it
// went. It returns them, to be told.
func forgetPrivate(ctx context.Context, q store.Queries, tx *sql.Tx, dialect db.Dialect, libraryID string, private []string, people []*viewer) ([]string, error) {
	left, err := queryIDs(ctx, tx, rebind(dialect, "SELECT id FROM projects WHERE library_id = ? AND private = TRUE"), libraryID)
	if err != nil {
		return nil, err
	}
	gone := slices.DeleteFunc(slices.Clone(private), func(id string) bool { return slices.Contains(left, id) })
	for _, id := range gone {
		if _, err := tx.ExecContext(ctx, rebind(dialect, "DELETE FROM change_log WHERE library_id = ? AND project_id LIKE ?"), libraryID, id+"/%"); err != nil {
			return nil, err
		}
	}
	var reset []string
	for _, v := range people {
		if !slices.ContainsFunc(gone, func(id string) bool { return v.in(id).Valid() }) {
			continue
		}
		if err := store.ResetMember(ctx, q, libraryID, v.userID); err != nil {
			return nil, err
		}
		reset = append(reset, v.userID)
	}
	return reset, nil
}

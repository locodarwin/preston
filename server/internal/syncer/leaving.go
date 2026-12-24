package syncer

// What is in someone's Unfiled in a notebook they leave. Nobody else can see it,
// so it can't stay: it goes to their own notebook, with everything on it and its
// history. For someone whose account is gone it is deleted, as their own notebook
// was. A notebook that is deleted sends everyone's home first.
//
// Like the subnotebooks of someone who left (ownership.go), this is done after they
// are out, and the daily purge does what was left over.

import (
	"context"
	"database/sql"
	"errors"
	"slices"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// SettleUnfiled takes what is in the Unfiled of someone who is not in a notebook
// any more to their own notebook, or deletes it when they are gone altogether.
func (s *Service) SettleUnfiled(ctx context.Context, notebookID, userID string) error {
	home, err := s.home(ctx, userID)
	if err != nil || home == notebookID {
		return err
	}
	took := false
	err = s.inNotebooks(ctx, held(notebookID, home), func(q store.Queries, tx *sql.Tx) error {
		took = false
		_, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: userID})
		if err == nil {
			return nil // back in the notebook, where it still is
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if home, err = s.takeUnfiled(ctx, q, tx, notebookID, userID, home); err != nil {
			return err
		}
		took = true
		return nil
	})
	if err != nil || !took || home == "" {
		return err
	}
	return s.tellHome(ctx, map[string]string{userID: home})
}

// EndNotebook takes what is in everyone's Unfiled in a notebook to their own, and
// runs end, which deletes the notebook, in the same transaction.
func (s *Service) EndNotebook(ctx context.Context, notebookID string, end func(store.Queries) error) error {
	for {
		list, err := s.st.ListUnfilers(ctx, notebookID)
		if err != nil {
			return err
		}
		homes := map[string]string{}
		hold := []string{notebookID}
		for _, id := range list {
			if homes[id], err = s.home(ctx, id); err != nil {
				return err
			}
			hold = append(hold, held(homes[id])...)
		}
		again := false
		err = s.inNotebooks(ctx, hold, func(q store.Queries, tx *sql.Tx) error {
			again = false
			now, err := q.ListUnfilers(ctx, notebookID)
			if err != nil {
				return err
			}
			if !slices.Equal(now, list) {
				// Someone made their first unfiled note here meanwhile, and their
				// own notebook is not held.
				again = true
				return nil
			}
			for _, id := range list {
				if homes[id], err = s.takeUnfiled(ctx, q, tx, notebookID, id, homes[id]); err != nil {
					return err
				}
			}
			return end(q)
		})
		if err != nil {
			return err
		}
		if !again {
			return s.tellHome(ctx, homes)
		}
	}
}

// home is someone's own notebook, or "" when they have none.
func (s *Service) home(ctx context.Context, userID string) (string, error) {
	id, err := s.st.PersonalNotebookOf(ctx, userID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// held are the notebooks there are among some, for inNotebooks.
func held(ids ...string) []string {
	return slices.DeleteFunc(ids, func(id string) bool { return id == "" })
}

// tellHome has people pull their own notebooks.
func (s *Service) tellHome(ctx context.Context, homes map[string]string) error {
	for _, home := range homes {
		if home == "" {
			continue
		}
		if err := s.changed(ctx, home, 0); err != nil {
			return err
		}
	}
	return nil
}

// takeUnfiled takes someone's unfiled notes to their own notebook, home, which it
// makes when that is "", and returns which it is. For a deleted account it
// deletes them and returns "". Their devices hear of the notes as of any that
// came into sight (moved.go), and the log of the notebook they left says nothing
// of them any more.
func (s *Service) takeUnfiled(ctx context.Context, q store.Queries, tx *sql.Tx, from, userID, home string) (string, error) {
	d := s.st.DB()
	forget := func() error {
		return q.DeleteScopeChanges(ctx, sqlitedb.DeleteScopeChangesParams{NotebookID: from, Scope: unfiledOf(userID).null()})
	}
	ids, err := q.ListUnfiledOf(ctx, sqlitedb.ListUnfiledOfParams{NotebookID: from, UserID: sql.NullString{String: userID, Valid: true}})
	if err != nil || len(ids) == 0 {
		return home, err
	}
	user, err := q.GetUser(ctx, userID)
	if err != nil {
		return "", err
	}
	const theirs = "notebook_id = ? AND unfiled_by = ?"
	if user.DeletedAt.Valid {
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM notes WHERE "+theirs), from, userID); err != nil {
			return "", err
		}
		return "", forget()
	}
	if home == "" {
		if home, err = accounts.MakePersonalNotebook(ctx, q, userID, user.Name); err != nil {
			return "", err
		}
	}
	now := s.now()
	// Those that a purge left for a picture's sake go along, as who sees the picture goes by
	// where they are. No device is told of one: it is gone, and a change would make an empty
	// note of it there.
	left, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM notes WHERE "+theirs+" AND "+emptied), from, userID)
	if err != nil {
		return "", err
	}
	const notes = "(SELECT id FROM notes WHERE " + theirs + ")"
	for _, query := range []string{
		"DELETE FROM notifications WHERE note_thread_id IN (SELECT id FROM note_threads WHERE note_id IN " + notes + ")",
		// They name files of the notebook that is left, which has all of them.
		"DELETE FROM note_files WHERE note_id IN " + notes,
		"UPDATE notes SET template_id = NULL WHERE " + theirs,
	} {
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, query), from, userID); err != nil {
			return "", err
		}
	}
	for _, table := range noteTables {
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "UPDATE "+table+" SET notebook_id = ? WHERE note_id IN "+notes), home, from, userID); err != nil {
			return "", err
		}
	}
	if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "UPDATE notes SET notebook_id = ? WHERE "+theirs), home, from, userID); err != nil {
		return "", err
	}
	in := unfiledOf(userID)
	for _, id := range ids {
		if slices.Contains(left, id) {
			continue
		}
		if err := logMarker(ctx, q, userID, home, id, in, "", now); err != nil {
			return "", err
		}
		// The marker says all there is to say. This keeps the note in the log
		// for whoever reads it past that.
		if err := s.followKeepingTime(ctx, q, tx, userID, home, entities["note"], id, serverHLC(now), map[string]any{"template_id": nil}, in, now); err != nil {
			return "", err
		}
	}
	return home, forget()
}

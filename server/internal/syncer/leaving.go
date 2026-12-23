package syncer

// What is in someone's Unfiled in a library they leave. Nobody else can see it,
// so it can't stay: it goes to their own library, with everything on it and its
// history. For someone whose account is gone it is deleted, as their own library
// was. A library that is deleted sends everyone's home first.
//
// Like the projects of someone who left (ownership.go), this is done after they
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

// SettleUnfiled takes what is in the Unfiled of someone who is not in a library
// any more to their own library, or deletes it when they are gone altogether.
func (s *Service) SettleUnfiled(ctx context.Context, libraryID, userID string) error {
	home, err := s.home(ctx, userID)
	if err != nil || home == libraryID {
		return err
	}
	took := false
	err = s.inLibraries(ctx, held(libraryID, home), func(q store.Queries, tx *sql.Tx) error {
		took = false
		_, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: userID})
		if err == nil {
			return nil // back in the library, where it still is
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if home, err = s.takeUnfiled(ctx, q, tx, libraryID, userID, home); err != nil {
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

// EndLibrary takes what is in everyone's Unfiled in a library to their own, and
// runs end, which deletes the library, in the same transaction.
func (s *Service) EndLibrary(ctx context.Context, libraryID string, end func(store.Queries) error) error {
	for {
		list, err := s.st.ListUnfilers(ctx, libraryID)
		if err != nil {
			return err
		}
		homes := map[string]string{}
		hold := []string{libraryID}
		for _, id := range list {
			if homes[id], err = s.home(ctx, id); err != nil {
				return err
			}
			hold = append(hold, held(homes[id])...)
		}
		again := false
		err = s.inLibraries(ctx, hold, func(q store.Queries, tx *sql.Tx) error {
			again = false
			now, err := q.ListUnfilers(ctx, libraryID)
			if err != nil {
				return err
			}
			if !slices.Equal(now, list) {
				// Someone made their first unfiled page here meanwhile, and their
				// own library is not held.
				again = true
				return nil
			}
			for _, id := range list {
				if homes[id], err = s.takeUnfiled(ctx, q, tx, libraryID, id, homes[id]); err != nil {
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

// home is someone's own library, or "" when they have none.
func (s *Service) home(ctx context.Context, userID string) (string, error) {
	id, err := s.st.PersonalLibraryOf(ctx, userID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// held are the libraries there are among some, for inLibraries.
func held(ids ...string) []string {
	return slices.DeleteFunc(ids, func(id string) bool { return id == "" })
}

// tellHome has people pull their own libraries.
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

// takeUnfiled takes someone's unfiled pages to their own library, home, which it
// makes when that is "", and returns which it is. For a deleted account it
// deletes them and returns "". Their devices hear of the pages as of any that
// came into sight (moved.go), and the log of the library they left says nothing
// of them any more.
func (s *Service) takeUnfiled(ctx context.Context, q store.Queries, tx *sql.Tx, from, userID, home string) (string, error) {
	d := s.st.DB()
	forget := func() error {
		return q.DeleteScopeChanges(ctx, sqlitedb.DeleteScopeChangesParams{LibraryID: from, Scope: unfiledOf(userID).null()})
	}
	ids, err := q.ListUnfiledOf(ctx, sqlitedb.ListUnfiledOfParams{LibraryID: from, UserID: sql.NullString{String: userID, Valid: true}})
	if err != nil || len(ids) == 0 {
		return home, err
	}
	user, err := q.GetUser(ctx, userID)
	if err != nil {
		return "", err
	}
	const theirs = "library_id = ? AND unfiled_by = ?"
	if user.DeletedAt.Valid {
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM pages WHERE "+theirs), from, userID); err != nil {
			return "", err
		}
		return "", forget()
	}
	if home == "" {
		if home, err = accounts.MakePersonalLibrary(ctx, q, userID, user.Name); err != nil {
			return "", err
		}
	}
	now := s.now()
	const pages = "(SELECT id FROM pages WHERE " + theirs + ")"
	for _, query := range []string{
		"DELETE FROM notifications WHERE page_thread_id IN (SELECT id FROM page_threads WHERE page_id IN " + pages + ")",
		// They name files of the library that is left, which has all of them.
		"DELETE FROM page_files WHERE page_id IN " + pages,
		"UPDATE pages SET template_id = NULL WHERE " + theirs,
	} {
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, query), from, userID); err != nil {
			return "", err
		}
	}
	for _, table := range pageTables {
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "UPDATE "+table+" SET library_id = ? WHERE page_id IN "+pages), home, from, userID); err != nil {
			return "", err
		}
	}
	if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "UPDATE pages SET library_id = ? WHERE "+theirs), home, from, userID); err != nil {
		return "", err
	}
	in := unfiledOf(userID)
	for _, id := range ids {
		if err := logMarker(ctx, q, userID, home, id, in, "", now); err != nil {
			return "", err
		}
		// The marker says all there is to say. This keeps the page in the log
		// for whoever reads it past that.
		if err := s.followKeepingTime(ctx, q, tx, userID, home, entities["page"], id, serverHLC(now), map[string]any{"template_id": nil}, in, now); err != nil {
			return "", err
		}
	}
	return home, forget()
}
